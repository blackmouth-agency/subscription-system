// #79: webhook de Wompi (`POST /api/wompi/events`) sobre D1. Porta
// wompi-events.test.ts (Deno) y los patrones de spikes/d1-local: firma,
// reintentos, eventos a la vez y fallo a mitad. Los cobros se crean por la
// API con Wompi simulado (test/wompi.ts); los eventos se firman con el
// secreto de prueba. Cada prueba crea sus datos.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApiKeySql } from "../scripts/api-key-sql.ts";
import { atOnce } from "./concurrency.ts";
import { call, mailbox, newIp } from "./helpers.ts";
import {
  signedEvent,
  type Transaction,
  transaction,
  useFakeWompi,
} from "./wompi.ts";

useFakeWompi();

// Cobro pending de $amount creado por Lazefore, con su enlace vigente.
export async function newCharge(amount = 1500) {
  const { key, sql } = await createApiKeySql({ name: "Lazefore pruebas" });
  await env.DB.exec(sql);
  const res = await call(mailbox(), "/api/charges", {
    ip: newIp(),
    headers: { "x-api-key": key, "idempotency-key": crypto.randomUUID() },
    json: {
      source: "lazefore",
      external_order_id: `pedido-${crypto.randomUUID()}`,
      concept: "Sello",
      amount,
      client: {
        name: "Ana",
        email: `c-${crypto.randomUUID()}@test.local`,
        type: "natural",
      },
    },
  });
  const charge = await res.json<{ id: string; link: { url: string } }>();
  const linkId = charge.link.url.split("/").pop()!;
  return {
    id: charge.id,
    linkId,
    amount,
    tx: (overrides: Partial<Transaction> = {}) =>
      transaction(linkId, amount, overrides),
  };
}

const send = (event: unknown) =>
  call(mailbox(), "/api/wompi/events", { ip: newIp(), json: event });

const sendStatus = async (event: unknown) => (await send(event)).status;

const chargeOf = (id: string) =>
  env.DB.prepare(`select status, review_reason, paid_attempt_id
    from charges where id = ?1`).bind(id)
    .first<Record<string, string | null>>();

const attemptsOf = async (chargeId: string) =>
  (
    await env.DB.prepare(`select id, wompi_transaction_id, status, gateway_fee,
        charge_link_id
      from charge_attempts where charge_id = ?1 order by created_at, rowid`)
      .bind(chargeId).all<Record<string, string | null>>()
  ).results;

const eventsOf = async (transactionId: string) =>
  (
    await env.DB.prepare(`select status, charge_id, origin, payload
      from wompi_events where transaction_id = ?1 order by received_at, rowid`)
      .bind(transactionId).all<Record<string, string | null>>()
  ).results;

describe("webhook de Wompi", () => {
  it("una aprobación paga el cobro una vez y retira su enlace", async () => {
    const charge = await newCharge();
    const tx = charge.tx();
    const event = await signedEvent(tx);

    const res = await send(event);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: false });

    // Wompi reintenta si no recibió la respuesta: no cambia nada.
    const again = await send(event);
    expect(await again.json()).toEqual({ received: true, duplicate: true });

    const attempts = await attemptsOf(charge.id);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      wompi_transaction_id: tx.id,
      status: "APPROVED",
      gateway_fee: null,
    });
    expect(await chargeOf(charge.id)).toEqual({
      status: "paid",
      review_reason: null,
      paid_attempt_id: attempts[0].id,
    });
    const [saved] = await eventsOf(tx.id);
    expect(saved).toMatchObject({ charge_id: charge.id, origin: "webhook" });
    expect(JSON.parse(saved.payload!)).toEqual(event);

    // El enlace pagado ya no se presenta como vigente.
    const link = await env.DB.prepare(`select status, wompi_deactivated_at
      from charge_links where charge_id = ?1`).bind(charge.id)
      .first<Record<string, string | null>>();
    expect(link!.status).toBe("inactive");
    expect(link!.wompi_deactivated_at).not.toBeNull();
  });

  it("una firma inválida se rechaza sin registrar nada", async () => {
    const charge = await newCharge();
    const tx = charge.tx();

    expect(await sendStatus(await signedEvent(tx, "otro_secreto"))).toBe(401);
    // Firmado y luego alterado: el importe no coincide con la firma.
    const tampered = await signedEvent(tx);
    tampered.data.transaction = { ...tx, amount_in_cents: 100 };
    const res = await send(tampered);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: "Firma inválida." });

    expect(await eventsOf(tx.id)).toEqual([]);
    expect(await attemptsOf(charge.id)).toEqual([]);
    expect((await chargeOf(charge.id))!.status).toBe("pending");
  });

  it("un cuerpo malformado responde 400", async () => {
    const charge = await newCharge();
    const event = await signedEvent(charge.tx());
    for (const bad of [
      {},
      { ...event, data: {} },
      { ...event, event: "nequi_token.updated" },
      { ...event, signature: undefined },
    ]) {
      expect(await sendStatus(bad), JSON.stringify(bad)).toBe(400);
    }
    const res = await call(mailbox(), "/api/wompi/events", {
      ip: newIp(),
      body: "{no es json",
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(400);
  });

  it("sin secreto de eventos responde 500 y el reintento de Wompi sí queda", async () => {
    const charge = await newCharge();
    const tx = charge.tx();
    const event = await signedEvent(tx);
    const res = await call(mailbox(), "/api/wompi/events", {
      ip: newIp(),
      json: event,
      vars: { WOMPI_EVENTS_SECRET: "" },
    });
    expect(res.status).toBe(500);
    expect(await eventsOf(tx.id)).toEqual([]);

    expect(await sendStatus(event)).toBe(200);
    expect((await chargeOf(charge.id))!.status).toBe("paid");
  });

  it("un enlace desconocido guarda el evento sin tocar ningún cobro", async () => {
    const charge = await newCharge();
    for (const tx of [
      transaction("test_desconocido", 1500),
      transaction(null, 1500),
    ]) {
      const res = await send(await signedEvent(tx));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ received: true, duplicate: false });
      const [event] = await eventsOf(tx.id);
      expect(event).toMatchObject({ status: "APPROVED", charge_id: null });
    }
    expect(await attemptsOf(charge.id)).toEqual([]);
    expect((await chargeOf(charge.id))!.status).toBe("pending");
  });

  it("estados de una transacción: avanza el intento; uno tardío no retrocede", async () => {
    const charge = await newCharge();
    const tx = charge.tx({ status: "PENDING" });
    expect(await sendStatus(await signedEvent(tx))).toBe(200);
    expect((await attemptsOf(charge.id))[0].status).toBe("PENDING");

    const approved = { ...tx, status: "APPROVED" };
    expect(await sendStatus(await signedEvent(approved))).toBe(200);
    expect((await eventsOf(tx.id)).map((e) => e.status))
      .toEqual(["PENDING", "APPROVED"]);
    const attempts = await attemptsOf(charge.id);
    expect(attempts.map((a) => a.status)).toEqual(["APPROVED"]);
    expect((await chargeOf(charge.id))!.status).toBe("paid");

    // Un PENDING repetido que llega tarde no hace retroceder nada; un
    // DECLINED tardío (mismo orden que APPROVED) se guarda y no cambia nada.
    const late = await send(await signedEvent(tx));
    expect(await late.json()).toEqual({ received: true, duplicate: true });
    const declined = { ...tx, status: "DECLINED" };
    expect(await sendStatus(await signedEvent(declined))).toBe(200);
    expect((await attemptsOf(charge.id)).map((a) => a.status))
      .toEqual(["APPROVED"]);
    expect(await chargeOf(charge.id)).toEqual({
      status: "paid",
      review_reason: null,
      paid_attempt_id: attempts[0].id,
    });
  });

  it("un rechazo deja el cobro pending; la aprobación posterior lo paga", async () => {
    const charge = await newCharge();
    for (const status of ["DECLINED", "ERROR"]) {
      expect(await sendStatus(await signedEvent(charge.tx({ status }))))
        .toBe(200);
    }
    expect((await chargeOf(charge.id))!.status).toBe("pending");

    expect(await sendStatus(await signedEvent(charge.tx()))).toBe(200);
    const attempts = await attemptsOf(charge.id);
    expect(attempts.map((a) => a.status))
      .toEqual(["DECLINED", "ERROR", "APPROVED"]);
    expect(await chargeOf(charge.id)).toEqual({
      status: "paid",
      review_reason: null,
      paid_attempt_id: attempts[2].id,
    });
  });

  it("importe o moneda distintos dejan el cobro en review", async () => {
    const cases: [Partial<Transaction>, string][] = [
      [{ amount_in_cents: 100000 }, "amount_mismatch"],
      [{ currency: "USD" }, "currency_mismatch"],
      [{ currency: "USD", amount_in_cents: 1 }, "currency_mismatch"],
    ];
    for (const [overrides, reason] of cases) {
      const charge = await newCharge();
      expect(await sendStatus(await signedEvent(charge.tx(overrides))))
        .toBe(200);
      expect(await chargeOf(charge.id)).toEqual({
        status: "review",
        review_reason: reason,
        paid_attempt_id: null,
      });
      expect(await attemptsOf(charge.id)).toHaveLength(1);
      // Una aprobación correcta después no lo saca de review: lo resuelve
      // el admin.
      expect(await sendStatus(await signedEvent(charge.tx()))).toBe(200);
      expect((await chargeOf(charge.id))!.review_reason).toBe(reason);
    }
  });

  it("una segunda aprobación deja el cobro en review por doble pago", async () => {
    const charge = await newCharge();
    const first = charge.tx();
    await sendStatus(await signedEvent(first));
    const [paid] = await attemptsOf(charge.id);

    expect(await sendStatus(await signedEvent(charge.tx()))).toBe(200);
    const attempts = await attemptsOf(charge.id);
    expect(attempts.map((a) => a.status)).toEqual(["APPROVED", "APPROVED"]);
    // Conserva el intento que lo pagó primero.
    expect(await chargeOf(charge.id)).toEqual({
      status: "review",
      review_reason: "double_payment",
      paid_attempt_id: paid.id,
    });
  });

  it("VOIDED de la transacción que pagó devuelve el cobro a pending", async () => {
    const charge = await newCharge();
    const tx = charge.tx();
    await sendStatus(await signedEvent(tx));
    expect(await sendStatus(await signedEvent({ ...tx, status: "VOIDED" })))
      .toBe(200);
    expect(await chargeOf(charge.id)).toEqual({
      status: "pending",
      review_reason: null,
      paid_attempt_id: null,
    });
    expect((await attemptsOf(charge.id)).map((a) => a.status))
      .toEqual(["VOIDED"]);

    // Un VOIDED de otra transacción no toca el cobro pagado.
    const other = await newCharge();
    const payer = other.tx();
    const stranger = other.tx({ status: "DECLINED" });
    await sendStatus(await signedEvent(stranger));
    await sendStatus(await signedEvent(payer));
    await sendStatus(await signedEvent({ ...stranger, status: "VOIDED" }));
    expect((await chargeOf(other.id))!.status).toBe("paid");
  });
});

describe("reintentos, concurrencia y fallo a mitad", () => {
  it("el mismo evento dos veces a la vez se guarda una vez", async () => {
    const charge = await newCharge();
    const tx = charge.tx();
    const event = await signedEvent(tx);

    const responses = await atOnce([() => send(event), () => send(event)]);
    const bodies = await Promise.all(
      responses.map((r) => r.json<{ duplicate: boolean }>()),
    );
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(bodies.map((b) => b.duplicate).sort()).toEqual([false, true]);
    expect(await eventsOf(tx.id)).toHaveLength(1);
    const attempts = await attemptsOf(charge.id);
    expect(attempts).toHaveLength(1);
    expect(await chargeOf(charge.id)).toEqual({
      status: "paid",
      review_reason: null,
      paid_attempt_id: attempts[0].id,
    });
  });

  it("dos aprobaciones distintas a la vez dejan review por doble pago", async () => {
    const charge = await newCharge();
    const [a, b] = [
      await signedEvent(charge.tx()),
      await signedEvent(charge.tx()),
    ];
    const responses = await atOnce([() => send(a), () => send(b)]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);

    const attempts = await attemptsOf(charge.id);
    expect(attempts.map((x) => x.status)).toEqual(["APPROVED", "APPROVED"]);
    const row = await chargeOf(charge.id);
    expect(row).toMatchObject({
      status: "review",
      review_reason: "double_payment",
    });
    expect(attempts.map((x) => x.id)).toContain(row!.paid_attempt_id);
  });

  it("un fallo a mitad no deja nada; el reintento de Wompi lo registra una vez", async () => {
    const charge = await newCharge();
    const tx = charge.tx();
    const event = await signedEvent(tx);

    await failingAttemptOf(tx.id, async () => {
      expect(await sendStatus(event)).toBe(500);
    });
    expect(await eventsOf(tx.id)).toEqual([]);
    expect(await attemptsOf(charge.id)).toEqual([]);
    expect((await chargeOf(charge.id))!.status).toBe("pending");

    const retry = await send(event);
    expect(await retry.json()).toEqual({ received: true, duplicate: false });
    expect(await sendStatus(event)).toBe(200);
    expect(await eventsOf(tx.id)).toHaveLength(1);
    expect(await attemptsOf(charge.id)).toHaveLength(1);
    expect((await chargeOf(charge.id))!.status).toBe("paid");
  });
});

// Falla inducida solo desde la prueba (patrón de spikes/d1-local): mientras
// corre `during`, un trigger aborta el registro del intento de la
// transacción `id`, a mitad del `batch` (el evento ya se guardó). Se retira
// siempre, aunque falle una aserción.
export async function failingAttemptOf(id: string, during: () => Promise<void>) {
  const name = `fail_attempt_${crypto.randomUUID().replaceAll("-", "")}`;
  await env.DB.prepare(`create trigger ${name}
    after insert on charge_attempts
    when new.wompi_transaction_id = '${id.replaceAll("'", "")}'
    begin select raise(abort, 'fallo inducido'); end`).run();
  try {
    await during();
  } finally {
    await env.DB.prepare(`drop trigger if exists ${name}`).run();
  }
}
