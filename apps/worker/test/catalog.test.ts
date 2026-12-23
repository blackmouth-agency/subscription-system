// #74: catálogo (Productos, Clientes, Socios) por HTTP, solo admins. Porta
// la intención de api.test.ts (Deno) y de products/clients/partners.test.sql
// (pgTAP). Cada prueba crea sus propios datos.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, mailbox, newIp, signedInAdmin } from "./helpers.ts";

// Admin con sesión y un atajo para llamar a la API con su cookie.
async function asAdmin() {
  const mail = mailbox();
  const ip = newIp();
  const admin = await signedInAdmin(mail, ip);
  const api = (path: string, init: { method?: string; json?: unknown } = {}) =>
    call(mail, `/api${path}`, { ip, cookie: admin.cookie, ...init });
  return { ...admin, api };
}

const unique = (name: string) => `${name} ${crypto.randomUUID()}`;

describe("productos", () => {
  it("un admin crea un producto y lo ve en la lista", async () => {
    const { api } = await asAdmin();
    const name = unique("Hosting");

    const created = await api("/products", { json: { name, price: 50000 } });
    expect(created.status).toBe(201);
    const product = await created.json<Record<string, unknown>>();
    expect(product).toMatchObject({
      name,
      description: "",
      price: 50000,
      is_active: true,
    });

    const list = await (await api("/products")).json<{ name: string }[]>();
    expect(list.some((p) => p.name === name)).toBe(true);
  });

  it("rechaza datos inválidos con 400", async () => {
    const { api } = await asAdmin();
    for (
      const json of [
        { name: "  ", price: 1000 },
        { name: "x", price: 0 },
        { name: "x", price: 10.5 },
        { name: "x", description: "d".repeat(501), price: 1000 },
      ]
    ) {
      expect((await api("/products", { json })).status).toBe(400);
    }
  });

  it("un admin edita un producto en parte", async () => {
    const { api } = await asAdmin();
    const created = await api("/products", {
      json: { name: unique("Hosting"), description: "Plan básico", price: 1 },
    });
    const { id } = await created.json<{ id: string }>();

    const patched = await api(`/products/${id}`, {
      method: "PATCH",
      json: { price: 60000 },
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      id,
      price: 60000,
      description: "Plan básico",
    });
  });

  it("editar: sin cambios 400 e id inexistente 404", async () => {
    const { api } = await asAdmin();
    const path = `/products/${crypto.randomUUID()}`;
    const patch = (json: unknown) => api(path, { method: "PATCH", json });

    expect((await patch({})).status).toBe(400);
    const missing = await patch({ name: "x" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      message: "Producto no encontrado",
    });
  });
});

describe("clientes", () => {
  it("un admin crea, edita en parte y lista clientes", async () => {
    const { api } = await asAdmin();
    const name = unique("Acme");

    const created = await api("/clients", {
      json: { name, email: "a@acme.co" },
    });
    expect(created.status).toBe(201);
    const client = await created.json<{ id: string }>();
    // Los que crea el admin son comerciales (los naturales llegan con los
    // cobros únicos).
    expect(client).toMatchObject({ phone: "", type: "commercial" });

    const patched = await api(`/clients/${client.id}`, {
      method: "PATCH",
      json: { phone: "3001234567" },
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      phone: "3001234567",
      email: "a@acme.co",
    });

    const list = await (await api("/clients")).json<{ name: string }[]>();
    expect(list.some((c) => c.name === name)).toBe(true);
  });

  it("datos inválidos 400 e id inexistente 404", async () => {
    const { api } = await asAdmin();
    for (const json of [{ name: " " }, { name: "x", email: "no-es-correo" }]) {
      expect((await api("/clients", { json })).status).toBe(400);
    }
    const path = `/clients/${crypto.randomUUID()}`;
    const patch = (json: unknown) => api(path, { method: "PATCH", json });
    expect((await patch({})).status).toBe(400);
    const missing = await patch({ name: "x" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ message: "Cliente no encontrado" });
  });
});

describe("socios", () => {
  it("un admin crea, desactiva y lista socios", async () => {
    const { api } = await asAdmin();
    const name = unique("Socio");

    const created = await api("/partners", {
      json: { name, receiving_account: "Bancolombia 123" },
    });
    expect(created.status).toBe(201);
    const partner = await created.json<{ id: string; is_active: boolean }>();
    expect(partner.is_active).toBe(true);

    const patched = await api(`/partners/${partner.id}`, {
      method: "PATCH",
      json: { is_active: false },
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      is_active: false,
      receiving_account: "Bancolombia 123",
    });

    const list = await (await api("/partners")).json<
      { name: string; is_active: boolean }[]
    >();
    expect(list.find((p) => p.name === name)?.is_active).toBe(false);
  });

  it("datos inválidos 400 e id inexistente 404", async () => {
    const { api } = await asAdmin();
    for (
      const json of [
        { name: " " },
        { name: "x", email: "no-es-correo" },
        { name: "x", receiving_account: "c".repeat(201) },
      ]
    ) {
      expect((await api("/partners", { json })).status).toBe(400);
    }
    const path = `/partners/${crypto.randomUUID()}`;
    const patch = (json: unknown) => api(path, { method: "PATCH", json });
    expect((await patch({})).status).toBe(400);
    const missing = await patch({ name: "x" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ message: "Socio no encontrado" });
  });
});

describe("solo admins", () => {
  const resources = [
    ["products", { name: "x", price: 1000 }],
    ["clients", { name: "x" }],
    ["partners", { name: "x" }],
  ] as const;

  for (const [resource, json] of resources) {
    const requests = [
      { method: "GET", path: `/api/${resource}` },
      { method: "POST", path: `/api/${resource}`, json },
      {
        method: "PATCH",
        path: `/api/${resource}/${crypto.randomUUID()}`,
        json: { name: "x" },
      },
    ];

    it(`${resource}: sin sesión 401`, async () => {
      for (const { path, ...init } of requests) {
        const res = await call(mailbox(), path, { ip: newIp(), ...init });
        expect(res.status, `${init.method} ${path}`).toBe(401);
      }
    });

    it(`${resource}: con sesión sin el rol 403`, async () => {
      const mail = mailbox();
      const ip = newIp();
      const { userId, cookie } = await signedInAdmin(mail, ip);
      await env.DB.prepare("delete from admins where user_id = ?1")
        .bind(userId).run();
      for (const { path, ...init } of requests) {
        const res = await call(mail, path, { ip, cookie, ...init });
        expect(res.status, `${init.method} ${path}`).toBe(403);
        expect(await res.json()).toEqual({ message: "No tienes acceso." });
      }
    });
  }
});
