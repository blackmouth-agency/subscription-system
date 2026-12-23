// #69: registro, confirmación, inicio y cierre de sesión y recuperación de
// clave con Better Auth sobre D1 local. Los correos quedan en un buzón falso.
import { describe, expect, it } from "vitest";
import { call, mailbox, newEmail, newIp, sessionCookie } from "./helpers.ts";

const password = "clave-larga-1";

// Usuario con correo ya confirmado, por el mismo camino que en el portal.
async function verifiedUser(mail: ReturnType<typeof mailbox>, ip: string) {
  const email = newEmail();
  await call(mail, "/api/auth/sign-up/email", {
    ip,
    json: { name: "Ana", email, password },
  });
  await call(mail, mail.linkTo(email), { ip });
  return email;
}

describe("registro con correo y clave", () => {
  it("exige confirmar el correo antes de iniciar sesión", async () => {
    const mail = mailbox();
    const email = newEmail();
    const ip = newIp();

    const signUp = await call(mail, "/api/auth/sign-up/email", {
      ip,
      json: { name: "Ana", email, password },
    });
    expect(signUp.status).toBe(200);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].subject).toBe("Confirma tu correo");

    const early = await call(mail, "/api/auth/sign-in/email", {
      ip,
      json: { email, password },
    });
    expect(early.status).toBe(403);

    const verified = await call(mail, mail.linkTo(email), { ip });
    expect(verified.status).toBeLessThan(400);

    const signIn = await call(mail, "/api/auth/sign-in/email", {
      ip,
      json: { email, password },
    });
    expect(signIn.status).toBe(200);
    const cookie = sessionCookie(signIn);

    const session = await call(mail, "/api/auth/get-session", {
      ip,
      headers: { cookie },
    });
    expect(await session.json()).toMatchObject({ user: { email } });

    const signOut = await call(mail, "/api/auth/sign-out", {
      ip,
      method: "POST",
      headers: { cookie },
    });
    expect(signOut.status).toBe(200);

    const after = await call(mail, "/api/auth/get-session", {
      ip,
      headers: { cookie },
    });
    expect(await after.json()).toBeNull();
  });
});

describe("recuperación de clave", () => {
  it("cambia la clave con el enlace del correo", async () => {
    const mail = mailbox();
    const ip = newIp();
    const email = await verifiedUser(mail, ip);

    const asked = await call(mail, "/api/auth/request-password-reset", {
      ip,
      json: { email, redirectTo: "http://localhost/nueva-clave" },
    });
    expect(asked.status).toBe(200);
    const resetMail = mail.sent.findLast((m) => m.to === email);
    expect(resetMail?.subject).toBe("Recupera tu clave");

    // El enlace lleva al portal con el token en la URL.
    const link = await call(mail, mail.linkTo(email), { ip });
    const target = new URL(link.headers.get("location")!);
    expect(target.pathname).toBe("/nueva-clave");
    const token = target.searchParams.get("token");

    const reset = await call(mail, "/api/auth/reset-password", {
      ip,
      json: { token, newPassword: "otra-clave-2" },
    });
    expect(reset.status).toBe(200);

    const old = await call(mail, "/api/auth/sign-in/email", {
      ip,
      json: { email, password },
    });
    expect(old.status).toBe(401);
    const fresh = await call(mail, "/api/auth/sign-in/email", {
      ip,
      json: { email, password: "otra-clave-2" },
    });
    expect(fresh.status).toBe(200);
  });

  it("no revela si el correo existe", async () => {
    const mail = mailbox();
    const asked = await call(mail, "/api/auth/request-password-reset", {
      ip: newIp(),
      json: { email: newEmail(), redirectTo: "http://localhost/nueva-clave" },
    });
    expect(asked.status).toBe(200);
    expect(mail.sent).toHaveLength(0);
  });
});
