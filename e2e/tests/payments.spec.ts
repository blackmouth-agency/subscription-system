import { createApiKeySql } from "../../apps/worker/scripts/api-key-sql.ts";
import {
  addWompiTransaction,
  createUser,
  d1,
  expect,
  signInAt,
  test,
  wompiTransaction,
} from "./helpers";

// Cliente, producto y suscripción nuevos con una mensualidad pendiente que
// vence en `due` (fecha fija: el Cron Trigger solo genera hasta hoy).
async function seed(
  client: string,
  product: string,
  due: string,
  phone = "",
) {
  const [c, p, s] = [0, 1, 2].map(() => crypto.randomUUID());
  await d1(`
    insert into clients (id, name, phone) values ('${c}', '${client}',
      '${phone}');
    insert into products (id, name, price) values ('${p}', '${product}',
      50000);
    insert into subscriptions (id, client_id, product_id, price, cycle_date)
      values ('${s}', '${c}', '${p}', 50000, '${due}');
    insert into installments (id, subscription_id, due_date, amount, status)
      values ('${crypto.randomUUID()}', '${s}', '${due}', 50000, 'pending');
  `);
}

test("el admin ve los cobros, filtra, busca y registra un pago", async ({
  page,
}) => {
  const a = `Acme ${crypto.randomUUID()}`;
  const b = `Beta ${crypto.randomUUID()}`;
  await seed(a, `Hosting ${crypto.randomUUID()}`, "2026-01-10");
  await seed(b, `Web ${crypto.randomUUID()}`, "2099-01-10");
  await signInAt(page, await createUser(true), "/admin/payments");

  // Por defecto solo trae el mes en curso: se quitan los filtros.
  await page.getByRole("button", { name: /^Filtros/ }).click();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await page.keyboard.press("Escape");

  // La base compartida tiene más cobros: se aísla cada uno con la búsqueda.
  const search = page.getByLabel("Buscar clientes");
  await search.fill(a);
  await expect(page.getByRole("row", { name: new RegExp(a) }))
    .toContainText("Vencida");
  await search.fill(b);
  await expect(page.getByRole("row", { name: new RegExp(b) }))
    .toContainText("Pendiente");
  await search.fill("");
  await expect(page.getByText("Cobrado", { exact: true })).toBeVisible();
  // En escritorio la página cabe en la ventana: sin barras de scroll.
  const overflow = await page.evaluate(() => ({
    y: document.documentElement.scrollHeight - innerHeight,
    x: document.documentElement.scrollWidth - innerWidth,
  }));
  expect(overflow.y).toBeLessThanOrEqual(0);
  expect(overflow.x).toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: /^Filtros/ }).click();
  await page.getByLabel("Estado").selectOption({ label: "Vencida" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Filtros, 1 aplicados" }))
    .toBeVisible();
  await search.fill(b);
  await expect(page.getByRole("row", { name: new RegExp(b) })).toHaveCount(0);
  await search.fill(a);
  await expect(page.getByRole("row", { name: new RegExp(a) })).toBeVisible();

  await page.getByRole("button", { name: /^Filtros/ }).click();
  await page.getByLabel("Estado").selectOption({ label: "Todos" });
  await page.keyboard.press("Escape");
  // La búsqueda ignora mayúsculas.
  await search.fill(b.toUpperCase());
  await expect(page.getByRole("row", { name: new RegExp(b) })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(a) })).toHaveCount(0);

  await search.fill(a);
  await page.getByRole("button", { name: "Registrar pago", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Registrar pago manual" });
  await dialog.getByLabel("Suscripción").fill(a);
  // La lista flota en un portal, fuera del diálogo.
  await page.getByRole("option", { name: new RegExp(a) }).click();
  await expect(dialog.getByRole("status")).toBeVisible();
  await dialog.getByRole("button", { name: "Registrar pago" }).click();
  await expect(page.getByText("Registramos el pago.")).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(a) }))
    .toContainText("Pagada");
});

test("el admin avisa por WhatsApp desde la lista y el mapa", async ({
  page,
  context,
}) => {
  const a = `Acme ${crypto.randomUUID()}`;
  const b = `Beta ${crypto.randomUUID()}`;
  const product = `Hosting ${crypto.randomUUID()}`;
  // Este mes: siempre dentro de los 12 meses del mapa.
  const due = `${new Date().toISOString().slice(0, 7)}-01`;
  await seed(a, product, due, "300 123 4567");
  await seed(b, `Web ${crypto.randomUUID()}`, due);
  // Sin salir a internet: wa.me responde una página vacía.
  await context.route("https://wa.me/**", (r) => r.fulfill({ body: "" }));
  await signInAt(page, await createUser(true), "/admin/payments");
  await page.getByRole("button", { name: /^Filtros/ }).click();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await page.keyboard.press("Escape");
  const search = page.getByLabel("Buscar clientes");

  // Abre una pestaña wa.me con el número y el aviso ya escrito.
  const remind = async (client: string) => {
    await page.getByRole("button", { name: `Acciones de ${client}` })
      .click();
    await page.getByRole("menuitem", { name: "Avisar por WhatsApp" }).click();
  };
  const expectTab = async (client: string) => {
    const tab = context.waitForEvent("page");
    await remind(client);
    const opened = await tab;
    await opened.waitForURL(/^https:\/\/wa\.me\/573001234567\?text=/);
    const text = decodeURIComponent(new URL(opened.url()).search);
    expect(text).toContain(product);
    expect(text).toContain("Total: $50.000.");
    await opened.close();
  };

  await search.fill(a);
  await expectTab(`${a} · ${product}`);

  await page.getByRole("button", { name: "Vista" }).click();
  await page.getByRole("menuitemradio", { name: "Mapa" }).click();
  // Hasta que llega el mapa sigue la lista: su menú se cerraría al cambiar.
  await expect(page.getByRole("table", { name: /últimos 12 meses/ }))
    .toBeVisible();
  await expectTab(`${a} · ${product}`);

  // Sin teléfono: error y «Editar cliente» para arreglarlo ahí mismo.
  await search.fill(b);
  await page.getByRole("button", { name: /^Acciones de Beta/ }).click();
  await page.getByRole("menuitem", { name: "Avisar por WhatsApp" }).click();
  await expect(
    page.getByText("El cliente no tiene un teléfono válido para WhatsApp"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Editar cliente" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar cliente" });
  await dialog.getByLabel("Teléfono / WhatsApp").fill("3001234567");
  await dialog.getByRole("button", { name: "Guardar cliente" }).click();
  await expect(page.getByText("Guardamos el cliente.")).toBeVisible();
});

test("una cuenta sin el rol ve sin acceso en cobros", async ({ page }) => {
  await signInAt(page, await createUser(false), "/admin/payments");
  await expect(page.getByText("Sin acceso")).toBeVisible();
});

// Un pago por el enlace cuyo aviso no llegó: «Conciliar ahora» lo trae de
// Wompi (simulado) y el cobro queda pagado. Otras pruebas en paralelo
// pueden conciliarlo antes, así que no se mira cuántas recuperó.
test("conciliar ahora recupera un pago sin aviso de Wompi", async ({
  page,
  request,
}) => {
  const { key: apiKey, sql } = await createApiKeySql({ name: "Lazefore e2e" });
  await d1(sql);
  const order = `pedido-${crypto.randomUUID()}`;
  const res = await request.post("/api/charges", {
    headers: { "x-api-key": apiKey, "idempotency-key": crypto.randomUUID() },
    data: {
      source: "lazefore",
      external_order_id: order,
      concept: "Sello conciliado",
      amount: 30000,
      client: { name: "Ana", email: `${order}@test.local`, type: "natural" },
    },
  });
  const charge = await res.json();
  await addWompiTransaction(wompiTransaction(charge.link.url, 30000));

  await signInAt(page, await createUser(true), "/admin/payments");
  await page.getByRole("button", { name: "Conciliar ahora" }).click();
  await expect(page.getByText(/^Conciliamos con Wompi/)).toBeVisible();
  const read = await request.get(`/api/charges/${charge.id}`, {
    headers: { "x-api-key": apiKey },
  });
  expect((await read.json()).status).toBe("paid");
});

// Los avisos exactos y el error: aquí se simula la respuesta de la API.
test("el admin concilia con Wompi desde Cobros", async ({ page }) => {
  const bodies: unknown[] = [];
  let fail = false;
  await page.route("**/api/wompi/reconcile", async (route) => {
    bodies.push(route.request().postDataJSON());
    if (fail) return route.fulfill({ status: 502, json: { message: "x" } });
    await route.fulfill({
      json: {
        from_date: "2026-12-07",
        until_date: "2026-12-11",
        checked: 3,
        recovered: 2,
        duplicates: 1,
        pending: 0,
        ignored: 0,
      },
    });
  });
  await signInAt(page, await createUser(true), "/admin/payments");

  await page.getByRole("button", { name: "Conciliar ahora" }).click();
  await expect(page.getByText(
    "Conciliamos con Wompi: recuperamos 2 transacciones que no habían llegado.",
  )).toBeVisible();
  expect(bodies).toEqual([{}]);

  fail = true;
  await page.getByRole("button", { name: "Conciliar ahora" }).click();
  await expect(page.getByText("No pudimos conciliar con Wompi. Intenta de nuevo."))
    .toBeVisible();
});
