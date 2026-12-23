// #77: Cobros únicos por HTTP. Lazefore los crea con su clave de API
// (`x-api-key`) y un admin con su sesión; el admin los lista y ve su
// detalle. Porta la intención de charges.test.ts, charges-admin.test.ts y
// manager.test.ts (Deno) y de charges.test.sql (pgTAP). Cada cobro pending
// lleva su enlace de pago de Wompi (simulado, test/wompi.ts). Cada prueba
// crea sus datos.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApiKeySql } from "../scripts/api-key-sql.ts";
import { keyHash } from "../src/shared/key-hash.ts";
import { atOnce } from "./concurrency.ts";
import { call, mailbox, newIp, signedInAdmin } from "./helpers.ts";
import {
  signedEvent,
  type Transaction,
  transaction,
  useFakeWompi,
} from "./wompi.ts";

const wompi = useFakeWompi();

// Clave de API nueva de Lazefore, dada de alta por el mismo SQL que el
// script (en la realidad también es SQL).
async function newApiKey() {
  const { key, sql } = await createApiKeySql({ name: "Lazefore pruebas" });
  await env.DB.exec(sql);
  return key;
}

// Lazefore con su clave: atajos para crear y consultar cobros.
async function asLazefore(key?: string) {
  const apiKey = key ?? (await newApiKey());
  const mail = mailbox();
  const ip = newIp();
  const headers = (extra: Record<string, string> = {}) => ({
    "x-api-key": apiKey,
    ...extra,
  });
  const post = (json: unknown, idempotencyKey?: string) =>
    call(mail, "/api/charges", {
      ip,
      json,
      headers: headers(
        idempotencyKey ? { "idempotency-key": idempotencyKey } : {},
      ),
    });
  const get = (id: string) =>
    call(mail, `/api/charges/${id}`, { ip, headers: headers() });
  return { apiKey, post, get };
}

const countCharges = (orderId: string) =>
  env.DB.prepare("select count(*) as n from charges where external_order_id = ?1")
    .bind(orderId).first<number>("n");

const newClientEmail = () => `cliente-${crypto.randomUUID()}@test.local`;

const order = (overrides: Record<string, unknown> = {}) => ({
  source: "lazefore",
  external_order_id: `pedido-${crypto.randomUUID()}`,
  concept: "Sello personalizado",
  amount: 1500,
  client: { name: "Ana Pérez", email: newClientEmail(), type: "natural" },
  ...overrides,
});

describe("crear un cobro único", () => {
  it("Lazefore crea un cobro pending y lo consulta", async () => {
    const lazefore = await asLazefore();
    const body = order();

    const res = await lazefore.post(body, crypto.randomUUID());
    expect(res.status).toBe(201);
    const charge = await res.json<Record<string, unknown>>();
    expect(charge).toEqual({
      id: expect.any(String),
      source: "lazefore",
      external_order_id: body.external_order_id,
      concept: "Sello personalizado",
      amount: 1500,
      currency: "COP",
      status: "pending",
      review_reason: null,
      created_at: expect.any(String),
      link: {
        id: expect.any(String),
        url: expect.stringMatching(/^https:\/\/checkout\.wompi\.co\/l\/test_/),
        expires_at: expect.any(String),
      },
      client: body.client,
    });

    // Enlace de uso único, monto fijo en COP, que vence a las dos horas.
    const [link] = wompi.created();
    expect(link.path).toBe("/payment_links");
    expect(link.authorization).toBe("Bearer prv_test_simulado");
    expect(link.body).toEqual({
      name: "Sello personalizado",
      description: `Pedido ${body.external_order_id}`,
      single_use: true,
      collect_shipping: false,
      currency: "COP",
      amount_in_cents: 150000,
      expires_at: (charge.link as { expires_at: string }).expires_at,
      sku: charge.id,
    });
    const expires = Date.parse(link.body.expires_at as string);
    expect(Math.abs(expires - Date.now() - 2 * 3_600_000)).toBeLessThan(5_000);

    const read = await lazefore.get(charge.id as string);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(charge);
  });
});

type Link = { id: string; url: string; expires_at: string };
type ChargeBody = { id: string; status: string; link: Link | null };

// Historial de enlaces del cobro (lo que ve el admin en el detalle).
const linksOf = async (chargeId: string) =>
  (
    await env.DB.prepare(`select status, wompi_link_id, wompi_deactivated_at
      from charge_links where charge_id = ?1 order by created_at, rowid`)
      .bind(chargeId).all<Record<string, string | null>>()
  ).results;

// Wompi avisa el resultado de una transacción (webhook firmado).
async function wompiEvent(tx: Transaction) {
  const res = await call(mailbox(), "/api/wompi/events", {
    ip: newIp(),
    json: await signedEvent(tx),
  });
  expect(res.status).toBe(200);
}

// Vence el enlace vigente (el tiempo no pasa en la prueba).
const expireLinks = (chargeId: string) =>
  env.DB.prepare(`update charge_links set expires_at =
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 minute')
    where charge_id = ?1`).bind(chargeId).run();

describe("enlace de pago", () => {
  it("renueva el enlace vencido de un cobro pending y desactiva el anterior", async () => {
    const lazefore = await asLazefore();
    const key = crypto.randomUUID();
    const body = order();
    const first = await (await lazefore.post(body, key)).json<ChargeBody>();

    // Mientras siga vigente, un reintento devuelve el mismo.
    const again = await (await lazefore.post(body, key)).json<ChargeBody>();
    expect(again.link).toEqual(first.link);
    expect(wompi.created()).toHaveLength(1);

    await expireLinks(first.id);
    // El GET no presenta el vencido como utilizable.
    expect((await (await lazefore.get(first.id)).json<ChargeBody>()).link)
      .toBeNull();

    const renewed = await (await lazefore.post(body, key)).json<ChargeBody>();
    expect(renewed.link).not.toBeNull();
    expect(renewed.link!.url).not.toBe(first.link!.url);
    expect(wompi.created()).toHaveLength(2);

    // El anterior se desactiva en Wompi y ambos quedan en el historial.
    const oldId = first.link!.url.split("/").pop();
    const [patch] = wompi.deactivated();
    expect(patch.path).toBe(`/payment_links/${oldId}`);
    expect(patch.body).toEqual({ active: false });
    const links = await linksOf(first.id);
    expect(links.map((l) => l.status)).toEqual(["inactive", "active"]);
    expect(links[0].wompi_link_id).toBe(oldId);
    expect(links[0].wompi_deactivated_at).not.toBeNull();
  });

  it("no renueva el enlace de un cobro paid o review", async () => {
    const lazefore = await asLazefore();
    for (const status of ["paid", "review"]) {
      const key = crypto.randomUUID();
      const body = order();
      const { id } = await (await lazefore.post(body, key)).json<ChargeBody>();
      // El estado lo cambia Wompi (webhook); aquí, SQL.
      await expireLinks(id);
      await env.DB.prepare("update charges set status = ?2 where id = ?1")
        .bind(id, status).run();
      const charge = await (await lazefore.post(body, key)).json<ChargeBody>();
      expect(charge.status).toBe(status);
      expect(charge.link).toBeNull();
    }
    expect(wompi.created()).toHaveLength(2);
  });

  it("si Wompi falla responde 502 y el reintento crea el enlace", async () => {
    const lazefore = await asLazefore();
    const key = crypto.randomUUID();
    const body = order();
    wompi.fail = true;
    const res = await lazefore.post(body, key);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      message: "No se pudo generar el enlace de pago. Intenta de nuevo.",
    });

    wompi.fail = false;
    const retry = await lazefore.post(body, key);
    expect(retry.status).toBe(200);
    const charge = await retry.json<ChargeBody>();
    expect(charge.link).not.toBeNull();
    expect((await linksOf(charge.id)).map((l) => l.status))
      .toEqual(["failed", "active"]);
  });

  it("si desactivar en Wompi falla, se reintenta en la siguiente solicitud", async () => {
    const lazefore = await asLazefore();
    const key = crypto.randomUUID();
    const body = order();
    const { id } = await (await lazefore.post(body, key)).json<ChargeBody>();
    await expireLinks(id);
    // El vencido ya se retiró y Wompi cae: ni lo desactiva ni crea otro.
    await env.DB.prepare(`update charge_links set status = 'inactive'
      where charge_id = ?1`).bind(id).run();
    wompi.fail = true;
    expect((await lazefore.post(body, key)).status).toBe(502);
    expect((await linksOf(id))[0].wompi_deactivated_at).toBeNull();

    wompi.fail = false;
    expect((await lazefore.post(body, key)).status).toBe(200);
    expect((await linksOf(id))[0].wompi_deactivated_at).not.toBeNull();
  });

  it("una reserva abandonada se da por fallida y se crea otro enlace", async () => {
    const lazefore = await asLazefore();
    const key = crypto.randomUUID();
    const body = order();
    wompi.fail = true;
    const { status } = await lazefore.post(body, key);
    expect(status).toBe(502);
    const id = await env.DB.prepare(`select id from charges
      where external_order_id = ?1`).bind(body.external_order_id)
      .first<string>("id");
    // Una solicitud que murió a mitad dejó la reserva `creating` hace 3 min.
    await env.DB.prepare(`update charge_links set status = 'creating',
        created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 minutes')
      where charge_id = ?1`).bind(id).run();

    wompi.fail = false;
    const charge = await (await lazefore.post(body, key)).json<ChargeBody>();
    expect(charge.link).not.toBeNull();
    expect((await linksOf(id!)).map((l) => l.status))
      .toEqual(["failed", "active"]);
  });

  // Wompi creó el enlace pero la base falla al anotarlo (`finishLink`): la
  // reserva queda `creating` sin cobro roto ni enlace a medias; cuando se
  // da por abandonada, el reintento crea otro. El enlace que Wompi sí creó
  // queda sin id en la base (riesgo conocido: no se desactiva en Wompi).
  it("si la base falla tras crear el enlace en Wompi, el reintento crea otro", async () => {
    const lazefore = await asLazefore();
    const key = crypto.randomUUID();
    const body = order();
    wompi.fail = true;
    expect((await lazefore.post(body, key)).status).toBe(502);
    const id = (await env.DB.prepare(`select id from charges
      where external_order_id = ?1`).bind(body.external_order_id)
      .first<string>("id"))!;
    // Solo en esta prueba: un trigger que aborta anotar el enlace creado.
    const trigger = `fail_${id.replaceAll("-", "")}`;
    await env.DB.exec(
      `create trigger ${trigger} before update on charge_links ` +
        `when new.charge_id = '${id}' and new.wompi_link_id is not null ` +
        "begin select raise(abort, 'falla a mitad'); end",
    );
    wompi.fail = false;
    try {
      expect((await lazefore.post(body, key)).status).toBe(500);
    } finally {
      await env.DB.exec(`drop trigger if exists ${trigger}`);
    }
    expect(wompi.created()).toHaveLength(2);
    expect((await linksOf(id)).map((l) => [l.status, l.wompi_link_id]))
      .toEqual([["failed", null], ["creating", null]]);
    const read = await (await lazefore.get(id)).json<ChargeBody>();
    expect([read.status, read.link]).toEqual(["pending", null]);

    // La reserva lleva 3 min: se da por abandonada y se crea otro enlace.
    await env.DB.prepare(`update charge_links set created_at =
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 minutes')
      where charge_id = ?1 and status = 'creating'`).bind(id).run();
    const retry = await lazefore.post(body, key);
    expect(retry.status).toBe(200);
    expect((await retry.json<ChargeBody>()).link).not.toBeNull();
    expect((await linksOf(id)).map((l) => l.status))
      .toEqual(["failed", "failed", "active"]);
  });

  // Lazefore reintenta el pago de un pedido con la misma clave.
  it("tras un pago rechazado o anulado, la misma clave da un enlace para reintentar", async () => {
    const lazefore = await asLazefore();
    // DECLINED y ERROR: Wompi sigue aceptando el enlace de un solo uso hasta
    // un pago aprobado, así que se entrega el mismo mientras esté vigente.
    for (const status of ["DECLINED", "ERROR"]) {
      const key = crypto.randomUUID();
      const body = order();
      const first = await (await lazefore.post(body, key)).json<ChargeBody>();
      const linkId = first.link!.url.split("/").pop()!;
      await wompiEvent(transaction(linkId, 1500, { status }));

      const res = await lazefore.post(body, key);
      expect(res.status).toBe(200);
      const retry = await res.json<ChargeBody>();
      expect(retry.status).toBe("pending");
      expect(retry.link).toEqual(first.link);
    }
    expect(wompi.created()).toHaveLength(2);

    // VOIDED del pago: el enlace pagado ya no sirve; se crea uno nuevo.
    const key = crypto.randomUUID();
    const body = order();
    const first = await (await lazefore.post(body, key)).json<ChargeBody>();
    const paid = transaction(first.link!.url.split("/").pop()!, 1500);
    await wompiEvent(paid);
    // Pagado: sin enlace.
    expect((await (await lazefore.get(first.id)).json<ChargeBody>()).link)
      .toBeNull();
    await wompiEvent({ ...paid, status: "VOIDED" });

    const res = await lazefore.post(body, key);
    expect(res.status).toBe(200);
    const retry = await res.json<ChargeBody>();
    expect(retry.status).toBe("pending");
    expect(retry.link).not.toBeNull();
    expect(retry.link!.url).not.toBe(first.link!.url);
    expect(wompi.created()).toHaveLength(4);
    // El pagado ya lo desactivó Wompi: no se vuelve a pedir.
    expect(wompi.deactivated()).toEqual([]);
  });

  it("dos solicitudes a la vez dejan un cobro y un enlace", async () => {
    const lazefore = await asLazefore();
    const body = order();
    wompi.delayMs = 300;
    const [a, b] = await atOnce([
      () => lazefore.post(body, crypto.randomUUID()),
      () => lazefore.post(body, crypto.randomUUID()),
    ]);
    const [ca, cb] = [await a.json<ChargeBody>(), await b.json<ChargeBody>()];
    expect(ca.id).toBe(cb.id);
    expect(ca.link).not.toBeNull();
    expect(cb.link).toEqual(ca.link);
    expect(await countCharges(body.external_order_id)).toBe(1);
    expect(wompi.created()).toHaveLength(1);
    expect(await linksOf(ca.id)).toHaveLength(1);
  });
});

describe("clave de API", () => {
  it("sin clave, con una inválida o revocada: 401 y nada creado", async () => {
    const mail = mailbox();
    const revoked = await asLazefore();
    await env.DB.prepare(`update api_keys
      set revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ')
      where key_hash = ?1`).bind(await keyHash(revoked.apiKey)).run();
    const body = order();

    const anonymous = await call(mail, "/api/charges", {
      ip: newIp(),
      json: body,
      headers: { "idempotency-key": crypto.randomUUID() },
    });
    expect(anonymous.status).toBe(401);
    for (const lazefore of [await asLazefore("eco_no-existe"), revoked]) {
      const res = await lazefore.post(body, crypto.randomUUID());
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ message: "Clave de API inválida." });
      expect((await lazefore.get(crypto.randomUUID())).status).toBe(401);
    }
    expect(await countCharges(body.external_order_id)).toBe(0);
  });

  it("frena la petición 61 de una clave en el mismo minuto", async () => {
    const lazefore = await asLazefore();
    const other = await asLazefore();
    const statuses = [];
    for (let i = 0; i < 61; i++) {
      statuses.push((await lazefore.get(crypto.randomUUID())).status);
    }
    expect(statuses.slice(0, 60).every((s) => s === 404)).toBe(true);
    const blocked = await lazefore.post(order(), crypto.randomUUID());
    expect(statuses[60]).toBe(429);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({
      message: "Demasiadas solicitudes. Intenta de nuevo en un minuto.",
    });
    // Cada clave tiene su propio límite.
    expect((await other.get(crypto.randomUUID())).status).toBe(404);
  });
});

// Clientes con el correo, sin importar mayúsculas (lo que ve el admin).
const clientsWithEmail = async (email: string) =>
  (
    await env.DB.prepare(`select id, name, email, type from clients
      where lower(email) = lower(?1)`).bind(email).all()
  ).results;

const clientIdOf = (orderId: string) =>
  env.DB.prepare("select client_id from charges where external_order_id = ?1")
    .bind(orderId).first<string>("client_id");

describe("datos del cobro", () => {
  it("rechaza con 400 importes bajos, otra moneda, sin clave de idempotencia o sin Cliente válido", async () => {
    const lazefore = await asLazefore();
    const key = () => crypto.randomUUID();
    const cases: [Record<string, unknown>, string | undefined][] = [
      [order({ amount: 1499 }), key()],
      [order({ currency: "USD" }), key()],
      [order({ amount: 2000.5 }), key()],
      [order({ concept: " " }), key()],
      [order({ external_order_id: "x".repeat(101) }), key()],
      [order({ source: "otro" }), key()],
      [order(), undefined],
      [order(), "no-es-uuid"],
      [order({ client: undefined }), key()],
      [order({ client: { email: newClientEmail(), type: "natural" } }), key()],
      [
        order({
          client: { name: " ", email: newClientEmail(), type: "natural" },
        }),
        key(),
      ],
      [
        order({ client: { name: "Ana", email: "ana@", type: "natural" } }),
        key(),
      ],
      [
        order({
          client: { name: "Ana", email: newClientEmail(), type: "otro" },
        }),
        key(),
      ],
    ];
    for (const [body, idempotencyKey] of cases) {
      const res = await lazefore.post(body, idempotencyKey);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await countCharges(body.external_order_id as string)).toBe(0);
      const email = (body.client as { email?: string } | undefined)?.email;
      if (email) expect(await clientsWithEmail(email)).toEqual([]);
    }
  });
});

describe("Cliente del cobro", () => {
  it("un correo nuevo crea el Cliente y el cobro queda ligado a él", async () => {
    const lazefore = await asLazefore();
    const email = newClientEmail();
    const body = order({
      client: { name: "Panadería La Espiga", email, type: "commercial" },
    });

    expect((await lazefore.post(body, crypto.randomUUID())).status).toBe(201);

    const [client] = await clientsWithEmail(email);
    expect(client).toMatchObject({
      name: "Panadería La Espiga",
      email,
      type: "commercial",
    });
    expect(await clientIdOf(body.external_order_id)).toBe(client.id);
  });

  it("el mismo correo con otras mayúsculas se liga al mismo Cliente", async () => {
    const lazefore = await asLazefore();
    const email = newClientEmail();
    const first = order({ client: { name: "Ana", email, type: "natural" } });
    const second = order({
      client: { name: "Ana", email: email.toUpperCase(), type: "natural" },
    });
    for (const body of [first, second]) {
      expect((await lazefore.post(body, crypto.randomUUID())).status)
        .toBe(201);
    }

    const clients = await clientsWithEmail(email);
    expect(clients).toHaveLength(1);
    for (const body of [first, second]) {
      expect(await clientIdOf(body.external_order_id)).toBe(clients[0].id);
    }
  });

  it("un Cliente que ya existe no cambia de nombre ni de tipo", async () => {
    const lazefore = await asLazefore();
    const email = newClientEmail();
    const first = order({
      client: { name: "Panadería La Espiga", email, type: "commercial" },
    });
    const second = order({
      client: { name: "Juan Gómez", email, type: "natural" },
    });
    await lazefore.post(first, crypto.randomUUID());
    const res = await lazefore.post(second, crypto.randomUUID());

    expect((await res.json<{ client: unknown }>()).client).toEqual({
      name: "Panadería La Espiga",
      email,
      type: "commercial",
    });
    expect(await clientsWithEmail(email)).toHaveLength(1);
  });
});

describe("idempotencia", () => {
  it("la misma clave devuelve el original; con otros datos, 409", async () => {
    const lazefore = await asLazefore();
    const key = crypto.randomUUID();
    const body = order();
    const first = await (await lazefore.post(body, key))
      .json<{ id: string }>();

    const again = await lazefore.post(body, key);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);

    const otherOrder = `pedido-${crypto.randomUUID()}`;
    for (
      const changed of [
        { ...body, amount: 2000 },
        { ...body, concept: "Otro" },
        { ...body, external_order_id: otherOrder },
        { ...body, client: { ...body.client, email: newClientEmail() } },
        { ...body, client: { ...body.client, name: "Otra" } },
        { ...body, client: { ...body.client, type: "commercial" } },
      ]
    ) {
      const res = await lazefore.post(changed, key);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        message: "La clave de idempotencia ya se usó con otros datos",
      });
    }
    expect(await countCharges(otherOrder)).toBe(0);
    expect(await countCharges(body.external_order_id)).toBe(1);
    expect(await (await lazefore.get(first.id)).json()).toEqual(first);
  });

  it("otra clave para el mismo pedido: mismo cobro o 409", async () => {
    const lazefore = await asLazefore();
    const body = order();
    const first = await (await lazefore.post(body, crypto.randomUUID()))
      .json<{ id: string }>();

    const same = await lazefore.post(body, crypto.randomUUID());
    expect(same.status).toBe(200);
    expect((await same.json<{ id: string }>()).id).toBe(first.id);

    // El pedido conserva su Cliente: otro correo no crea uno nuevo.
    const otherClient = { ...body.client, email: newClientEmail() };
    const sameOrder = await lazefore.post(
      { ...body, client: otherClient },
      crypto.randomUUID(),
    );
    expect(sameOrder.status).toBe(200);
    expect(await sameOrder.json()).toMatchObject({
      id: first.id,
      client: body.client,
    });
    expect(await clientsWithEmail(otherClient.email)).toEqual([]);

    for (
      const changed of [{ ...body, amount: 2000 }, { ...body, concept: "Otro" }]
    ) {
      const res = await lazefore.post(changed, crypto.randomUUID());
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        message: "El pedido ya tiene un cobro con otros datos",
      });
    }
    expect(await countCharges(body.external_order_id)).toBe(1);
  });
});

describe("concurrencia y fallo a mitad", () => {
  it("la misma solicitud dos veces a la vez deja un cobro", async () => {
    const lazefore = await asLazefore();
    const body = order();
    const key = crypto.randomUUID();

    const [a, b] = await atOnce([
      () => lazefore.post(body, key),
      () => lazefore.post(body, key),
    ]);

    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const [ca, cb] = [await a.json(), await b.json()];
    expect(ca).toEqual(cb);
    expect(await countCharges(body.external_order_id)).toBe(1);
  });

  it("dos claves para el mismo pedido a la vez dejan un cobro", async () => {
    const lazefore = await asLazefore();
    const body = order();

    const [a, b] = await atOnce([
      () => lazefore.post(body, crypto.randomUUID()),
      () => lazefore.post(body, crypto.randomUUID()),
    ]);

    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const ids = [await a.json(), await b.json()].map((c) =>
      (c as { id: string }).id
    );
    expect(ids[0]).toBe(ids[1]);
    expect(await countCharges(body.external_order_id)).toBe(1);
    expect(await clientsWithEmail(body.client.email)).toHaveLength(1);
  });

  it("dos cobros a la vez con un correo nuevo crean un solo Cliente", async () => {
    const lazefore = await asLazefore();
    const client = { name: "Ana", email: newClientEmail(), type: "natural" };

    const responses = await atOnce([
      () => lazefore.post(order({ client }), crypto.randomUUID()),
      () => lazefore.post(order({ client }), crypto.randomUUID()),
    ]);

    expect(responses.map((r) => r.status)).toEqual([201, 201]);
    expect(await clientsWithEmail(client.email)).toHaveLength(1);
  });

  it("un fallo a mitad no deja cobro ni Cliente; el reintento lo crea una vez", async () => {
    const lazefore = await asLazefore();
    const body = order();
    const key = crypto.randomUUID();

    await failingRequestOf(key, async () => {
      const res = await lazefore.post(body, key);
      expect(res.status).toBe(500);
    });
    expect(await countCharges(body.external_order_id)).toBe(0);
    expect(await clientsWithEmail(body.client.email)).toEqual([]);

    expect((await lazefore.post(body, key)).status).toBe(201);
    expect((await lazefore.post(body, key)).status).toBe(200);
    expect(await countCharges(body.external_order_id)).toBe(1);
    expect(await clientsWithEmail(body.client.email)).toHaveLength(1);
  });
});

// Falla inducida solo desde la prueba (patrón de spikes/d1-local): mientras
// corre `during`, un trigger aborta el insert de la clave `key`, el último
// paso del registro. Se retira siempre, aunque falle una aserción. `key`
// va dentro del SQL: es un uuid creado por la propia prueba.
async function failingRequestOf(key: string, during: () => Promise<void>) {
  const name = `fail_request_${key.replaceAll("-", "")}`;
  await env.DB.prepare(`create trigger ${name}
    before insert on charge_requests when new.idempotency_key = '${key}'
    begin select raise(abort, 'fallo inducido'); end`).run();
  try {
    await during();
  } finally {
    await env.DB.prepare(`drop trigger if exists ${name}`).run();
  }
}

// Admin con sesión del portal; sin `isAdmin`, se le quita el rol.
async function asAdmin(isAdmin = true) {
  const mail = mailbox();
  const ip = newIp();
  const admin = await signedInAdmin(mail, ip);
  if (!isAdmin) {
    await env.DB.prepare("delete from admins where user_id = ?1")
      .bind(admin.userId).run();
  }
  const api = (
    path: string,
    init: { json?: unknown; headers?: Record<string, string> } = {},
  ) => call(mail, `/api${path}`, { ip, cookie: admin.cookie, ...init });
  return { ...admin, api };
}

describe("quién crea y consulta", () => {
  it("un admin crea un cobro con su sesión y lo consulta", async () => {
    const admin = await asAdmin();
    const body = order();
    const res = await admin.api("/charges", {
      json: body,
      headers: { "idempotency-key": crypto.randomUUID() },
    });
    expect(res.status).toBe(201);
    const charge = await res.json<{ id: string }>();

    const read = await admin.api(`/charges/${charge.id}`);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(charge);
    // Una clave de API solo ve los cobros que creó ella.
    expect((await (await asLazefore()).get(charge.id)).status).toBe(404);
  });

  it("una clave de API no ve los cobros de otra: 404", async () => {
    const owner = await asLazefore();
    const { id } = await (
      await owner.post(order(), crypto.randomUUID())
    ).json<{ id: string }>();
    expect((await owner.get(id)).status).toBe(200);
    const other = await (await asLazefore()).get(id);
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ message: "Cobro no encontrado" });
  });

  it("sin el rol admin: 403 al crear y al consultar", async () => {
    const user = await asAdmin(false);
    const { id } = await (
      await (await asLazefore()).post(order(), crypto.randomUUID())
    ).json<{ id: string }>();
    const body = order();

    const created = await user.api("/charges", {
      json: body,
      headers: { "idempotency-key": crypto.randomUUID() },
    });
    expect(created.status).toBe(403);
    expect((await user.api(`/charges/${id}`)).status).toBe(403);
    expect(await countCharges(body.external_order_id)).toBe(0);
  });

  it("Lazefore no entra a la API de administración: 403", async () => {
    const lazefore = await asLazefore();
    const mail = mailbox();
    const headers = { "x-api-key": lazefore.apiKey };
    for (const path of ["/api/charges", "/api/clients", "/api/me"]) {
      const res = await call(mail, path, { ip: newIp(), headers });
      expect(res.status, path).toBe(403);
    }
  });

  it("un cobro que no existe: 404", async () => {
    const res = await (await asLazefore()).get(crypto.randomUUID());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: "Cobro no encontrado" });
  });
});

type Seed = {
  order: string;
  concept?: string;
  amount?: number;
  status?: "pending" | "paid" | "review";
  review_reason?: string;
  created_at?: string;
};

// Cobro creado por Lazefore; estado y fecha se fijan por SQL (aquí no
// importa cómo se pagó y la fecha la pone la base).
async function seedCharge(s: Seed) {
  const lazefore = await asLazefore();
  const res = await lazefore.post(
    order({
      external_order_id: s.order,
      concept: s.concept ?? "Sello",
      amount: s.amount ?? 1500,
    }),
    crypto.randomUUID(),
  );
  const { id } = await res.json<{ id: string }>();
  await env.DB.prepare(`update charges set status = ?2, review_reason = ?3,
      created_at = coalesce(?4, created_at) where id = ?1`)
    .bind(id, s.status ?? "pending", s.review_reason ?? null,
      s.created_at ?? null).run();
  return id;
}

type ListPage = {
  any: boolean;
  total: number;
  totals: unknown[];
  rows: Record<string, unknown>[];
};

describe("listado del portal admin", () => {
  const listAs = (admin: Awaited<ReturnType<typeof asAdmin>>) =>
    async (query: Record<string, string> = {}) =>
      admin.api(`/charges?${new URLSearchParams(query)}`);

  it("es solo para admins", async () => {
    expect((await listAs(await asAdmin(false))()).status).toBe(403);
    const anonymous = await call(mailbox(), "/api/charges", { ip: newIp() });
    expect(anonymous.status).toBe(401);
  });

  it("lista los cobros con sus datos y su Cliente", async () => {
    const list = listAs(await asAdmin());
    const prefix = `adm-${crypto.randomUUID().slice(0, 8)}`;
    const id = await seedCharge({
      order: `${prefix}-1`,
      concept: "Sello de lacre",
      amount: 25000,
      status: "review",
      review_reason: "double_payment",
    });

    const res = await list({ q: prefix });
    expect(res.status).toBe(200);
    const body = await res.json<ListPage>();
    expect(body.total).toBe(1);
    expect(body.rows).toEqual([{
      id,
      source: "lazefore",
      external_order_id: `${prefix}-1`,
      concept: "Sello de lacre",
      amount: 25000,
      currency: "COP",
      status: "review",
      review_reason: "double_payment",
      created_at: expect.any(String),
      client: {
        id: await clientIdOf(`${prefix}-1`),
        name: "Ana Pérez",
        email: expect.stringMatching(/^cliente-/),
        type: "natural",
      },
    }]);
  });

  it("filtra por estado y pagina, más reciente primero", async () => {
    const list = listAs(await asAdmin());
    const prefix = `adm-${crypto.randomUUID().slice(0, 8)}`;
    const at = (day: number) => `2026-12-0${day}T12:00:00.000Z`;
    await seedCharge({ order: `${prefix}-a`, created_at: at(1) });
    await seedCharge({
      order: `${prefix}-b`,
      created_at: at(2),
      status: "paid",
    });
    await seedCharge({ order: `${prefix}-c`, created_at: at(3) });
    const orders = async (query: Record<string, string>) => {
      const body = await (await list({ q: prefix, ...query }))
        .json<ListPage>();
      return {
        total: body.total,
        orders: body.rows.map((r) => r.external_order_id),
      };
    };

    expect(await orders({})).toEqual({
      total: 3,
      orders: [`${prefix}-c`, `${prefix}-b`, `${prefix}-a`],
    });
    expect(await orders({ status: "pending" })).toEqual({
      total: 2,
      orders: [`${prefix}-c`, `${prefix}-a`],
    });
    expect(await orders({ size: "2", page: "2" })).toEqual({
      total: 3,
      orders: [`${prefix}-a`],
    });
    for (
      const bad of [
        { status: "overdue" },
        { source: "otro" },
        { from: "2026-12-03", to: "2026-12-01" },
        { size: "101" },
      ] as Record<string, string>[]
    ) {
      expect((await list(bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("filtra por fecha de creación en Bogotá y por origen", async () => {
    const list = listAs(await asAdmin());
    const prefix = `adm-${crypto.randomUUID().slice(0, 8)}`;
    await seedCharge({
      order: `${prefix}-1`,
      created_at: "2026-12-01T12:00:00.000Z",
    });
    // 22:00 del 2 de diciembre en Bogotá, aunque en UTC ya sea el 3.
    await seedCharge({
      order: `${prefix}-2`,
      created_at: "2026-12-03T03:00:00.000Z",
    });
    await seedCharge({
      order: `${prefix}-3`,
      created_at: "2026-12-03T12:00:00.000Z",
    });
    const orders = async (query: Record<string, string>) =>
      (await (await list({ q: prefix, ...query })).json<ListPage>()).rows
        .map((r) => r.external_order_id);

    expect(await orders({ from: "2026-12-02", to: "2026-12-02" }))
      .toEqual([`${prefix}-2`]);
    expect(await orders({ from: "2026-12-02" }))
      .toEqual([`${prefix}-3`, `${prefix}-2`]);
    expect(await orders({ from: "2026-12-03" })).toEqual([`${prefix}-3`]);
    expect(await orders({ to: "2026-12-01" })).toEqual([`${prefix}-1`]);
    expect(await orders({ source: "lazefore" })).toHaveLength(3);
  });

  it("busca por pedido o concepto sin importar mayúsculas ni acentos", async () => {
    const list = listAs(await asAdmin());
    const word = `Lacré-${crypto.randomUUID().slice(0, 8)}`;
    const id = await seedCharge({
      order: `adm-${crypto.randomUUID()}`,
      concept: `Sello ${word} dorado`,
    });
    const orderId = `ÁRBOL-${crypto.randomUUID()}`;
    const byOrder = await seedCharge({ order: orderId });
    await seedCharge({ order: `adm-${crypto.randomUUID()}`, concept: "Otro" });

    const ids = async (q: string) =>
      (await (await list({ q })).json<ListPage>()).rows.map((r) => r.id);
    expect(await ids(word.toUpperCase().replace("É", "E"))).toEqual([id]);
    expect(await ids(orderId.toLowerCase().replace("á", "a"))).toEqual([
      byOrder,
    ]);
  });

  it("suma los cobros del filtro por estado", async () => {
    const list = listAs(await asAdmin());
    const prefix = `adm-${crypto.randomUUID().slice(0, 8)}`;
    await seedCharge({ order: `${prefix}-1`, amount: 3000, status: "paid" });
    await seedCharge({ order: `${prefix}-2`, amount: 1500 });
    await seedCharge({ order: `${prefix}-3`, amount: 1500 });
    await seedCharge({
      order: `${prefix}-4`,
      amount: 6000,
      status: "review",
      review_reason: "amount_mismatch",
    });

    // Los totales cubren todo el filtro, no solo la página.
    const body = await (await list({ q: prefix, size: "1" })).json<ListPage>();
    expect(body.any).toBe(true);
    expect(body.rows).toHaveLength(1);
    expect(body.totals).toEqual([
      { status: "paid", amount: 3000, count: 1, percent: 25 },
      { status: "pending", amount: 3000, count: 2, percent: 25 },
      { status: "review", amount: 6000, count: 1, percent: 50 },
    ]);

    // Sin resultados: totales en cero, pero `any` dice que hay cobros.
    const none = await (await list({ q: `${prefix}-nada` })).json<ListPage>();
    expect(none).toEqual({
      any: true,
      total: 0,
      rows: [],
      totals: [
        { status: "paid", amount: 0, count: 0, percent: 0 },
        { status: "pending", amount: 0, count: 0, percent: 0 },
        { status: "review", amount: 0, count: 0, percent: 0 },
      ],
    });
  });
});

describe("detalle en el portal admin", () => {
  it("enlaces e intentos del cobro, del más antiguo al más reciente", async () => {
    const admin = await asAdmin();
    const lazefore = await asLazefore();
    const key = crypto.randomUUID();
    const body = order({ amount: 25000 });
    const first = await (await lazefore.post(body, key)).json<ChargeBody>();
    const firstLink = first.link!.url.split("/").pop()!;
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();

    // Un rechazo en el primer enlace, que luego vence y se renueva; en el
    // nuevo, un pago por otro importe deja el cobro en revisión.
    const declined = transaction(firstLink, 25000, {
      status: "DECLINED",
      payment_method_type: "NEQUI",
      created_at: at(-60_000),
    });
    await wompiEvent(declined);
    await expireLinks(first.id);
    const renewed = await (await lazefore.post(body, key)).json<ChargeBody>();
    const approved = transaction(renewed.link!.url.split("/").pop()!, 20000, {
      created_at: at(-10_000),
    });
    await wompiEvent(approved);

    const res = await admin.api(`/charges/${first.id}/activity`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      links: [
        {
          id: first.link!.id,
          url: first.link!.url,
          state: "expired",
          expires_at: expect.any(String),
          created_at: expect.any(String),
        },
        {
          id: renewed.link!.id,
          url: renewed.link!.url,
          state: "current",
          expires_at: renewed.link!.expires_at,
          created_at: expect.any(String),
        },
      ],
      attempts: [
        {
          id: expect.any(String),
          wompi_transaction_id: declined.id,
          link_id: first.link!.id,
          status: "DECLINED",
          amount: 25000,
          currency: "COP",
          payment_method_type: "NEQUI",
          created_at: declined.created_at,
        },
        {
          id: expect.any(String),
          wompi_transaction_id: approved.id,
          link_id: renewed.link!.id,
          status: "APPROVED",
          amount: 20000,
          currency: "COP",
          payment_method_type: "CARD",
          created_at: approved.created_at,
        },
      ],
    });
  });

  it("un enlace con el que se pagó queda retirado; sin enlaces fallidos; 404 si no existe", async () => {
    const admin = await asAdmin();
    const lazefore = await asLazefore();
    const key = crypto.randomUUID();
    const body = order();
    wompi.fail = true;
    await lazefore.post(body, key);
    wompi.fail = false;
    const charge = await (await lazefore.post(body, key)).json<ChargeBody>();
    await wompiEvent(transaction(charge.link!.url.split("/").pop()!, 1500));

    const res = await admin.api(`/charges/${charge.id}/activity`);
    const { links } = await res.json<{ links: { state: string }[] }>();
    expect(links.map((l) => l.state)).toEqual(["inactive"]);

    const missing = await admin.api(`/charges/${crypto.randomUUID()}/activity`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ message: "Cobro no encontrado" });
  });

  it("es solo para admins", async () => {
    const id = await seedCharge({ order: `adm-${crypto.randomUUID()}` });
    const user = await asAdmin(false);
    expect((await user.api(`/charges/${id}/activity`)).status).toBe(403);
    const res = await call(mailbox(), `/api/charges/${id}/activity`, {
      ip: newIp(),
      headers: { "x-api-key": (await asLazefore()).apiKey },
    });
    expect(res.status).toBe(403);
  });
});

// Origen permitido para Lazefore, dado de alta por SQL como en la realidad.
async function allowOrigin(
  origin = `https://${crypto.randomUUID().slice(0, 8)}.lazefore.test`,
) {
  await env.DB.prepare(`insert into charge_redirect_origins (source, origin)
    values ('lazefore', ?1)`).bind(origin).run();
  return origin;
}

const redirectOf = (orderId: string) =>
  env.DB.prepare(`select redirect_url from charges
    where external_order_id = ?1`).bind(orderId).first<string>("redirect_url");

describe("URL de retorno", () => {
  it("se guarda normalizada si el origen está permitido; otra clave del pedido no la cambia", async () => {
    const lazefore = await asLazefore();
    const origin = await allowOrigin();
    const host = new URL(origin).host;
    const local = await allowOrigin(
      `http://127.0.0.1:${20000 + Math.floor(Math.random() * 40000)}`,
    );
    const cases = [
      [`${origin}/reserva/1?a=1`, `${origin}/reserva/1?a=1`],
      [`https://${host.toUpperCase()}:443/reserva/a b`, `${origin}/reserva/a%20b`],
      [`https://${host}\\ajuste\\1`, `${origin}/ajuste/1`],
      [`${local}/ajuste/1`, `${local}/ajuste/1`],
    ];
    for (const [redirect_url, normalized] of cases) {
      const body = order({ redirect_url });
      const res = await lazefore.post(body, crypto.randomUUID());
      expect(res.status, redirect_url).toBe(201);
      expect(await redirectOf(body.external_order_id)).toBe(normalized);

      const other = await lazefore.post(
        { ...body, redirect_url: `${origin}/otra` },
        crypto.randomUUID(),
      );
      expect(other.status).toBe(200);
      expect(await redirectOf(body.external_order_id)).toBe(normalized);
    }
  });

  it("va a Wompi con el enlace y el enlace renovado la conserva", async () => {
    const lazefore = await asLazefore();
    const origin = await allowOrigin();
    const key = crypto.randomUUID();
    const redirect_url = `${origin}/reserva/1?a=1`;
    const body = order({ redirect_url });
    const { id } = await (await lazefore.post(body, key)).json<ChargeBody>();
    await expireLinks(id);
    expect((await lazefore.post(body, key)).status).toBe(200);

    const sent = wompi.created().map((r) => r.body.redirect_url);
    expect(sent).toEqual([redirect_url, redirect_url]);

    // Sin URL de retorno, el enlace no lleva ninguna.
    await lazefore.post(order(), crypto.randomUUID());
    expect("redirect_url" in wompi.created()[2].body).toBe(false);
  });

  it("rechaza con 400 una URL fuera de los orígenes permitidos", async () => {
    const lazefore = await asLazefore();
    const origin = await allowOrigin();
    const host = new URL(origin).host;
    const urls = [
      "https://evil.test/reserva/1",
      `https://${host}.evil.test/reserva/1`,
      `https://${host}@evil.test/reserva/1`,
      `https://user:clave@${host}/reserva/1`,
      `http://${host}/reserva/1`,
      `https://${host}:8443/reserva/1`,
      "http://127.0.0.1:9/reserva/1",
      "http://localhost:9/reserva/1",
      "javascript:alert(1)",
      `//${host}/reserva/1`,
      "/reserva/1",
      "no es una url",
      "",
      `${origin}/${"a".repeat(2000)}`,
    ];
    for (const redirect_url of urls) {
      const body = order({ redirect_url });
      const res = await lazefore.post(body, crypto.randomUUID());
      expect(res.status, redirect_url).toBe(400);
      expect(await countCharges(body.external_order_id)).toBe(0);
    }
  });

  it("la misma clave con otra URL, o sin ella, da 409", async () => {
    const lazefore = await asLazefore();
    const origin = await allowOrigin();
    const key = crypto.randomUUID();
    const without = order();
    const body = { ...without, redirect_url: `${origin}/reserva/1` };
    expect((await lazefore.post(body, key)).status).toBe(201);

    for (const changed of [{ ...body, redirect_url: `${origin}/x` }, without]) {
      const res = await lazefore.post(changed, key);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        message: "La clave de idempotencia ya se usó con otros datos",
      });
    }
    expect((await lazefore.post(body, key)).status).toBe(200);
  });
});
