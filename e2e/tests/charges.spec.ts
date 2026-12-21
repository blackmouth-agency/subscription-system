import { expect, test } from "@playwright/test";
import { createUser, signInAt } from "./helpers";
import pg from "pg";

// Los cobros únicos los crea Lazefore por la API: aquí se siembran por la
// conexión directa, con un pedido propio para aislarlos en la base compartida.
// Con `client`, el cobro queda ligado a un Cliente natural nuevo; sin él, es
// como los anteriores a LACRE-11.
async function seedCharge(order: string, client?: string) {
  const db = new pg.Client({ connectionString: process.env.DB_URL });
  await db.connect();
  const hour = 3600_000;
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const clientId = client
    ? (
        await db.query(
          `insert into public.clients (name, email, type)
           values ($1, $2, 'natural') returning id`,
          [client, `${order}@test.local`],
        )
      ).rows[0].id
    : null;
  const {
    rows: [charge],
  } = await db.query(
    `insert into public.charges (source, external_order_id, concept, amount,
       status, review_reason, client_id)
     values ('lazefore', $1, 'Sello de lacre dorado', 25000, 'review',
       'amount_mismatch', $2)
     returning id`,
    [order, clientId],
  );
  const link = async (status: string, created: number, expires: number) => {
    const wompi = `test_${crypto.randomUUID().slice(0, 8)}`;
    const {
      rows: [l],
    } = await db.query(
      `insert into public.charge_links (charge_id, wompi_link_id, url, amount,
         currency, expires_at, status, created_at)
       values ($1, $2, $3, 25000, 'COP', $4, $5, $6) returning id`,
      [
        charge.id,
        wompi,
        `https://checkout.wompi.co/l/${wompi}`,
        at(expires),
        status,
        at(created),
      ],
    );
    return l.id as string;
  };
  // Un enlace venció sin pago; en el vigente hubo un rechazo y luego un pago
  // por otro importe, que dejó el cobro en revisión.
  await link("inactive", -4 * hour, -2 * hour);
  const current = await link("active", -hour, hour);
  for (const [status, ago, cents] of [
    ["DECLINED", 50_000, 2_500_000],
    ["APPROVED", 10_000, 2_000_000],
  ] as const) {
    await db.query(
      `insert into public.charge_attempts (charge_id, charge_link_id,
         wompi_transaction_id, status, amount_in_cents, currency,
         payment_method_type, created_at)
       values ($1, $2, $3, $4, $5, 'COP', 'CARD', $6)`,
      [charge.id, current, `tx-${crypto.randomUUID()}`, status, cents, at(-ago)],
    );
  }
  await db.end();
}

test("el admin ve los cobros únicos y el detalle de uno", async ({ page }) => {
  const order = `pedido-${crypto.randomUUID()}`;
  await seedCharge(order, "Ana Pérez");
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

test("un cobro anterior a LACRE-11 aparece sin cliente", async ({ page }) => {
  const order = `pedido-${crypto.randomUUID()}`;
  await seedCharge(order);
  await signInAt(page, await createUser(true));
  await page.getByRole("button", { name: "Cerrar sesión" }).waitFor();
  await page.goto("/admin/charges");
  await page.getByLabel("Buscar cobros únicos").fill(order);
  const row = page.getByRole("row", { name: new RegExp(order) });
  await expect(row).toContainText("Sin cliente");

  await row.getByRole("button", { name: `Ver detalle de ${order}` }).click();
  const dialog = page.getByRole("dialog", { name: "Cobro único" });
  await expect(dialog).toContainText("Sin cliente");
});

test("el admin filtra los cobros únicos", async ({ page }) => {
  const order = `pedido-${crypto.randomUUID()}`;
  await seedCharge(order);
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
