import { expect, test } from "@playwright/test";
import { addPartner, createUser, findRow, rowAction, signInAt } from "./helpers";

test("el admin crea un socio, lo edita y ve el cambio", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/partners");
  const name = `Socio ${crypto.randomUUID()}`;
  await addPartner(page, name, { contact: "Laura", account: "Bancolombia 123" });

  const row = await findRow(page, "socios", name);
  await expect(row).toContainText("Laura");
  await expect(row).toContainText("Activo");

  await rowAction(page, row, "Editar");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Teléfono / WhatsApp").fill("3001234567");
  await dialog.getByLabel("Activo").uncheck();
  await dialog.getByRole("button", { name: "Guardar socio" }).click();

  await expect(row).toContainText("3001234567");
  await expect(row).toContainText("Inactivo");
});

test("una cuenta sin el rol ve sin acceso", async ({ page }) => {
  await signInAt(page, await createUser(false), "/admin/partners");

  await expect(page.getByText("Sin acceso")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});
