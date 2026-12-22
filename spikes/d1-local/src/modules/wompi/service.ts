import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { verifyWompiEvent } from "../../shared/wompi-signature.ts";
import type { WompiEvent } from "./schemas.ts";

export type Env = {
  Bindings: { DB: D1Database; WOMPI_EVENTS_SECRET?: string };
  Variables: { result: { duplicate: boolean } };
};

const factory = createFactory<Env>();

// Guarda el evento y, si es un APPROVED que cubre su Cobro único pendiente,
// confirma el Pago y congela el Reparto según el Acuerdo. Todo va en un solo
// `batch` de D1 (una transacción): si una sentencia falla no queda nada.
// Repetir el evento no cambia nada: el evento es único por (transacción,
// estado), el Pago por cobro y por transacción, y el Reparto por Pago.
function receive(db: D1Database, event: WompiEvent) {
  const tx = event.data.transaction;
  const paymentId = crypto.randomUUID();
  return db.batch([
    db.prepare(`insert into wompi_events (id, event, transaction_id, status,
        payment_link_id, charge_id, payload)
      values (?1, ?2, ?3, ?4, ?5,
        (select charge_id from charge_links where wompi_link_id = ?5), ?6)
      on conflict do nothing`).bind(
      crypto.randomUUID(),
      event.event,
      tx.id,
      tx.status,
      tx.payment_link_id ?? null,
      JSON.stringify(event),
    ),
    db.prepare(`insert into payments (id, charge_id, wompi_transaction_id,
        amount, currency, receiver, partner_id)
      select ?1, c.id, ?2, c.amount, c.currency, 'agency', a.partner_id
      from charge_links l
        join charges c on c.id = l.charge_id
        left join agreements a on a.id = c.agreement_id
      where l.wompi_link_id = ?3 and ?4 = 'APPROVED'
        and c.status = 'pending' and c.amount * 100 = ?5
        and c.currency = ?6
      on conflict do nothing`).bind(
      paymentId,
      tx.id,
      tx.payment_link_id ?? null,
      tx.status,
      tx.amount_in_cents,
      tx.currency,
    ),
    // Comisión = porcentaje del Acuerdo sobre el importe, redondeada hacia
    // abajo a pesos enteros; el resto es de la agencia.
    db.prepare(`insert into payment_splits (payment_id, partner_id,
        commission_percent, commission_amount, agency_amount, total_amount)
      select p.id, p.partner_id, coalesce(a.commission_percent, 0),
        p.amount * coalesce(a.commission_percent, 0) / 100,
        p.amount - p.amount * coalesce(a.commission_percent, 0) / 100,
        p.amount
      from payments p
        join charges c on c.id = p.charge_id
        left join agreements a on a.id = c.agreement_id
      where p.id = ?1
      on conflict do nothing`).bind(paymentId),
    db.prepare(`update charges set status = 'paid', paid_payment_id = ?1
      where id = (select charge_id from payments where id = ?1)`)
      .bind(paymentId),
  ]);
}

// Wompi no envía un JWT: lo que autoriza es la firma con el secreto de
// eventos. Si no se pudo guardar se responde 500 para que Wompi reintente.
const authorizeAndReceive = factory.createMiddleware(async (c, next) => {
  const event = c.req.valid("json" as never) as WompiEvent;
  const secret = c.env.WOMPI_EVENTS_SECRET;
  if (!secret) {
    console.error("Falta WOMPI_EVENTS_SECRET");
    throw new HTTPException(500, { message: "Error interno." });
  }
  if (!(await verifyWompiEvent(event, secret))) {
    throw new HTTPException(401, { message: "Firma inválida." });
  }
  const [saved] = await receive(c.env.DB, event);
  c.set("result", { duplicate: saved.meta.changes === 0 });
  await next();
});

export const service = { factory, authorizeAndReceive };
