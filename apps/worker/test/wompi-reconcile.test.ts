// #79: conciliación con Wompi sobre D1. Porta wompi-reconcile.test.ts
// (Deno): el botón «Conciliar ahora» del admin (`POST /api/wompi/reconcile`)
// y la tarea diaria (Cron Trigger `0 6 * * *`) traen de Wompi simulado
// (`GET /transactions`) las transacciones de los últimos días y registran
// las que no llegaron por el webhook, por la misma entrada que él. Cada
// prueba crea sus datos.
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApiKeySql } from "../scripts/api-key-sql.ts";
import worker from "../src/index.ts";
import { atOnce } from "./concurrency.ts";
import { call, mailbox, newIp, signedInAdmin } from "./helpers.ts";
import {
  newCharge,
  signedEvent,
  transaction,
  useFakeWompi,
} from "./wompi.ts";

const wompi = useFakeWompi();

async function asAdmin(isAdmin = true) {
  const mail = mailbox();
  const ip = newIp();
  const admin = await signedInAdmin(mail, ip);
  if (!isAdmin) {
    await env.DB.prepare("delete from admins where user_id = ?1")
      .bind(admin.userId).run();
  }
  const reconcile = (json: unknown = {}) =>
    call(mail, "/api/wompi/reconcile", { ip, cookie: admin.cookie, json });
  return { reconcile };
}

// La tarea diaria, como la dispara Cloudflare.
async function runCron(scheduledTime = Date.now()) {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController({ cron: "0 6 * * *", scheduledTime }),
    env as never,
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

// El webhook ya registró la transacción.
const receivedByWebhook = async (tx: unknown) => {
  const res = await call(mailbox(), "/api/wompi/events", {
    ip: newIp(),
    json: await signedEvent(tx as never),
  });
  expect(res.status).toBe(200);
};

const chargeOf = (id: string) =>
  env.DB.prepare(`select status, review_reason from charges where id = ?1`)
    .bind(id).first<Record<string, string | null>>();

const attemptsOf = async (chargeId: string) =>
  (
    await env.DB.prepare(`select wompi_transaction_id, status, wompi_created_at
      from charge_attempts where charge_id = ?1
      order by wompi_created_at, rowid`).bind(chargeId)
      .all<Record<string, string | null>>()
  ).results;

const eventsOf = async (transactionId: string) =>
  (
    await env.DB.prepare(`select status, origin, charge_id, payload
      from wompi_events where transaction_id = ?1 order by received_at, rowid`)
      .bind(transactionId).all<Record<string, string | null>>()
  ).results;

const bogota = (ms: number) =>
  new Date(ms - 5 * 3_600_000).toISOString().slice(0, 10);
const day = 86_400_000;

describe("conciliar ahora", () => {
  it("consulta los últimos días en Wompi y recupera lo que no llegó", async () => {
    const charge = await newCharge();
    // Un minuto antes en Wompi: el rechazo precede a la aprobación.
    const declined = charge.tx({
      status: "DECLINED",
      created_at: new Date(Date.now() - 60_000).toISOString(),
    });
    const approved = charge.tx();
    wompi.transactions = [declined, approved];

    const res = await (await asAdmin()).reconcile();
    expect(res.status).toBe(200);
    const range = {
      from_date: bogota(Date.now() - 3 * day),
      until_date: bogota(Date.now() + day),
    };
    expect(await res.json()).toEqual({
      ...range,
      checked: 2,
      recovered: 2,
      duplicates: 0,
      pending: 0,
      ignored: 0,
    });
    expect(wompi.listed()).toHaveLength(1);
    const [{ path, url, authorization }] = wompi.listed();
    expect(path).toBe("/transactions");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      ...range,
      page: "1",
      page_size: "200",
    });
    expect(authorization).toBe("Bearer prv_test_simulado");

    // El mismo estado que habría dejado el webhook.
    expect(await chargeOf(charge.id))
      .toEqual({ status: "paid", review_reason: null });
    expect(await attemptsOf(charge.id)).toEqual([
      {
        wompi_transaction_id: declined.id,
        status: "DECLINED",
        wompi_created_at: declined.created_at,
      },
      {
        wompi_transaction_id: approved.id,
        status: "APPROVED",
        wompi_created_at: approved.created_at,
      },
    ]);
    const [event] = await eventsOf(approved.id);
    expect(event).toMatchObject({
      origin: "reconciliation",
      charge_id: charge.id,
    });
    expect(JSON.parse(event.payload!).data.transaction.id).toBe(approved.id);
  });

  it("recupera un doble pago que no llegó: el cobro queda en revisión", async () => {
    const charge = await newCharge();
    const first = charge.tx();
    await receivedByWebhook(first);
    wompi.transactions = [first, charge.tx()];

    const body = await (await (await asAdmin()).reconcile()).json();
    expect(body).toMatchObject({ recovered: 1, duplicates: 1 });
    expect(await chargeOf(charge.id))
      .toEqual({ status: "review", review_reason: "double_payment" });
  });

  it("solo el admin concilia", async () => {
    const charge = await newCharge();
    wompi.transactions = [charge.tx()];
    expect((await (await asAdmin(false)).reconcile()).status).toBe(403);
    const anonymous = await call(mailbox(), "/api/wompi/reconcile", {
      ip: newIp(),
      json: {},
    });
    expect(anonymous.status).toBe(401);
    const { key, sql } = await createApiKeySql({ name: "Lazefore" });
    await env.DB.exec(sql);
    const lazefore = await call(mailbox(), "/api/wompi/reconcile", {
      ip: newIp(),
      json: {},
      headers: { "x-api-key": key },
    });
    expect(lazefore.status).toBe(403);
    expect(wompi.listed()).toEqual([]);
    expect((await chargeOf(charge.id))!.status).toBe("pending");
  });

  it("una transacción aún no final no se aplica hasta que lo sea", async () => {
    const charge = await newCharge();
    const tx = charge.tx({ status: "PENDING" });
    wompi.transactions = [tx];
    const admin = await asAdmin();
    expect(await (await admin.reconcile()).json())
      .toMatchObject({ checked: 1, pending: 1, recovered: 0 });
    expect(await eventsOf(tx.id)).toEqual([]);
    expect(await attemptsOf(charge.id)).toEqual([]);

    wompi.transactions = [{ ...tx, status: "APPROVED" }];
    expect(await (await admin.reconcile()).json())
      .toMatchObject({ recovered: 1 });
    expect((await chargeOf(charge.id))!.status).toBe("paid");
  });

  it("lo que ya registró el webhook no se duplica", async () => {
    const charge = await newCharge();
    const tx = charge.tx();
    await receivedByWebhook(tx);
    wompi.transactions = [tx];
    const admin = await asAdmin();
    for (let i = 0; i < 2; i++) {
      expect(await (await admin.reconcile()).json())
        .toMatchObject({ duplicates: 1, recovered: 0 });
    }
    expect((await eventsOf(tx.id)).map((e) => e.origin)).toEqual(["webhook"]);
    expect(await attemptsOf(charge.id)).toHaveLength(1);
    expect(await chargeOf(charge.id))
      .toEqual({ status: "paid", review_reason: null });
  });

  // Mejora frente a Supabase: el evento guardado sin destino no cuenta como
  // duplicado; si el destino ya existe, la conciliación lo aplica.
  it("un evento guardado sin destino se aplica cuando el destino existe", async () => {
    const charge = await newCharge();
    const tx = charge.tx();
    const { url } = (await env.DB.prepare(
      "select url from charge_links where wompi_link_id = ?1",
    ).bind(charge.linkId).first<{ url: string }>())!;
    // El webhook llega mientras el enlace sigue en `creating`, sin su id de
    // Wompi (p. ej. una reserva abandonada que Wompi sí creó).
    await env.DB.prepare(`update charge_links set status = 'creating',
        wompi_link_id = null, url = null where charge_id = ?1`)
      .bind(charge.id).run();
    await receivedByWebhook(tx);
    expect((await eventsOf(tx.id)).map((e) => e.charge_id)).toEqual([null]);
    expect((await chargeOf(charge.id))!.status).toBe("pending");
    await env.DB.prepare(`update charge_links set status = 'active',
        wompi_link_id = ?2, url = ?3 where charge_id = ?1`)
      .bind(charge.id, charge.linkId, url).run();

    wompi.transactions = [tx];
    const admin = await asAdmin();
    expect(await (await admin.reconcile()).json())
      .toMatchObject({ recovered: 1, duplicates: 0 });
    expect(await (await admin.reconcile()).json())
      .toMatchObject({ recovered: 0, duplicates: 1 });
    expect((await eventsOf(tx.id)).map((e) => e.charge_id))
      .toEqual([charge.id]);
    expect(await attemptsOf(charge.id)).toHaveLength(1);
    expect(await chargeOf(charge.id))
      .toEqual({ status: "paid", review_reason: null });
  });

  it("sin destino conocido o con un formato raro no se guarda", async () => {
    const charge = await newCharge();
    const txs = [
      transaction("test_desconocido", 1500),
      transaction(null, 1500),
      { id: "sin-importe", status: "APPROVED" },
    ];
    wompi.transactions = txs as never;
    expect(await (await (await asAdmin()).reconcile()).json())
      .toMatchObject({ checked: 3, ignored: 3, recovered: 0 });
    for (const tx of txs) expect(await eventsOf(tx.id)).toEqual([]);
    expect((await chargeOf(charge.id))!.status).toBe("pending");
  });

  it("recorre todas las páginas de Wompi", async () => {
    const charge = await newCharge();
    const declined = Array.from(
      { length: 230 },
      () => charge.tx({ status: "DECLINED" }),
    );
    wompi.transactions = [...declined, charge.tx()];
    expect(await (await (await asAdmin()).reconcile()).json())
      .toMatchObject({ checked: 231, recovered: 231 });
    expect(wompi.listed().map((r) => r.url.searchParams.get("page")))
      .toEqual(["1", "2"]);
    expect(await attemptsOf(charge.id)).toHaveLength(231);
    expect((await chargeOf(charge.id))!.status).toBe("paid");
  });

  it("respeta un rango explícito y rechaza uno inválido con 400", async () => {
    const admin = await asAdmin();
    const res = await admin.reconcile({
      from_date: "2026-12-01",
      until_date: "2026-12-05",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      from_date: "2026-12-01",
      until_date: "2026-12-05",
      checked: 0,
    });
    for (const bad of [
      { from_date: "2026-12-05", until_date: "2026-12-01" },
      { from_date: "2026-10-01", until_date: "2026-12-01" },
      { from_date: "2026-12-01" },
      { from_date: "ayer", until_date: "hoy" },
    ]) {
      expect((await admin.reconcile(bad)).status, JSON.stringify(bad))
        .toBe(400);
    }
    expect(wompi.listed()).toHaveLength(1);
  });

  it("si Wompi falla responde 502 sin cambiar nada", async () => {
    const charge = await newCharge();
    wompi.transactions = [charge.tx()];
    wompi.fail = true;
    const res = await (await asAdmin()).reconcile();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      message: "No se pudo consultar Wompi. Intenta de nuevo.",
    });
    expect((await chargeOf(charge.id))!.status).toBe("pending");
  });
});

describe("tarea diaria", () => {
  it("concilia desde hace 3 días hasta mañana (Bogotá)", async () => {
    const charge = await newCharge();
    wompi.transactions = [charge.tx()];
    // 06:00 UTC = 01:00 del 10 de diciembre en Bogotá.
    await runCron(Date.parse("2026-12-10T06:00:00Z"));
    const [{ url }] = wompi.listed();
    expect(url.searchParams.get("from_date")).toBe("2026-12-07");
    expect(url.searchParams.get("until_date")).toBe("2026-12-11");
    expect(await chargeOf(charge.id))
      .toEqual({ status: "paid", review_reason: null });
  });

  it("solapada con la manual y con el webhook no duplica nada", async () => {
    const charges = await Promise.all([newCharge(), newCharge(), newCharge()]);
    const txs = charges.map((c) => c.tx());
    wompi.transactions = txs;
    const admin = await asAdmin();

    const [manual] = await atOnce([
      () => admin.reconcile(),
      () => runCron().then(() => undefined as never),
    ]);
    expect(manual.status).toBe(200);
    await atOnce([
      () => admin.reconcile(),
      () => receivedByWebhook(txs[0]).then(() => undefined as never),
    ]);

    for (const [i, charge] of charges.entries()) {
      expect(await eventsOf(txs[i].id)).toHaveLength(1);
      expect(await attemptsOf(charge.id)).toHaveLength(1);
      expect(await chargeOf(charge.id))
        .toEqual({ status: "paid", review_reason: null });
    }
  });
});
