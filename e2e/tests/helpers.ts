import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { createAdminSql } from "../../apps/worker/scripts/admin-sql.ts";
import { wompiChecksum } from "../../apps/worker/src/shared/wompi.ts";
import { baseURL } from "../playwright.config";

export { expect };

const newIp = () =>
  `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 256)).join(".")}`;

// Cada prueba llega desde una IP distinta (`cf-connecting-ip`, que en local
// manda el cliente): el rate limit de inicio de sesión cuenta por IP y las
// pruebas no se frenan entre sí. Importar `test` de aquí, no de Playwright.
export const test = base.extend<{ ip: string }>({
  ip: async ({}, use) => use(newIp()),
  extraHTTPHeaders: async ({ ip }, use) => use({ "cf-connecting-ip": ip }),
});

export const password = "clave-de-prueba-123";

export const newEmail = (name = "e2e") =>
  `${name}-${crypto.randomUUID()}@test.local`;

// SQL contra la D1 local del Worker de las pruebas, como `wrangler d1
// execute` en un ambiente real, pero por la API de D1 del explorador local
// de `wrangler dev`: corre en el mismo proceso que el Worker. Otro proceso
// sobre el mismo SQLite (el CLI) choca con él (SQLITE_BUSY).
export async function d1(sql: string) {
  const api = `${baseURL}/cdn-cgi/local/explorer/api/d1/database`;
  const { result } = await (await fetch(api)).json();
  const id = result.find((db: { name: string }) => db.name === "DB").uuid;
  const response = await fetch(`${api}/${id}/raw`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql }),
  });
  if (!response.ok) throw new Error(await response.text());
}

// Dispara el Cron Trigger `cron` del Worker local, como lo haría Cloudflare
// (endpoint de `wrangler dev`).
export async function runCron(cron: string) {
  const url = new URL(`${baseURL}/cdn-cgi/local/scheduled`);
  url.searchParams.set("cron", cron);
  const response = await fetch(url);
  if (!response.ok) throw new Error(await response.text());
}

// Alta de un admin con el script SQL del Worker (sin contraseña).
export async function createAdmin(email: string) {
  await d1(createAdminSql({ email, name: "Admin" }));
}

type SentMail = { messageId: string; to: string[]; sentAt: string };

// Último enlace que el Worker mandó a `email`. Los correos no salen: el
// Worker local (`wrangler dev`) los guarda y los expone en su explorador.
export async function lastLinkTo(email: string): Promise<string> {
  const api = `${baseURL}/cdn-cgi/local/explorer/api/local/email/sending`;
  for (let attempt = 0; attempt < 20; attempt++) {
    const list = await (await fetch(`${api}?per_page=100`)).json();
    const mail = (list.result as SentMail[])
      .filter((m) => m.to.includes(email))
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt))[0];
    if (mail) {
      const id = encodeURIComponent(mail.messageId);
      const detail = await (await fetch(`${api}?email_id=${id}`)).json();
      const link = detail.result.text.match(/https?:\/\/\S+/)?.[0];
      if (link) return link;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No llegó el correo a ${email}`);
}

// Por HTTP, sin el portal: pide el enlace de recuperación y guarda
// `password` con él, como haría el admin la primera vez.
async function choosePassword(email: string) {
  const headers = {
    "content-type": "application/json",
    origin: baseURL,
    "cf-connecting-ip": newIp(),
  };
  await fetch(`${baseURL}/api/auth/request-password-reset`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email, redirectTo: `${baseURL}/nueva-contrasena` }),
  });
  const link = await fetch(await lastLinkTo(email), { redirect: "manual" });
  const token = new URL(link.headers.get("location")!).searchParams
    .get("token");
  await fetch(`${baseURL}/api/auth/reset-password`, {
    method: "POST",
    headers,
    body: JSON.stringify({ token, newPassword: password }),
  });
}

// Cuenta lista para entrar con `password`. Sin `isAdmin`, se le quita el
// rol después del alta: tiene sesión pero no acceso.
export async function createUser(isAdmin: boolean): Promise<string> {
  const email = newEmail();
  await createAdmin(email);
  await choosePassword(email);
  if (!isAdmin) {
    await d1(`delete from admins where user_id =
      (select id from "user" where email = '${email}');`);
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

// Wompi en las pruebas: el simulado de fake-wompi.ts y el secreto de
// eventos con que `serve:e2e` levanta el Worker.
const fakeWompiUrl = "http://localhost:8790";
const wompiEventsSecret = "test_events_e2e";

export type WompiTransaction = {
  id: string;
  status: string;
  amount_in_cents: number;
  currency: string;
  payment_link_id: string;
  reference: string;
  payment_method_type: string;
  created_at: string;
};

// Transacción de Wompi sobre el enlace `url` de un cobro.
export const wompiTransaction = (
  url: string,
  amount: number,
  overrides: Partial<WompiTransaction> = {},
): WompiTransaction => ({
  id: `e2e-${crypto.randomUUID()}`,
  status: "APPROVED",
  amount_in_cents: amount * 100,
  currency: "COP",
  payment_link_id: url.split("/").pop()!,
  reference: `ref-${crypto.randomUUID()}`,
  payment_method_type: "CARD",
  created_at: new Date().toISOString(),
  ...overrides,
});

// Wompi avisa el resultado de una transacción al webhook del Worker, firmado
// como lo hace Wompi.
export async function sendWompiEvent(tx: WompiTransaction) {
  const event = {
    event: "transaction.updated",
    data: { transaction: tx },
    environment: "test",
    signature: {
      properties: [
        "transaction.id",
        "transaction.status",
        "transaction.amount_in_cents",
      ],
      checksum: "",
    },
    timestamp: Math.floor(Date.now() / 1000),
  };
  event.signature.checksum = await wompiChecksum(event, wompiEventsSecret);
  const response = await fetch(`${baseURL}/api/wompi/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": newIp() },
    body: JSON.stringify(event),
  });
  if (!response.ok) throw new Error(await response.text());
}

// Una transacción que el webhook no avisó: solo la conciliación la verá.
export async function addWompiTransaction(tx: WompiTransaction) {
  const response = await fetch(`${fakeWompiUrl}/__test/transactions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(tx),
  });
  if (!response.ok) throw new Error(await response.text());
}

const fakeLazeforeUrl = "http://localhost:8791";
export const lazeforeEventsSecret = "secreto_de_lazefore_e2e";

export type LazeforeDelivery = {
  signature: string;
  raw: string;
  body: { id: string; type: string; data: Record<string, unknown> };
};

// Avisos de pago que recibió Lazefore simulado para el pedido `order`.
export async function lazeforeDeliveries(
  order: string,
): Promise<LazeforeDelivery[]> {
  const url = new URL(`${fakeLazeforeUrl}/__test/deliveries`);
  url.searchParams.set("order", order);
  return (await fetch(url)).json();
}

// Lazefore simulado responderá `status` a los avisos del pedido `order`.
export async function lazeforeResponds(order: string, status: number) {
  const response = await fetch(`${fakeLazeforeUrl}/__test/responses`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ order, status }),
  });
  if (!response.ok) throw new Error(await response.text());
}
