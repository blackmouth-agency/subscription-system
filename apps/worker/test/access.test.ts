// #73: acceso de administradores con Better Auth sobre D1 local. Los
// correos quedan en un buzón falso; cada prueba crea sus propios datos.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createAdminSql } from "../scripts/admin-sql.ts";
import { createApiKeySql } from "../scripts/api-key-sql.ts";
import {
  call,
  mailbox,
  newEmail,
  newIp,
  password,
  sessionCookie,
  signedInAdmin,
} from "./helpers.ts";

describe("acceso", () => {
  it("sin sesión responde 401", async () => {
    const response = await call(mailbox(), "/api/me", { ip: newIp() });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ message: "Inicia sesión." });
  });

  it("un admin dado de alta por SQL elige su contraseña y entra", async () => {
    const mail = mailbox();
    const ip = newIp();
    const email = newEmail();
    await env.DB.exec(createAdminSql({ email, name: "Ana" }));

    const asked = await call(mail, "/api/auth/request-password-reset", {
      ip,
      json: { email, redirectTo: "http://localhost/nueva-contrasena" },
    });
    expect(asked.status).toBe(200);
    expect(mail.sent.at(-1)).toMatchObject({
      to: email,
      subject: "Recupera tu contraseña",
    });

    // El enlace del correo lleva al portal con el token en la URL.
    const link = await call(mail, mail.linkTo(email), { ip });
    const target = new URL(link.headers.get("location")!);
    expect(target.pathname).toBe("/nueva-contrasena");
    const token = target.searchParams.get("token");

    const reset = await call(mail, "/api/auth/reset-password", {
      ip,
      json: { token, newPassword: "clave-larga-1" },
    });
    expect(reset.status).toBe(200);

    const signIn = await call(mail, "/api/auth/sign-in/email", {
      ip,
      json: { email, password: "clave-larga-1" },
    });
    expect(signIn.status).toBe(200);

    const me = await call(mail, "/api/me", {
      ip,
      cookie: sessionCookie(signIn),
    });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ user: { email, name: "Ana" } });
  });

  it("con sesión pero sin el rol responde 403", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { userId, cookie } = await signedInAdmin(mail, ip);
    await env.DB.prepare("delete from admins where user_id = ?1")
      .bind(userId).run();

    const response = await call(mail, "/api/me", { ip, cookie });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "No tienes acceso." });
  });

  it("no existe la ruta de registro", async () => {
    const response = await call(mailbox(), "/api/auth/sign-up/email", {
      ip: newIp(),
      json: { name: "Eva", email: newEmail(), password: "clave-larga-1" },
    });
    expect(response.status).toBe(404);
  });
});

describe("cambio de contraseña", () => {
  it("con la actual cambia la contraseña y la anterior deja de servir",
    async () => {
      const mail = mailbox();
      const ip = newIp();
      const { email, cookie } = await signedInAdmin(mail, ip);

      const changed = await call(mail, "/api/auth/change-password", {
        ip,
        cookie,
        json: { currentPassword: password, newPassword: "otra-clave-2" },
      });
      expect(changed.status).toBe(200);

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

  it("con la actual equivocada no la cambia", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { email, cookie } = await signedInAdmin(mail, ip);

    const changed = await call(mail, "/api/auth/change-password", {
      ip,
      cookie,
      json: { currentPassword: "equivocada-0", newPassword: "otra-clave-2" },
    });
    expect(changed.status).toBe(400);
    expect(await changed.json()).toMatchObject({ code: "INVALID_PASSWORD" });

    const same = await call(mail, "/api/auth/sign-in/email", {
      ip,
      json: { email, password },
    });
    expect(same.status).toBe(200);
  });
});

describe("cierre de sesión", () => {
  it("después de salir la sesión ya no sirve", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { cookie } = await signedInAdmin(mail, ip);

    const out = await call(mail, "/api/auth/sign-out", {
      ip,
      cookie,
      method: "POST",
    });
    expect(out.status).toBe(200);

    const me = await call(mail, "/api/me", { ip, cookie });
    expect(me.status).toBe(401);
  });
});

describe("recuperación de contraseña", () => {
  it("no revela si el correo existe", async () => {
    const mail = mailbox();
    const asked = await call(mail, "/api/auth/request-password-reset", {
      ip: newIp(),
      json: { email: newEmail(), redirectTo: "http://localhost/x" },
    });
    expect(asked.status).toBe(200);
    expect(mail.sent).toHaveLength(0);
  });

  it("el enlace sirve una vez y cierra las sesiones abiertas", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { email, cookie } = await signedInAdmin(mail, ip);
    await call(mail, "/api/auth/request-password-reset", {
      ip,
      json: { email, redirectTo: "http://localhost/nueva-contrasena" },
    });
    const link = mail.linkTo(email);
    const first = await call(mail, link, { ip });
    const token = new URL(first.headers.get("location")!).searchParams
      .get("token");

    const short = await call(mail, "/api/auth/reset-password", {
      ip,
      json: { token, newPassword: "corta12" },
    });
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });

    const reset = await call(mail, "/api/auth/reset-password", {
      ip,
      json: { token, newPassword: "otra-clave-2" },
    });
    expect(reset.status).toBe(200);
    expect((await call(mail, "/api/me", { ip, cookie })).status).toBe(401);

    const again = await call(mail, link, { ip });
    const target = new URL(again.headers.get("location")!);
    expect(target.pathname).toBe("/nueva-contrasena");
    expect(target.searchParams.get("error")).toBe("INVALID_TOKEN");
  });
});

describe("orígenes", () => {
  const ask = (redirectTo: string, vars?: Record<string, string>) =>
    call(mailbox(), "/api/auth/request-password-reset", {
      ip: newIp(),
      json: { email: newEmail(), redirectTo },
      vars,
    });

  it("no manda enlaces que lleven a otro sitio", async () => {
    expect((await ask("https://malo.example/x")).status).toBe(403);
  });

  it("acepta los orígenes de TRUSTED_ORIGINS (Vite en desarrollo)",
    async () => {
      const vite = "http://localhost:5173/nueva-contrasena";
      expect((await ask(vite)).status).toBe(403);
      const vars = { TRUSTED_ORIGINS: "http://localhost:5173" };
      expect((await ask(vite, vars)).status).toBe(200);
    });
});

// Contra CSRF: una mutación con la cookie de sesión solo desde el origen
// del portal (o TRUSTED_ORIGINS). No aplica a lecturas, a `x-api-key` ni al
// webhook de Wompi (lo autoriza su firma).
describe("origen de las mutaciones con cookie", () => {
  const evil = "https://malo.example";

  it("otro origen o sin origen: 403 y nada creado", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { cookie } = await signedInAdmin(mail, ip);
    const name = `Cliente ${crypto.randomUUID()}`;
    for (const origin of [evil, null]) {
      const res = await call(mail, "/api/clients", {
        ip, cookie, origin, json: { name },
      });
      expect(res.status, String(origin)).toBe(403);
      expect(await res.json()).toEqual({ message: "Origen no permitido." });
    }
    const found = await env.DB.prepare(
      "select count(*) as n from clients where name = ?1",
    ).bind(name).first<number>("n");
    expect(found).toBe(0);
    // Desde el portal sí.
    const ok = await call(mail, "/api/clients", { ip, cookie, json: { name } });
    expect(ok.status).toBe(201);
  });

  it("lecturas desde otro origen y TRUSTED_ORIGINS pasan", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { cookie } = await signedInAdmin(mail, ip);
    const read = await call(mail, "/api/clients", { ip, cookie, origin: evil });
    expect(read.status).toBe(200);
    const vite = "http://localhost:5173";
    const res = await call(mail, "/api/clients", {
      ip, cookie, origin: vite, json: { name: "Vite" },
      vars: { TRUSTED_ORIGINS: vite },
    });
    expect(res.status).toBe(201);
  });

  it("no aplica a la clave de API", async () => {
    const { key, sql } = await createApiKeySql({ name: "Lazefore pruebas" });
    await env.DB.exec(sql);
    const res = await call(mailbox(), "/api/charges", {
      ip: newIp(),
      origin: evil,
      headers: { "x-api-key": key, "idempotency-key": crypto.randomUUID() },
      json: {
        source: "lazefore",
        external_order_id: `pedido-${crypto.randomUUID()}`,
        concept: "Sello",
        amount: 1500,
        client: {
          name: "Ana",
          email: `c-${crypto.randomUUID()}@test.local`,
          type: "natural",
        },
      },
    });
    expect(res.status).not.toBe(403);
  });
});

