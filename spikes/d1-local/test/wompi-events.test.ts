// #61, #62, #63: webhook de Wompi sobre D1 local. Cobro único con Socio:
// el evento firmado confirma el Pago y registra el Reparto según el
// Acuerdo; repetirlo tras perder la respuesta, enviarlo dos veces a la vez o
// reintentarlo tras un fallo a mitad no duplica ni deja nada parcial. Cada
// prueba crea sus datos.
import { AsyncLocalStorage } from "node:async_hooks";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { wompiChecksum } from "../src/shared/wompi-signature.ts";

const secret = "test_events_simulado";
const db = env.DB;

type Transaction = {
  id: string;
  status: string;
  amount_in_cents: number;
  currency: string;
  payment_link_id: string;
  reference: string;
  payment_method_type: string;
};

// Un evento como los del sandbox, firmado con `key`.
async function signedEvent(tx: Transaction, key = secret) {
  const event = {
    event: "transaction.updated",
    data: { transaction: tx },
    environment: "test",
    signature: {
      properties: [
        "transaction.id",
        "transaction.status",
        "transaction.amount_in_cents",
      ],
      checksum: "",
    },
    timestamp: Math.floor(Date.now() / 1000),
    sent_at: new Date().toISOString(),
  };
  event.signature.checksum = await wompiChecksum(event, key);
  return event;
}

const endpoint = "http://localhost/api/wompi/events";

function send(event: unknown) {
  return exports.default.fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(event),
  });
}

// Métodos de D1 con los que el Worker llega a la base, envueltos solo
// mientras dura `sendTwiceAtOnce`. La prueba y el Worker comparten isolate y,
// con él, los prototipos de `env.DB` y de sus sentencias preparadas.
const d1Entries = () => {
  const statement = Object.getPrototypeOf(db.prepare("select 1"));
  return [
    [Object.getPrototypeOf(db), "batch"],
    [statement, "run"],
    [statement, "first"],
    [statement, "all"],
    [statement, "raw"],
  ] as const;
};

// Cada invocación del handler recibe su propia marca, incluso cuando un
// mismo envío inicia varias operaciones D1 en paralelo.
async function sendTwiceAtOnce(event: unknown) {
  const request = new AsyncLocalStorage<symbol>();
  const waiting = new Set<symbol>();
  const gate = Promise.withResolvers<number>();
  const timer = setTimeout(() => gate.reject(new Error(
    "sin solapamiento: la segunda petición no llegó a D1 en 2 s",
  )), 2_000);
  const handle = worker.fetch;
  const restoreMethods: (() => void)[] = [];
  try {
    worker.fetch = (...args) => request.run(Symbol(), () => handle(...args));
    for (const [proto, name] of d1Entries()) {
      const original = proto[name] as (...args: unknown[]) => unknown;
      proto[name] = async function (this: unknown, ...args: unknown[]) {
        const id = request.getStore();
        if (!id) throw new Error("llamada a D1 sin petición");
        waiting.add(id);
        // Antes de abrir, ninguna llamada ha podido salir de la barrera.
        if (waiting.size === 2) gate.resolve(waiting.size);
        await gate.promise;
        return original.apply(this, args);
      };
      restoreMethods.push(() => (proto[name] = original));
    }
    // El tope puede vencer antes de que un envío llegue a D1.
    gate.promise.catch(() => {});
    const responses = await Promise.all([send(event), send(event)]);
    return { responses, together: await gate.promise };
  } finally {
    clearTimeout(timer);
    worker.fetch = handle;
    restoreMethods.forEach((restore) => restore());
  }
}

// Cobro único pending con un enlace vigente y un Socio con Acuerdo del
// `percent` %.
async function newChargeWithPartner(amount: number, percent: number) {
  const partnerId = crypto.randomUUID();
  const agreementId = crypto.randomUUID();
  const chargeId = crypto.randomUUID();
  const linkId = `test_${crypto.randomUUID().slice(0, 8)}`;
  await db.batch([
    db.prepare("insert into partners (id, name) values (?, ?)")
      .bind(partnerId, `Socio ${partnerId.slice(0, 4)}`),
    db.prepare(`insert into agreements (id, partner_id, commission_percent)
      values (?, ?, ?)`).bind(agreementId, partnerId, percent),
    db.prepare(`insert into charges (id, source, external_order_id, concept,
        amount, agreement_id)
      values (?, 'services', ?, 'Landing', ?, ?)`)
      .bind(chargeId, `pedido-${chargeId}`, amount, agreementId),
    db.prepare(`insert into charge_links (id, charge_id, wompi_link_id)
      values (?, ?, ?)`).bind(crypto.randomUUID(), chargeId, linkId),
  ]);
  return { id: chargeId, partnerId, linkId, amount };
}

const approved = (charge: { linkId: string; amount: number }): Transaction => ({
  id: `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
  status: "APPROVED",
  amount_in_cents: charge.amount * 100,
  currency: "COP",
  payment_link_id: charge.linkId,
  reference: `${charge.linkId}_${Date.now()}`,
  payment_method_type: "CARD",
});

// Estado financiero persistido del cobro: el cobro, sus Pagos y Repartos.
async function ledgerOf(chargeId: string) {
  const charge = await db.prepare(
    "select status, paid_payment_id from charges where id = ?",
  ).bind(chargeId).first();
  const { results: payments } = await db.prepare(`select id,
      wompi_transaction_id, amount, currency, receiver, partner_id
    from payments where charge_id = ?`).bind(chargeId).all();
  const { results: splits } = await db.prepare(`select s.payment_id,
      s.partner_id, s.commission_percent, s.commission_amount,
      s.agency_amount
    from payment_splits s join payments p on p.id = s.payment_id
    where p.charge_id = ?`).bind(chargeId).all();
  return { charge, payments, splits };
}

// Eventos guardados de la transacción `txId`.
const eventsOf = (txId: string) => db.prepare(
  "select count(*) as n from wompi_events where transaction_id = ?",
).bind(txId).first("n");

// Falla inducida solo desde la prueba, sin controles públicos: mientras corre
// `during`, un trigger aborta el insert del Reparto de este cobro, a mitad
// del registro. El trigger se retira siempre, aunque falle una aserción.
// `chargeId` va dentro del SQL: es un uuid creado por la propia prueba.
async function failingSplitOf(chargeId: string, during: () => Promise<void>) {
  const name = `fail_split_${chargeId.replaceAll("-", "")}`;
  await db.prepare(`create trigger ${name} before insert on payment_splits
    when new.payment_id in
      (select id from payments where charge_id = '${chargeId}')
    begin select raise(abort, 'fallo inducido'); end`).run();
  try {
    await during();
  } finally {
    await db.prepare(`drop trigger if exists ${name}`).run();
  }
}

describe("POST /api/wompi/events con D1 local", () => {
  it("confirma el Pago y registra el Reparto según el Acuerdo", async () => {
    const charge = await newChargeWithPartner(150_000, 15);
    const tx = approved(charge);

    const res = await send(await signedEvent(tx));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: false });
    const { charge: row, payments, splits } = await ledgerOf(charge.id);
    expect(payments).toEqual([{
      id: expect.any(String),
      wompi_transaction_id: tx.id,
      amount: 150_000,
      currency: "COP",
      receiver: "agency",
      partner_id: charge.partnerId,
    }]);
    expect(row).toEqual({ status: "paid", paid_payment_id: payments[0].id });
    expect(splits).toEqual([{
      payment_id: payments[0].id,
      partner_id: charge.partnerId,
      commission_percent: 15,
      commission_amount: 22_500,
      agency_amount: 127_500,
    }]);
  });

  it("un evento con otra firma no registra nada", async () => {
    const charge = await newChargeWithPartner(150_000, 15);

    const res = await send(await signedEvent(approved(charge), "otro"));

    expect(res.status).toBe(401);
    expect(await ledgerOf(charge.id)).toEqual({
      charge: { status: "pending", paid_payment_id: null },
      payments: [],
      splits: [],
    });
  });

  it("repetir el evento tras perder la respuesta no duplica nada", async () => {
    const charge = await newChargeWithPartner(99_999, 10);
    const event = await signedEvent(approved(charge));

    // La primera respuesta se pierde: nadie la lee.
    await (await send(event)).body?.cancel();
    const first = await ledgerOf(charge.id);
    const retry = await send(event);

    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ received: true, duplicate: true });
    const again = await ledgerOf(charge.id);
    expect(again).toEqual(first);
    expect(again.charge?.status).toBe("paid");
    expect(again.payments).toHaveLength(1);
    expect(again.payments[0].amount).toBe(99_999);
    expect(again.splits).toEqual([expect.objectContaining({
      commission_amount: 9_999,
      agency_amount: 90_000,
    })]);
  });

  // #62: Wompi reenvía la confirmación antes de recibir la primera respuesta.
  it("dos confirmaciones simultáneas registran un solo Pago", async () => {
    const charge = await newChargeWithPartner(250_000, 12);
    const tx = approved(charge);
    const event = await signedEvent(tx);

    const { responses, together } = await sendTwiceAtOnce(event);

    expect(together).toBe(2);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    const bodies = await Promise.all(responses.map((r) => r.json()));
    expect(bodies).toEqual(expect.arrayContaining([
      { received: true, duplicate: false },
      { received: true, duplicate: true },
    ]));
    const { charge: row, payments, splits } = await ledgerOf(charge.id);
    expect(payments).toEqual([{
      id: expect.any(String),
      wompi_transaction_id: tx.id,
      amount: 250_000,
      currency: "COP",
      receiver: "agency",
      partner_id: charge.partnerId,
    }]);
    expect(splits).toEqual([{
      payment_id: payments[0].id,
      partner_id: charge.partnerId,
      commission_percent: 12,
      commission_amount: 30_000,
      agency_amount: 220_000,
    }]);
    expect(row).toEqual({ status: "paid", paid_payment_id: payments[0].id });
    expect(await eventsOf(tx.id)).toBe(1);
  });

  // #63: falla el registro a mitad del batch y Wompi reintenta.
  it("un fallo antes del Reparto no deja nada y el reintento lo completa",
    async () => {
      const charge = await newChargeWithPartner(200_000, 20);
      const tx = approved(charge);
      const event = await signedEvent(tx);

      await failingSplitOf(charge.id, async () => {
        const failed = await send(event);

        expect(failed.status).toBe(500);
        expect(await ledgerOf(charge.id)).toEqual({
          charge: { status: "pending", paid_payment_id: null },
          payments: [],
          splits: [],
        });
        expect(await eventsOf(tx.id)).toBe(0);
      });
      const retry = await send(event);

      expect(retry.status).toBe(200);
      expect(await retry.json()).toEqual({ received: true, duplicate: false });
      const { charge: row, payments, splits } = await ledgerOf(charge.id);
      expect(payments).toEqual([expect.objectContaining({
        wompi_transaction_id: tx.id,
        amount: 200_000,
        receiver: "agency",
        partner_id: charge.partnerId,
      })]);
      expect(row).toEqual({ status: "paid", paid_payment_id: payments[0].id });
      expect(splits).toEqual([{
        payment_id: payments[0].id,
        partner_id: charge.partnerId,
        commission_percent: 20,
        commission_amount: 40_000,
        agency_amount: 160_000,
      }]);
    },
  );
});
