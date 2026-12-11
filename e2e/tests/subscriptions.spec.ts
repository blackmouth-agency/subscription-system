import { expect, test } from "@playwright/test";
import {
  addClient,
  addPartner,
  addProduct,
  addSubscription,
  createUser,
  findRow,
  pick,
  rowAction,
  signInAt,
} from "./helpers";
import pg from "pg";

// Cliente y producto nuevos; devuelve sus nombres.
async function seedNames(page: Parameters<typeof addClient>[0]) {
  const client = `Acme ${crypto.randomUUID()}`;
  const product = `Hosting ${crypto.randomUUID()}`;
  await addClient(page, client);
  await addProduct(page, product);
  return { client, product };
}

test("el admin crea una suscripción y la ve en el cliente", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/clients");
  const { client, product } = await seedNames(page);

  await page.goto("/admin/subscriptions");
  await page.getByRole("button", { name: "Nueva suscripción" }).click();
  const dialog = page.getByRole("dialog");
  await pick(page, "Cliente", client);
  await pick(page, "Producto", product);
  await expect(dialog.getByLabel("Precio (COP)")).toHaveValue("50000");
  await dialog.getByLabel("Precio (COP)").fill("45000");
  await dialog.getByRole("button", { name: "Crear suscripción" }).click();
  await expect(dialog).toBeHidden();

  const row = await findRow(page, "suscripciones", client);
  await expect(row).toContainText(product);
  await expect(row).toContainText("45.000");
  await expect(row).toContainText("Pendiente");
  await expect(row).toContainText("Venta directa");

  await page.goto("/admin/clients");
  await rowAction(
    page,
    await findRow(page, "clientes", client),
    "Ver suscripciones",
  );
  await expect(page.getByRole("row", { name: new RegExp(product) }))
    .toBeVisible();
});

test("una cuenta sin el rol ve sin acceso", async ({ page }) => {
  await signInAt(page, await createUser(false), "/admin/subscriptions");

  await expect(page.getByText("Sin acceso")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});

test("el admin asigna un socio con comisión y lo edita", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/partners");
  const partner = `Socio ${crypto.randomUUID()}`;
  await addPartner(page, partner);
  const { client, product } = await seedNames(page);

  await page.goto("/admin/subscriptions");
  await page.getByRole("button", { name: "Nueva suscripción" }).click();
  const dialog = page.getByRole("dialog");
  await pick(page, "Cliente", client);
  await pick(page, "Producto", product);
  await pick(page, "Socio", partner);
  await dialog.getByLabel("Comisión (COP)").fill("5000");
  await dialog.getByLabel("Duración").selectOption("months");
  await dialog.getByLabel("Mensualidades").fill("3");
  await dialog.getByLabel("Receptor").selectOption("partner");
  await dialog.getByRole("button", { name: "Crear suscripción" }).click();
  await expect(dialog).toBeHidden();

  const row = await findRow(page, "suscripciones", client);
  await expect(row).toContainText(partner);
  await expect(row).toContainText("5.000");
  await expect(row).toContainText("3 mensualidades");

  await rowAction(page, row, "Editar");
  await dialog.getByLabel("Duración").selectOption("once");
  await dialog.getByRole("button", { name: "Guardar suscripción" }).click();
  await expect(row).toContainText("Única");
  await expect(row).not.toContainText("3 mensualidades");
});

test("el admin activa, suspende, reactiva y cancela una suscripción", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/clients");
  const { client, product } = await seedNames(page);
  await addSubscription(page, client, product);

  const row = await findRow(page, "suscripciones", client);
  await expect(row).toContainText("Pendiente");
  await row.getByRole("button", { name: /^Acciones de/ }).click();
  await expect(page.getByRole("menuitem", { name: "Suspender" }))
    .toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Avisar por WhatsApp" }))
    .toBeVisible();
  await page.keyboard.press("Escape");

  await rowAction(page, row, "Activar");
  await expect(row).toContainText("Activa");
  await rowAction(page, row, "Suspender");
  await expect(row).toContainText("Suspendida");
  await rowAction(page, row, "Reactivar");
  await expect(row).toContainText("Activa");

  page.once("dialog", (dialog) => dialog.accept());
  await rowAction(page, row, "Cancelar");
  await expect(row).toContainText("Cancelada");
  // Cancelada ya no tiene más transiciones.
  await row.getByRole("button", { name: /^Acciones de/ }).click();
  await expect(page.getByRole("menuitem", { name: "Activar" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Cancelar" }))
    .toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Avisar por WhatsApp" }))
    .toHaveCount(0);
});

test("el admin ve el historial de cambios de una suscripción", async ({ page }) => {
  const email = await createUser(true);
  await signInAt(page, email, "/admin/clients");
  const { client, product } = await seedNames(page);
  await addSubscription(page, client, product);

  const row = await findRow(page, "suscripciones", client);
  await rowAction(page, row, "Historial");
  await expect(page.getByText("Sin cambios registrados")).toBeVisible();
  await page.keyboard.press("Escape");

  await rowAction(page, row, "Activar");
  await expect(row).toContainText("Activa");
  await rowAction(page, row, "Historial");
  const entry = page
    .getByRole("dialog")
    .getByRole("row", { name: new RegExp(`${email}.*Estado`) });
  await expect(entry).toContainText(email);
  await expect(entry).toContainText("Pendiente");
  await expect(entry).toContainText("Activa");
});

test("el admin ve las mensualidades de una suscripción", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/clients");
  const { client, product } = await seedNames(page);
  await addSubscription(page, client, product);

  const row = await findRow(page, "suscripciones", client);
  await rowAction(page, row, "Mensualidades");
  await expect(page.getByText("Sin mensualidades")).toBeVisible();
  await page.keyboard.press("Escape");

  // Sin API de escritura: se siembra por la conexión directa.
  const db = new pg.Client({ connectionString: process.env.DB_URL });
  await db.connect();
  await db.query("select public.generate_installments()");
  await db.query(
    `insert into public.installments (subscription_id, due_date, amount, status)
     select s.id, current_date - 30, 50000, 'pending'
     from public.subscriptions s join public.clients c on c.id = s.client_id
     where c.name = $1`,
    [client],
  );
  await db.end();

  await rowAction(page, row, "Mensualidades");
  const installments = page.getByRole("dialog");
  await expect(installments.getByRole("row", { name: /Vencida/ }))
    .toContainText("50.000");
  await expect(installments.getByRole("row", { name: /Por activar/ }))
    .toBeVisible();
});

test("el admin paga la primera mensualidad y activa la suscripción", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/clients");
  const { client, product } = await seedNames(page);
  await addSubscription(page, client, product);
  const row = await findRow(page, "suscripciones", client);
  await expect(row).toContainText("Pendiente");

  // Sin API de escritura: la mensualidad se siembra por la conexión directa.
  const db = new pg.Client({ connectionString: process.env.DB_URL });
  await db.connect();
  await db.query(
    `insert into public.installments (subscription_id, due_date, amount, status)
     select s.id, current_date - 30, 50000, 'to_activate'
     from public.subscriptions s join public.clients c on c.id = s.client_id
     where c.name = $1`,
    [client],
  );
  await db.end();

  await rowAction(page, row, "Mensualidades");
  const installments = page.getByRole("dialog");
  await expect(installments.getByRole("row", { name: /Por activar/ }))
    .toBeVisible();

  // Un importe que no es una mensualidad completa se rechaza.
  await installments.getByLabel("Importe recibido (COP)").fill("30000");
  await installments.getByRole("button", { name: "Registrar pago" }).click();
  await expect(page.getByRole("alert").filter({
    hasText: "El importe no corresponde a mensualidades completas",
  })).toBeVisible();

  await installments.getByLabel("Importe recibido (COP)").fill("50000");
  await installments.getByRole("button", { name: "Registrar pago" }).click();
  await expect(installments.getByRole("row", { name: /Pagada/ }))
    .toContainText("50.000");
  await page.keyboard.press("Escape");
  await expect(row).toContainText("Activa");
});
