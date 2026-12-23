// #73: acceso al portal contra el Worker. Solo administradores, dados de
// alta por SQL; sin registro público.
import { type Page } from "@playwright/test";
import {
  createAdmin,
  createUser,
  expect,
  lastLinkTo,
  newEmail,
  password,
  signInAt,
  test,
} from "./helpers";

const adminArea = (page: Page) =>
  page.getByRole("region", { name: "Administración" });
const signOutButton = (page: Page) =>
  page.getByRole("button", { name: "Cerrar sesión" });
const signInButton = (page: Page) =>
  page.getByRole("button", { name: "Iniciar sesión" });

// Pide desde el portal el enlace para elegir una contraseña nueva.
async function requestLink(page: Page, email: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "¿Olvidaste tu contraseña?" }).click();
  await page.getByLabel("Correo").fill(email);
  await page.getByRole("button", { name: "Enviar enlace" }).click();
  await expect(
    page.getByText(
      `Te llegará un enlace a ${email} para recuperar tu contraseña.`,
    ),
  ).toBeVisible();
}

async function saveNewPassword(page: Page, newPassword: string) {
  await page.getByLabel("Contraseña nueva").fill(newPassword);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
}

async function signOut(page: Page) {
  await signOutButton(page).click();
  await expect(signInButton(page)).toBeVisible();
}

test("un admin dado de alta por script elige su contraseña con el enlace del correo y entra", async ({
  page,
}) => {
  const email = newEmail("alta");
  await createAdmin(email);

  await requestLink(page, email);
  await page.goto(await lastLinkTo(email));
  await saveNewPassword(page, password);
  await expect(
    page.getByText("Guardamos tu contraseña. Inicia sesión."),
  ).toBeVisible();
  await signInAt(page, email);

  await expect(adminArea(page)).toBeVisible();
  await expect(page.getByText("Sin acceso")).toHaveCount(0);
});

test("no hay forma de crear una cuenta desde el portal", async ({ page }) => {
  await page.goto("/");

  await expect(signInButton(page)).toBeVisible();
  await expect(page.getByText(/crear .*cuenta/i)).toHaveCount(0);
});

test("con una contraseña equivocada veo el error y puedo corregirla", async ({
  page,
}) => {
  const email = await createUser(true);

  await page.goto("/");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill("otra-clave-456");
  await signInButton(page).click();
  await expect(page.getByText("Correo o contraseña incorrectos.")).toBeVisible();
  await expect(signOutButton(page)).toBeHidden();

  await page.getByLabel("Contraseña").fill(password);
  await signInButton(page).click();
  await expect(adminArea(page)).toBeVisible();
});

test("mientras inicio sesión no puedo volver a enviar el formulario", async ({
  page,
}) => {
  const email = await createUser(true);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/auth/sign-in/email", async (route) => {
    await held;
    await route.continue();
  });

  await signInAt(page, email);

  await expect(signInButton(page)).toBeDisabled();
  release();
  await expect(adminArea(page)).toBeVisible();
});

test("con la sesión abierta, al reabrir el portal sigo dentro sin ver el formulario ni por un instante", async ({
  context,
  page,
}) => {
  await signInAt(page, await createUser(true));
  await expect(adminArea(page)).toBeVisible();

  // Anota si algún formulario llega a estar en la página.
  await context.addInitScript(() => {
    const seen = window as unknown as { formAppeared: boolean };
    seen.formAppeared = false;
    new MutationObserver(() => {
      if (document.querySelector("form")) seen.formAppeared = true;
    }).observe(document, { childList: true, subtree: true });
  });
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto("/");

  await expect(adminArea(reopened)).toBeVisible();
  expect(
    await reopened.evaluate(
      () => (window as unknown as { formAppeared: boolean }).formAppeared,
    ),
  ).toBe(false);
});

test("después de cerrar sesión, al reabrir el portal me pide iniciar sesión", async ({
  context,
  page,
}) => {
  await signInAt(page, await createUser(true));
  await signOut(page);

  await page.close();
  const reopened = await context.newPage();
  await reopened.goto("/");

  await expect(signInButton(reopened)).toBeVisible();
  await expect(adminArea(reopened)).toHaveCount(0);
});

test("una cuenta sin el rol ve «Sin acceso» y puede cerrar sesión", async ({
  page,
}) => {
  await signInAt(page, await createUser(false));

  await expect(page.getByText("Sin acceso")).toBeVisible();
  await expect(adminArea(page)).toHaveCount(0);
  await signOut(page);
});

async function changePassword(page: Page, current: string, next: string) {
  await page.getByRole("button", { name: "Mi cuenta" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Contraseña actual").fill(current);
  await dialog.getByLabel("Contraseña nueva").fill(next);
  await dialog.getByRole("button", { name: "Cambiar contraseña" }).click();
}

test("cambio mi contraseña con la actual y la anterior deja de servir", async ({
  page,
}) => {
  const email = await createUser(true);
  await signInAt(page, email);

  await changePassword(page, password, "clave-nueva-456");
  await expect(page.getByText("Cambiamos tu contraseña.")).toBeVisible();
  await page.getByRole("button", { name: "Listo" }).click();
  await signOut(page);

  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await signInButton(page).click();
  await expect(page.getByText("Correo o contraseña incorrectos.")).toBeVisible();
  await page.getByLabel("Contraseña").fill("clave-nueva-456");
  await signInButton(page).click();
  await expect(adminArea(page)).toBeVisible();
});

test("con mi contraseña actual equivocada veo que no es correcta", async ({
  page,
}) => {
  await signInAt(page, await createUser(true));

  await changePassword(page, "otra-clave-000", "clave-nueva-456");

  await expect(
    page.getByText("Tu contraseña actual no es correcta."),
  ).toBeVisible();
});

test("recupero mi contraseña con el enlace, que solo sirve una vez", async ({
  page,
}) => {
  const email = await createUser(true);
  await requestLink(page, email);
  const link = await lastLinkTo(email);
  await page.goto(link);

  await saveNewPassword(page, "corta12");
  await expect(
    page.getByText("La contraseña debe tener al menos 8 caracteres."),
  ).toBeVisible();
  await saveNewPassword(page, "clave-nueva-456");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill("clave-nueva-456");
  await signInButton(page).click();
  await expect(adminArea(page)).toBeVisible();
  await signOut(page);

  await page.goto(link);
  await expect(
    page.getByText("El enlace venció o ya se usó. Pide uno nuevo."),
  ).toBeVisible();
});
