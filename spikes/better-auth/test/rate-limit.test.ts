// #69: el rate limit de Better Auth vive en D1, no en la memoria del
// isolate: cada instancia del Worker ve los intentos de las demás.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, mailbox, newEmail, newIp } from "./helpers.ts";

const signIn = (ip: string) =>
  call(mailbox(), "/api/auth/sign-in/email", {
    ip,
    json: { email: newEmail(), password: "clave-larga-1" },
  });

describe("rate limit persistente", () => {
  it("frena el sexto inicio de sesión de una IP en un minuto", async () => {
    const ip = newIp();
    for (let i = 0; i < 5; i++) expect((await signIn(ip)).status).toBe(401);

    const blocked = await signIn(ip);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("x-retry-after"))).toBeGreaterThan(0);

    expect((await signIn(newIp())).status).toBe(401);
  });

  it("respeta los intentos que otra instancia dejó en D1", async () => {
    // Otra instancia del Worker ya contó 5 intentos de esta IP. La clave
    // del contador es la de Better Auth 1.7: `<ip>|<ruta>`.
    const ip = newIp();
    await env.DB.prepare(`insert into "rateLimit" (id, key, count,
        "lastRequest") values (?1, ?2, 5, ?3)`)
      .bind(crypto.randomUUID(), `${ip}|/sign-in/email`, Date.now())
      .run();

    expect((await signIn(ip)).status).toBe(429);
  });
});
