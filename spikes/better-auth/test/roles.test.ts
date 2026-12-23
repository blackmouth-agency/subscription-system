// #69: los roles admin y manager se asignan solo por SQL y un middleware de
// Hono rechaza a quien no los tenga.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, mailbox, newIp, signedIn } from "./helpers.ts";

// Asignar un rol es SQL directo, como `wrangler d1 execute`.
const grant = (role: "admins" | "managers", userId: string) =>
  env.DB.prepare(`insert into ${role} (user_id) values (?1)`)
    .bind(userId).run();

describe("roles", () => {
  it("rechaza ver los cobros sin sesión", async () => {
    const response = await call(mailbox(), "/api/charges", { ip: newIp() });
    expect(response.status).toBe(401);
  });

  it("rechaza ver los cobros sin rol y los muestra al darle uno", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { userId, cookie } = await signedIn(mail, ip);

    const before = await call(mail, "/api/charges", { ip, headers: { cookie } });
    expect(before.status).toBe(403);

    await grant("managers", userId);
    const after = await call(mail, "/api/charges", { ip, headers: { cookie } });
    expect(after.status).toBe(200);
  });

  it("deja ver los cobros al admin", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { userId, cookie } = await signedIn(mail, ip);
    await grant("admins", userId);

    const response = await call(mail, "/api/charges", {
      ip,
      headers: { cookie },
    });
    expect(response.status).toBe(200);
  });

  it("reserva las claves de API al admin", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { userId, cookie } = await signedIn(mail, ip);
    await grant("managers", userId);

    const response = await call(mail, "/api/admin/api-keys", {
      ip,
      headers: { cookie },
      json: { userId, name: "Lazefore" },
    });
    expect(response.status).toBe(403);
  });
});
