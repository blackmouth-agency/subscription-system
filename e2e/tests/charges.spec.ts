import type { APIRequestContext } from "@playwright/test";
import { createApiKeySql } from "../../apps/worker/scripts/api-key-sql.ts";
import { keyHash } from "../../apps/worker/src/shared/key-hash.ts";
import { createHmac } from "node:crypto";
import {
  createUser,
  d1,
  expect,
  lazeforeDeliveries,
  lazeforeEventsSecret,
  lazeforeResponds,
  runCron,
  sendWompiEvent,
  signInAt,
  test,
  wompiTransaction,
} from "./helpers";

// Los cobros únicos los crea Lazefore por la API con su clave (`x-api-key`):
// aquí también, con una clave dada de alta por SQL y un pedido propio para
// aislarlos en la base compartida. El enlace lo crea Wompi simulado
// (fake-wompi.ts) y los pagos llegan por su webhook firmado.
async function newApiKey() {
  const { key, sql } = await createApiKeySql({ name: "Lazefore e2e" });
  await d1(sql);
  return key;
}

function postCharge(
  request: APIRequestContext,
  apiKey: string,
  order: string,
  idempotencyKey = crypto.randomUUID(),
) {
  return request.post("/api/charges", {
    headers: { "x-api-key": apiKey, "idempotency-key": idempotencyKey },
    data: {
      source: "lazefore",
      external_order_id: order,
      concept: "Sello de lacre dorado",
      amount: 25000,
      client: { name: "Ana Pérez", email: `${order}@test.local`, type: "natural" },
    },
  });
}

// Un cobro con historia: un rechazo en su primer enlace, que vence y se
// renueva; en el nuevo, un pago por otro importe lo deja en revisión.
async function seedCharge(request: APIRequestContext, order: string) {
  const apiKey = await newApiKey();
  const key = crypto.randomUUID();
  const res = await postCharge(request, apiKey, order, key);
  expect(res.status()).toBe(201);
  const first = await res.json();
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  await sendWompiEvent(wompiTransaction(first.link.url, 25000, {
    status: "DECLINED",
    created_at: ago(60_000),
  }));
  await d1(`update charge_links set expires_at =
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 minute')
    where charge_id = '${first.id}';`);
  const renewed = await (await postCharge(request, apiKey, order, key)).json();
  await sendWompiEvent(wompiTransaction(renewed.link.url, 20000, {
    created_at: ago(10_000),
  }));
}

test("Lazefore crea un cobro con su clave; repetir da el mismo", async ({
  request,
}) => {
  const apiKey = await newApiKey();
  const order = `pedido-${crypto.randomUUID()}`;
  const key = crypto.randomUUID();

  const created = await postCharge(request, apiKey, order, key);
  expect(created.status()).toBe(201);
  const charge = await created.json();
  expect(charge).toMatchObject({ external_order_id: order, status: "pending" });
  expect(charge.link.url).toMatch(/^https:\/\/checkout\.wompi\.co\/l\/test_/);

  const again = await postCharge(request, apiKey, order, key);
  expect(again.status()).toBe(200);
  expect(await again.json()).toEqual(charge);
  const read = await request.get(`/api/charges/${charge.id}`, {
    headers: { "x-api-key": apiKey },
  });
  expect(await read.json()).toEqual(charge);
});

test("el pago por el enlace deja el cobro pagado una sola vez", async ({
  request,
}) => {
  const apiKey = await newApiKey();
  const order = `pedido-${crypto.randomUUID()}`;
  const charge = await (await postCharge(request, apiKey, order)).json();
  const tx = wompiTransaction(charge.link.url, 25000);
  // Wompi reintenta el aviso: el segundo no cambia nada.
  await sendWompiEvent(tx);
  await sendWompiEvent(tx);
  const read = await request.get(`/api/charges/${charge.id}`, {
    headers: { "x-api-key": apiKey },
  });
  expect(await read.json()).toMatchObject({ status: "paid", link: null });

  // Otro pago aprobado del mismo cobro: queda en revisión por doble pago.
  await sendWompiEvent(wompiTransaction(charge.link.url, 25000));
  const again = await request.get(`/api/charges/${charge.id}`, {
    headers: { "x-api-key": apiKey },
  });
  expect(await again.json()).toMatchObject({
    status: "review",
    review_reason: "double_payment",
  });
});

test("el pago llega a Lazefore firmado; un rechazo lo ve el admin", async ({
  request,
  page,
}) => {
  const apiKey = await newApiKey();
  const order = `pedido-${crypto.randomUUID()}`;
  const charge = await (await postCharge(request, apiKey, order)).json();
  await sendWompiEvent(wompiTransaction(charge.link.url, 25000));

  // El Cron Trigger de cada minuto envía el aviso; otra corrida no lo repite.
  // Las pruebas en paralelo también lo disparan: el aviso puede llegar por
  // la corrida de otra, así que se espera a verlo.
  await runCron("* * * * *");
  await expect.poll(async () => (await lazeforeDeliveries(order)).length)
    .toBe(1);
  await runCron("* * * * *");
  const [delivery, ...more] = await lazeforeDeliveries(order);
  expect(more).toEqual([]);
  expect(delivery.body).toMatchObject({
    type: "charge.paid",
    data: {
      charge_id: charge.id,
      source: "lazefore",
      external_order_id: order,
      amount: 25000,
      currency: "COP",
    },
  });
  const [, t, v1] = delivery.signature.match(/^t=(\d+),v1=(\w+)$/)!;
  expect(v1).toBe(createHmac("sha256", lazeforeEventsSecret)
    .update(`${t}.${delivery.raw}`).digest("hex"));

  // Lazefore no reconoce el monto (409): falla sin reintentos y el admin la
  // ve con su error.
  const rejected = `pedido-${crypto.randomUUID()}`;
  await lazeforeResponds(rejected, 409);
  const other = await (await postCharge(request, apiKey, rejected)).json();
  await sendWompiEvent(wompiTransaction(other.link.url, 25000));
  await runCron("* * * * *");

  await signInAt(page, await createUser(true));
  await page.getByRole("button", { name: "Cerrar sesión" }).waitFor();
  const failed = async () => {
    const res = await page.request.get(
      "/api/charge-notifications?status=failed",
    );
    const { rows } = await res.json();
    return rows.find((r: { charge_id: string }) => r.charge_id === other.id);
  };
  await expect.poll(failed).toBeTruthy();
  expect(await lazeforeDeliveries(rejected)).toHaveLength(1);
  expect(await failed()).toMatchObject({
    external_order_id: rejected,
    status: "failed",
    last_error: "HTTP 409",
    next_attempt_at: null,
  });

  // En el portal: aviso en Cobros únicos y la lista de los fallidos.
  await page.getByRole("link", { name: "Cobros únicos" }).click();
  await expect(page.getByText(/avisos? de pago a Lazefore fall/))
    .toBeVisible();
  await page.getByRole("button", { name: "Ver avisos" }).click();
  const dialog = page.getByRole("dialog", { name: "Avisos fallidos" });
  const row = dialog.getByRole("row", { name: new RegExp(rejected) });
  await expect(row).toContainText("$ 25.000");
  await expect(row).toContainText("HTTP 409");
});

test("una clave inválida o revocada recibe 401", async ({ request }) => {
  const revoked = await newApiKey();
  await d1(`update api_keys set revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ')
    where key_hash = '${await keyHash(revoked)}';`);
  for (const apiKey of ["eco_no-existe", revoked]) {
    const res = await postCharge(
      request,
      apiKey,
      `pedido-${crypto.randomUUID()}`,
    );
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ message: "Clave de API inválida." });
  }
});

test("el admin ve los cobros únicos y el detalle de uno", async ({
  page,
  request,
}) => {
  const order = `pedido-${crypto.randomUUID()}`;
  await seedCharge(request, order);
  await signInAt(page, await createUser(true));
  await page.getByRole("link", { name: "Cobros únicos" }).click();
  await expect(page).toHaveURL(/\/admin\/charges$/);

  // La base compartida tiene más cobros: se aísla este con la búsqueda.
  await page.getByLabel("Buscar cobros únicos").fill(order);
  const row = page.getByRole("row", { name: new RegExp(order) });
  await expect(row).toContainText("Sello de lacre dorado");
  await expect(row).toContainText("Lazefore");
  await expect(row).toContainText("$ 25.000");
  await expect(row).toContainText("En revisión");
  await expect(row).toContainText("Importe no coincide");
  await expect(row).toContainText("Ana Pérez");
  await expect(row).toContainText(`${order}@test.local`);
  const totals = page.getByRole("region", { name: "Totales" });
  await expect(totals).toContainText("En revisión");
  await expect(totals).toContainText("100%");

  await row.getByRole("button", { name: `Ver detalle de ${order}` }).click();
  const dialog = page.getByRole("dialog", { name: "Cobro único" });
  await expect(dialog).toContainText("Importe no coincide");
  await expect(dialog).toContainText("Ana Pérez");
  await expect(dialog).toContainText(`${order}@test.local`);
  await expect(dialog).toContainText("Natural");
  const links = dialog.getByRole("list", { name: "Enlaces de pago" });
  await expect(links.getByRole("listitem")).toHaveCount(2);
  await expect(links.getByRole("listitem").nth(0)).toContainText("Vencido");
  await expect(links.getByRole("listitem").nth(1)).toContainText("Vigente");
  const attempts = dialog.getByRole("table", { name: "Intentos de pago" });
  await expect(attempts.getByRole("row").nth(1)).toContainText("Rechazado");
  await expect(attempts.getByRole("row").nth(1)).toContainText("$ 25.000");
  await expect(attempts.getByRole("row").nth(2)).toContainText("Aprobado");
  await expect(attempts.getByRole("row").nth(2)).toContainText("$ 20.000");
});

test("el admin filtra los cobros únicos", async ({ page, request }) => {
  const order = `pedido-${crypto.randomUUID()}`;
  await seedCharge(request, order);
  await signInAt(page, await createUser(true));
  await page.getByRole("button", { name: "Cerrar sesión" }).waitFor();
  await page.goto("/admin/charges");
  const search = page.getByLabel("Buscar cobros únicos");
  await search.fill(order);
  await expect(page.getByRole("row", { name: new RegExp(order) }))
    .toBeVisible();

  await page.getByRole("button", { name: /^Filtros/ }).click();
  await page.getByLabel("Estado").selectOption({ label: "Pagado" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Filtros, 1 aplicados" }))
    .toBeVisible();
  await expect(page.getByText("Sin cobros con estos filtros")).toBeVisible();

  // «Quitar filtros» limpia los filtros y también la búsqueda.
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(page.getByRole("button", { name: "Filtros, 0 aplicados" }))
    .toBeVisible();
  await expect(search).toHaveValue("");

  // También cuando lo que deja la lista vacía es solo la búsqueda.
  await search.fill(`${order}-no-existe`);
  await expect(page.getByText("Sin cobros con estos filtros")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByRole("row").nth(1)).toBeVisible();
});
