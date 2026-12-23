// #68: la verificación del estado persistido que corre tras cada corrida
// contra la D1 del ensayo detecta duplicados, estado parcial y triggers de
// fallo vivos. Cada prueba mira solo lo que ella crea.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { STATE_COUNTS_SQL, STATE_CHECK_SQL } from "../scripts/state-check.ts";

const db = env.DB;

type Violation = { kind: string; ref: string };

async function violationsOf(ref: string) {
  const { results } = await db.prepare(STATE_CHECK_SQL).all<Violation>();
  return results.filter((v) => v.ref.includes(ref)).map((v) => v.kind);
}

async function newCharge() {
  const id = crypto.randomUUID();
  await db.prepare(`insert into charges (id, source, external_order_id,
      concept, amount) values (?, 'services', ?, 'Landing', 1000)`)
    .bind(id, `pedido-${id}`).run();
  return id;
}

async function payWithoutSplit(chargeId: string) {
  const paymentId = crypto.randomUUID();
  await db.prepare(`insert into payments (id, charge_id,
      wompi_transaction_id, amount, currency, receiver)
    values (?, ?, ?, 1000, 'COP', 'agency')`)
    .bind(paymentId, chargeId, `tx-${paymentId}`).run();
  return paymentId;
}

describe("verificación del estado persistido", () => {
  it("un Cobro pagado con su Pago y Reparto no tiene fallos", async () => {
    const chargeId = await newCharge();
    const paymentId = await payWithoutSplit(chargeId);
    await db.batch([
      db.prepare(`insert into payment_splits (payment_id, commission_percent,
          commission_amount, agency_amount, total_amount)
        values (?, 0, 0, 1000, 1000)`).bind(paymentId),
      db.prepare(`update charges set status = 'paid', paid_payment_id = ?
        where id = ?`).bind(paymentId, chargeId),
    ]);

    expect(await violationsOf(chargeId)).toEqual([]);
  });

  it("un Pago sin Reparto con el Cobro pendiente es estado parcial",
    async () => {
      const chargeId = await newCharge();
      await payWithoutSplit(chargeId);

      expect((await violationsOf(chargeId)).sort())
        .toEqual(["charge_mismatch", "missing_split"]);
    });

  it("un Cobro pagado sin su Pago es estado parcial", async () => {
    const chargeId = await newCharge();
    await db.prepare(`update charges set status = 'paid',
        paid_payment_id = 'inexistente' where id = ?`).bind(chargeId).run();

    expect(await violationsOf(chargeId)).toEqual(["charge_mismatch"]);
  });

  it("un trigger fail_split_ que sigue vivo se reporta", async () => {
    const name = `fail_split_${crypto.randomUUID().replaceAll("-", "")}`;
    await db.prepare(`create trigger ${name} before insert on payment_splits
      when 0 begin select raise(abort, 'x'); end`).run();
    try {
      expect(await violationsOf(name)).toEqual(["live_trigger"]);
    } finally {
      await db.prepare(`drop trigger if exists ${name}`).run();
    }
  });

  it("los conteos incluyen Cobros, Pagos, Repartos y eventos", async () => {
    await newCharge();

    const counts = await db.prepare(STATE_COUNTS_SQL).first();

    expect(counts).toEqual({
      charges: expect.any(Number),
      paid_charges: expect.any(Number),
      payments: expect.any(Number),
      splits: expect.any(Number),
      events: expect.any(Number),
      max_payments_per_charge: expect.any(Number),
      max_events_per_transaction: expect.any(Number),
    });
    expect(counts?.charges).toBeGreaterThan(0);
  });
});
