import { expect, type Locator, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const admin = createClient(process.env.API_URL!, process.env.SECRET_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const password = "clave-de-prueba-123";

// Crea una cuenta confirmada; con isAdmin, le da el rol por SQL directo.
export async function createUser(isAdmin: boolean): Promise<string> {
  const email = `e2e-${crypto.randomUUID()}@test.local`;
  const { data } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (isAdmin) {
    const db = new pg.Client({ connectionString: process.env.DB_URL });
    await db.connect();
    await db.query("insert into public.admins (user_id) values ($1)", [
      data.user!.id,
    ]);
    await db.end();
  }
  return email;
}

export async function signInAt(page: Page, email: string, path = "/") {
  await page.goto(path);
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
}

// Los helpers de abajo manejan las pantallas de lista: botón «Nuevo …»,
// modal, buscador y menú «⋯» de cada fila.
// Espera a que el inicio de sesión termine antes de navegar: recargar antes
// perdería la sesión.
async function goTo(page: Page, path: string) {
  await page.getByRole("button", { name: "Cerrar sesión" }).waitFor();
  await page.goto(path);
}

async function submitModal(page: Page, name: string) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name, exact: true }).click();
  await expect(dialog).toBeHidden();
}

export async function addClient(page: Page, name: string, contact = "") {
  await goTo(page, "/admin/clients");
  await page.getByRole("button", { name: "Nuevo cliente" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre o razón social").fill(name);
  if (contact) await dialog.getByLabel("Contacto").fill(contact);
  await submitModal(page, "Crear cliente");
}

export async function addProduct(page: Page, name: string, price = "50000") {
  await goTo(page, "/admin/products");
  await page.getByRole("button", { name: "Nuevo producto" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre", { exact: true }).fill(name);
  await dialog.getByLabel("Precio (COP)").fill(price);
  await submitModal(page, "Crear producto");
}

export async function addPartner(page: Page, name: string, extra = {}) {
  const { contact = "", account = "" } = extra as Record<string, string>;
  await goTo(page, "/admin/partners");
  await page.getByRole("button", { name: "Nuevo socio" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre o razón social").fill(name);
  if (contact) await dialog.getByLabel("Contacto").fill(contact);
  if (account) await dialog.getByLabel("Cuenta receptora").fill(account);
  await submitModal(page, "Crear socio");
}

// Elige una opción de un autocomplete escribiendo parte de su texto.
export async function pick(page: Page, label: string, text: string) {
  await page.getByRole("dialog").getByLabel(label, { exact: true }).fill(text);
  await page.getByRole("option", { name: text }).click();
}

// Busca en la lista y devuelve la fila.
export async function findRow(page: Page, noun: string, text: string) {
  await page.getByRole("searchbox", { name: `Buscar ${noun}` }).fill(text);
  return page.getByRole("row", { name: new RegExp(text) });
}

// Abre el menú «⋯» de una fila y elige una acción.
export async function rowAction(page: Page, row: Locator, item: string) {
  await row.getByRole("button", { name: /^Acciones de/ }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

export async function addSubscription(
  page: Page,
  client: string,
  product: string,
) {
  await goTo(page, "/admin/subscriptions");
  await page.getByRole("button", { name: "Nueva suscripción" }).click();
  await pick(page, "Cliente", client);
  await pick(page, "Producto", product);
  await submitModal(page, "Crear suscripción");
}
