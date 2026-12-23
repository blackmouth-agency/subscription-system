import { HTTPException } from "hono/http-exception";
import type { Bindings } from "../../env.ts";
import { bogotaDate } from "../../shared/dates.ts";
import { listTransactions } from "../../shared/wompi.ts";
import { type ReconcileRange, wompiTransaction } from "./schemas.ts";
import { recordTransaction } from "./transactions.ts";

// Resumen de una conciliación. `checked`: transacciones que trajo Wompi;
// `recovered`: no estaban y quedaron aplicadas; `duplicates`: ya estaban;
// `pending`: aún no finales, no se aplican; `ignored`: sin destino conocido
// o con un formato que no se reconoce (no se guardan: un destino que se
// agregue después todavía puede conciliarlas).
export type Reconciliation = {
  from_date: string;
  until_date: string;
  checked: number;
  recovered: number;
  duplicates: number;
  pending: number;
  ignored: number;
};

// Sin fechas, desde hace 3 días hasta mañana (Bogotá): cubre una tarea
// diaria que falló y la diferencia de zona horaria con Wompi, que filtra
// por día.
const day = 86_400_000;
export const defaultRange = (now: number) => ({
  from_date: bogotaDate(now - 3 * day),
  until_date: bogotaDate(now + day),
});

const finals = ["APPROVED", "DECLINED", "ERROR", "VOIDED"];
const pageSize = 200;
const maxPages = 50;
const parallel = 10;

type Outcome = "recovered" | "duplicate" | "pending" | "ignored";

async function reconcileOne(
  db: D1Database,
  raw: unknown,
): Promise<Outcome> {
  const parsed = wompiTransaction.safeParse(raw);
  if (!parsed.success) return "ignored";
  const tx = parsed.data;
  if (!finals.includes(tx.status)) return "pending";
  const target = tx.payment_link_id
    ? await db.prepare("select 1 from charge_links where wompi_link_id = ?1")
      .bind(tx.payment_link_id).first()
    : null;
  if (!target) return "ignored";
  const { duplicate } = await recordTransaction(db, {
    origin: "reconciliation",
    event: "transaction.updated",
    transaction: tx,
    payload: { data: { transaction: tx } },
  });
  return duplicate ? "duplicate" : "recovered";
}

// Pide a Wompi las transacciones del rango, página por página, y pasa cada
// transacción final por la misma entrada del webhook (`recordTransaction`,
// con el mismo `unique (transaction_id, status)`): repetir, o solaparse con
// el webhook u otra conciliación, no duplica nada. Cada transacción va en
// su propio `batch`.
export async function reconcile(
  env: Bindings,
  range: ReconcileRange,
  now = Date.now(),
): Promise<Reconciliation> {
  const { from_date, until_date } =
    range.from_date && range.until_date
      ? { from_date: range.from_date, until_date: range.until_date }
      : defaultRange(now);
  const summary: Reconciliation = {
    from_date,
    until_date,
    checked: 0,
    recovered: 0,
    duplicates: 0,
    pending: 0,
    ignored: 0,
  };
  const counters = {
    recovered: "recovered",
    duplicate: "duplicates",
    pending: "pending",
    ignored: "ignored",
  } as const;

  for (let page = 1; page <= maxPages; page++) {
    let result;
    try {
      result = await listTransactions(env, {
        fromDate: from_date,
        untilDate: until_date,
        page,
        pageSize,
      });
    } catch (error) {
      console.error(error);
      throw new HTTPException(502, {
        message: "No se pudo consultar Wompi. Intenta de nuevo.",
      });
    }
    const { transactions, total } = result;
    summary.checked += transactions.length;
    for (let i = 0; i < transactions.length; i += parallel) {
      const outcomes = await Promise.all(
        transactions
          .slice(i, i + parallel)
          .map((tx) => reconcileOne(env.DB, tx)),
      );
      for (const outcome of outcomes) summary[counters[outcome]]++;
    }
    if (transactions.length === 0 || page * pageSize >= total) break;
  }
  return summary;
}
