import { isoNow } from "../../shared/dates.ts";

// Registro de una transacción de Wompi en su cobro único. Es la misma
// entrada para el webhook y la conciliación: un solo `batch` (ADR 0001) de
// sentencias condicionales que reemplaza a `receive_wompi_event` /
// `apply_charge_transaction` (plpgsql con `for update`):
// 1. Guarda el evento si es nuevo (`unique (transaction_id, status)`): un
//    reintento o dos envíos a la vez no hacen nada más. Uno ya guardado
//    sin cobro (llegó antes de conocer el enlace) toma el id de este y su
//    cobro si ahora existe: cuenta como nuevo y se aplica.
// 2. Registra el intento (uno por transacción) o avanza su estado; un
//    estado que llega tarde (de menor orden) no lo hace retroceder.
// 3. Si el intento avanzó con este evento:
//    - APPROVED: un cobro ya pagado pasa a review por doble pago; uno
//      pending con otra moneda o importe, a review con el motivo; si no,
//      queda paid con este intento y sus enlaces vigentes se retiran.
//      Si es de Lazefore, deja el aviso `charge.paid` (#80), en este mismo
//      `batch`: no hay pago sin aviso ni aviso sin pago.
//    - VOIDED de la transacción que lo pagó: paid → pending.
//    - DECLINED, ERROR y PENDING solo registran el intento.
// Las sentencias se leen en orden: cada una ve lo que dejó la anterior.

export type WompiTransaction = {
  id: string;
  status: string;
  amount_in_cents: number;
  currency: string;
  payment_link_id?: string | null;
  reference?: string | null;
  payment_method_type?: string | null;
  created_at?: unknown;
};

// Orden de los estados: PENDING, luego el resultado final y VOIDED
// (anulación de una aprobada) al final.
const rank = (status: string) => `case ${status}
  when 'PENDING' then 0 when 'APPROVED' then 1 when 'DECLINED' then 1
  when 'ERROR' then 1 when 'VOIDED' then 2 end`;

// Hora de la transacción en Wompi; una fecha ausente o mal formada no
// impide registrar el intento.
function wompiTime(value: unknown) {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

// ?1 evento, ?3 transacción, ?4 estado, ?5 enlace, ?14 aviso.
const fresh = "exists (select 1 from wompi_events where id = ?1)";
const chargeId = "(select charge_id from charge_links where wompi_link_id = ?5)";
const attemptId =
  "(select id from charge_attempts where wompi_transaction_id = ?3)";
// El intento quedó en el estado de este evento, que es nuevo: avanzó ahora.
const advanced = `${fresh} and exists (select 1 from charge_attempts
  where wompi_transaction_id = ?3 and status = ?4)`;

export async function recordTransaction(
  db: D1Database,
  input: {
    origin: "webhook" | "reconciliation";
    event: string;
    transaction: WompiTransaction;
    payload: unknown;
  },
) {
  const tx = input.transaction;
  const params = [
    crypto.randomUUID(),
    input.event,
    tx.id,
    tx.status,
    tx.payment_link_id ?? null,
    JSON.stringify(input.payload),
    input.origin,
    crypto.randomUUID(),
    tx.amount_in_cents,
    tx.currency,
    tx.payment_method_type ?? null,
    tx.reference ?? null,
    wompiTime(tx.created_at),
    crypto.randomUUID(),
  ];
  // Cada sentencia recibe los parámetros hasta el mayor `?N` que usa.
  const statement = (sql: string) => {
    const used = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    return db.prepare(sql).bind(...params.slice(0, Math.max(...used)));
  };
  const approved = `?4 = 'APPROVED' and ${advanced}`;
  const results = await db.batch([
    statement(`insert into wompi_events (id, event, transaction_id, status,
        payment_link_id, charge_id, payload, origin)
      values (?1, ?2, ?3, ?4, ?5, ${chargeId}, ?6, ?7)
      on conflict (transaction_id, status) do update
        set id = excluded.id, charge_id = excluded.charge_id
        where wompi_events.charge_id is null
          and excluded.charge_id is not null`),
    statement(`insert into charge_attempts (id, charge_id, charge_link_id,
        wompi_transaction_id, status, amount_in_cents, currency,
        payment_method_type, reference, wompi_created_at)
      select ?8, l.charge_id, l.id, ?3, ?4, ?9, ?10, ?11, ?12, ?13
      from charge_links l
      where l.wompi_link_id = ?5 and ${fresh}
      on conflict (wompi_transaction_id) do update
        set status = excluded.status, updated_at = ${isoNow}
        where ${rank("excluded.status")} > ${rank("charge_attempts.status")}`),
    statement(`update charges
      set status = 'review', review_reason = 'double_payment'
      where id = ${chargeId} and status = 'paid' and ${approved}`),
    statement(`update charges
      set status = 'review', review_reason = 'currency_mismatch'
      where id = ${chargeId} and status = 'pending' and currency <> ?10
        and ${approved}`),
    statement(`update charges
      set status = 'review', review_reason = 'amount_mismatch'
      where id = ${chargeId} and status = 'pending' and amount * 100 <> ?9
        and ${approved}`),
    statement(`update charges set status = 'paid', paid_attempt_id = ${attemptId}
      where id = ${chargeId} and status = 'pending' and ${approved}`),
    // Aviso a Lazefore (charge_notifications): solo si este intento acaba
    // de pagar el cobro. `unique charge_attempt_id`: uno por pago.
    statement(`insert into charge_notifications (id, charge_id,
        charge_attempt_id, payload)
      select ?14, c.id, c.paid_attempt_id, json_object('id', ?14,
        'type', 'charge.paid', 'created_at', ${isoNow}, 'data', json_object(
          'charge_id', c.id, 'source', c.source,
          'external_order_id', c.external_order_id, 'amount', c.amount,
          'currency', c.currency))
      from charges c
      where c.id = ${chargeId} and c.status = 'paid'
        and c.source = 'lazefore' and c.paid_attempt_id = ${attemptId}
        and ${approved}
      on conflict (charge_attempt_id) do nothing`),
    // El enlace pagado es de un solo uso y Wompi ya lo desactivó; si hubiera
    // otro vigente, queda retirado para desactivarlo en Wompi.
    statement(`update charge_links
      set status = 'inactive',
        wompi_deactivated_at = case when wompi_link_id = ?5 then ${isoNow} end
      where charge_id = ${chargeId} and status = 'active' and ${approved}
        and exists (select 1 from charges where id = ${chargeId}
          and status = 'paid' and paid_attempt_id = ${attemptId})`),
    statement(`update charges set status = 'pending', paid_attempt_id = null
      where id = ${chargeId} and status = 'paid'
        and paid_attempt_id = ${attemptId} and ?4 = 'VOIDED' and ${advanced}`),
  ]);
  return { duplicate: results[0].meta.changes === 0 };
}
