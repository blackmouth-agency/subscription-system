import { expect, test } from "@playwright/test";
import { addClient, createUser, findRow, rowAction, signInAt } from "./helpers";

test("el admin crea un cliente, lo edita y ve el cambio", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/clients");
  const name = `Acme ${crypto.randomUUID()}`;
  await addClient(page, name, "Laura");

  const row = await findRow(page, "clientes", name);
  await expect(row).toContainText("Laura");
  await expect(row).toContainText("Comercial");

  await rowAction(page, row, "Editar");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Teléfono / WhatsApp").fill("3001234567");
  await dialog.getByRole("button", { name: "Guardar cliente" }).click();

  await expect(row).toContainText("3001234567");
});

test("una cuenta sin el rol ve sin acceso", async ({ page }) => {
  await signInAt(page, await createUser(false), "/admin/clients");

  await expect(page.getByText("Sin acceso")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});
