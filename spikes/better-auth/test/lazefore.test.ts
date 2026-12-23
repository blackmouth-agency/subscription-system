// #69: Lazefore crea Cobros únicos con una clave de API emitida por el
// admin. Una clave inválida o revocada es rechazada.
import { describe, expect, it } from "vitest";
import { call, grant, mailbox, newIp, signedIn } from "./helpers.ts";

// Admin con sesión y usuario de servicio Lazefore con rol manager.
async function setup() {
  const mail = mailbox();
  const ip = newIp();
  const admin = await signedIn(mail, ip);
  await grant("admins", admin.userId);
  const lazefore = await signedIn(mail, ip);
  await grant("managers", lazefore.userId);
  return { mail, ip, admin, lazefore };
}

async function issueKey(s: Awaited<ReturnType<typeof setup>>) {
  const response = await call(s.mail, "/api/admin/api-keys", {
    ip: s.ip,
    headers: { cookie: s.admin.cookie },
    json: { userId: s.lazefore.userId, name: "Lazefore" },
  });
  expect(response.status).toBe(201);
  return response.json<{ id: string; key: string }>();
}

const order = () => ({
  externalOrderId: `pedido-${crypto.randomUUID()}`,
  concept: "Plan anual",
  amount: 120000,
});

const createCharge = (
  s: Awaited<ReturnType<typeof setup>>,
  key: string,
  body: unknown = order(),
) =>
  call(s.mail, "/api/charges", {
    ip: s.ip,
    headers: { "x-api-key": key },
    json: body,
  });

describe("clave de API de Lazefore", () => {
  it("crea un Cobro único con la clave emitida", async () => {
    const s = await setup();
    const { key } = await issueKey(s);
    const body = order();

    const response = await createCharge(s, key, body);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      source: "lazefore",
      external_order_id: body.externalOrderId,
      amount: 120000,
      status: "pending",
    });

    const list = await call(s.mail, "/api/charges", {
      ip: s.ip,
      headers: { cookie: s.admin.cookie },
    });
    const { charges } = await list.json<{ charges: unknown[] }>();
    expect(charges).toContainEqual(
      expect.objectContaining({ external_order_id: body.externalOrderId }),
    );
  });

  it("rechaza una clave inválida", async () => {
    const s = await setup();
    const response = await createCharge(s, "clave-inventada");
    expect(response.status).toBe(401);
  });

  it("rechaza crear cobros sin clave, aunque haya sesión", async () => {
    const s = await setup();
    const response = await call(s.mail, "/api/charges", {
      ip: s.ip,
      headers: { cookie: s.lazefore.cookie },
      json: order(),
    });
    expect(response.status).toBe(401);
  });

  it("rechaza la clave tras revocarla", async () => {
    const s = await setup();
    const { id, key } = await issueKey(s);

    const revoked = await call(s.mail, `/api/admin/api-keys/${id}/revoke`, {
      ip: s.ip,
      method: "POST",
      headers: { cookie: s.admin.cookie },
    });
    expect(revoked.status).toBe(204);

    const response = await createCharge(s, key);
    expect(response.status).toBe(401);
  });

  it("rechaza la clave si su dueño ya no tiene rol", async () => {
    const s = await setup();
    const owner = await signedIn(s.mail, s.ip);
    const response = await call(s.mail, "/api/admin/api-keys", {
      ip: s.ip,
      headers: { cookie: s.admin.cookie },
      json: { userId: owner.userId, name: "Sin rol" },
    });
    const { key } = await response.json<{ key: string }>();

    expect((await createCharge(s, key)).status).toBe(403);
  });

  it("no deja a un usuario crearse claves por las rutas de Better Auth",
    async () => {
      const s = await setup();
      const response = await call(s.mail, "/api/auth/api-key/create", {
        ip: s.ip,
        headers: { cookie: s.lazefore.cookie },
        json: { name: "propia" },
      });
      expect(response.status).toBe(404);
    });

  // El plugin trae por defecto 10 usos por clave al día: Lazefore se
  // quedaría sin cobros a media mañana. Aquí: 60 por minuto, en D1.
  it("acepta 60 cobros por minuto y frena el siguiente", async () => {
    const s = await setup();
    const { key } = await issueKey(s);
    for (let i = 0; i < 60; i++) {
      expect((await createCharge(s, key)).status).toBe(201);
    }
    expect((await createCharge(s, key)).status).toBe(429);
  });
});
