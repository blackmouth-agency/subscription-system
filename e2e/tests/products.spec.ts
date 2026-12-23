import {
  addProduct,
  createUser,
  expect,
  findRow,
  rowAction,
  signInAt,
  test,
} from "./helpers";

test("el admin crea un producto y lo ve en la lista", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/products");
  const name = `Hosting ${crypto.randomUUID()}`;
  await addProduct(page, name);

  const row = await findRow(page, "productos", name);
  await expect(row).toBeVisible();
  await expect(row).toContainText("50.000");
});

test("el admin edita un producto y ve el cambio", async ({ page }) => {
  await signInAt(page, await createUser(true), "/admin/products");
  const name = `Hosting ${crypto.randomUUID()}`;
  await addProduct(page, name);

  const row = await findRow(page, "productos", name);
  await rowAction(page, row, "Editar");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Precio (COP)")).toHaveValue("50000");
  await dialog.getByLabel("Precio (COP)").fill("65000");
  await dialog.getByRole("button", { name: "Guardar producto" }).click();

  await expect(row).toContainText("65.000");
});

test("una cuenta sin el rol ve sin acceso", async ({ page }) => {
  await signInAt(page, await createUser(false), "/admin/products");

  await expect(page.getByText("Sin acceso")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});
