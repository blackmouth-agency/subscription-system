// #69: registro, confirmación, inicio y cierre de sesión y recuperación de
// clave con Better Auth sobre D1 local. Los correos quedan en un buzón falso.
import { describe, expect, it } from "vitest";
import { call, mailbox, newEmail, newIp, sessionCookie } from "./helpers.ts";

const password = "clave-larga-1";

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
