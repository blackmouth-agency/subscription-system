import type { SupabaseClient } from "@supabase/supabase-js";
import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { verifyWompiEvent } from "../../../_shared/wompi-signature.ts";
import { adminDb, serviceDb } from "../../shared/admin-db.ts";
import { internalError, rpcError } from "../../shared/errors.ts";
import { listTransactions } from "../../shared/wompi.ts";
import {
  type ReconcileRange,
  type WompiEvent,
  wompiTransaction,
} from "./schemas.ts";

type Received = { duplicate: boolean; charge_id?: string | null };

// Resumen de una conciliación. `checked`: transacciones que trajo Wompi;
// `recovered`: no estaban y quedaron aplicadas; `duplicates`: ya estaban;
// `pending`: aún no finales, no se aplican; `ignored`: sin destino conocido
// o con un formato que no se reconoce.
export type Reconciliation = {
  from_date: string;
  until_date: string;
  checked: number;
  recovered: number;
  duplicates: number;
  pending: number;
  ignored: number;
};

const factory = createFactory<
  { Variables: { result: Received; reconciliation: Reconciliation } }
>();

// Wompi no envía un JWT: lo que autoriza es la firma con el secreto de
// eventos. Con la firma válida, receive_wompi_event guarda el evento una sola
// vez y lo aplica a su destino en una transacción. Si no se pudo guardar se
// responde 500 para que Wompi lo reintente.
const authorizeAndReceive = factory.createMiddleware(async (c, next) => {
  const event = c.req.valid("json" as never) as WompiEvent;
  const secret = Deno.env.get("WOMPI_EVENTS_SECRET");
  if (!secret) {
    console.error("Falta WOMPI_EVENTS_SECRET");
    throw internalError();
  }
  if (!(await verifyWompiEvent(event, secret))) {
    throw new HTTPException(401, { message: "Firma inválida." });
  }
  const { data, error } = await serviceDb().rpc("receive_wompi_event", {
    p_event: event,
  });
  if (error) {
    console.error(error);
    throw internalError();
  }
  c.set("result", data as Received);
  await next();
});

// Sin fechas, la conciliación revisa desde hace 3 días hasta mañana (fecha de
// Bogotá): así cubre una tarea diaria que falló y la diferencia de zona
// horaria con Wompi, que filtra por día.
const lookbackDays = 3;
const day = 86_400_000;
const bogotaDate = (ms: number) =>
  new Date(ms - 5 * 3_600_000).toISOString().slice(0, 10);

export function defaultRange(now = Date.now()) {
  return {
    from_date: bogotaDate(now - lookbackDays * day),
    until_date: bogotaDate(now + day),
  };
}

const pageSize = 200;
const maxPages = 50;
const parallel = 10;

type Outcome = "recovered" | "duplicate" | "not_final" | "ignored";

// Pide a Wompi las transacciones del rango, página por página, y pasa cada
// una por reconcile_wompi_transaction: la misma entrada del webhook, con el
// mismo unique (transaction_id, status), así que repetir no duplica nada.
// Cada transacción va en su propia llamada, sin bloquear las demás.
async function reconcile(
  db: SupabaseClient,
  range: ReconcileRange,
): Promise<Reconciliation> {
  const { from_date, until_date } = range.from_date && range.until_date
    ? { from_date: range.from_date, until_date: range.until_date }
    : defaultRange();
  const summary: Reconciliation = {
    from_date,
    until_date,
    checked: 0,
    recovered: 0,
    duplicates: 0,
    pending: 0,
    ignored: 0,
  };

  for (let page = 1; page <= maxPages; page++) {
    let result;
    try {
      result = await listTransactions({
        fromDate: from_date,
        untilDate: until_date,
        page,
        pageSize,
      });
    } catch (e) {
      console.error(e);
      throw new HTTPException(502, {
        message: "No se pudo consultar Wompi. Intenta de nuevo.",
      });
    }
    const { transactions, total } = result;
    summary.checked += transactions.length;

    for (let i = 0; i < transactions.length; i += parallel) {
      const outcomes = await Promise.all(
        transactions.slice(i, i + parallel).map(async (raw) => {
          const tx = wompiTransaction.safeParse(raw);
          if (!tx.success) return "ignored" as Outcome;
          const { data, error } = await db.rpc(
            "reconcile_wompi_transaction",
            { p_transaction: tx.data },
          );
          if (error) throw rpcError(error);
          return (data as { result: Outcome }).result;
        }),
      );
      for (const outcome of outcomes) {
        if (outcome === "recovered") summary.recovered++;
        else if (outcome === "duplicate") summary.duplicates++;
        else if (outcome === "not_final") summary.pending++;
        else summary.ignored++;
      }
    }

    if (transactions.length === 0 || page * pageSize >= total) break;
  }
  return summary;
}

// «Conciliar ahora»: solo el admin (adminDb responde 403 si no lo es; la RPC
// vuelve a exigir is_admin()).
const authorizeAndReconcile = factory.createMiddleware(async (c, next) => {
  const { authorization, apikey } = c.req.valid("header" as never);
  const range = c.req.valid("json" as never) as ReconcileRange;
  const db = await adminDb(authorization, apikey);
  c.set("reconciliation", await reconcile(db, range));
  await next();
});

// Compara sin filtrar por tiempo cuánto del secreto coincide.
async function sameSecret(a: string, b: string) {
  const digest = async (s: string) =>
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    );
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return x.reduce((diff, byte, i) => diff | (byte ^ y[i]), 0) === 0;
}

// Tarea diaria: llega de pg_cron por pg_net, sin usuario. La autoriza el
// secreto compartido WOMPI_RECONCILE_SECRET (el mismo que guarda Vault) y
// concilia con la llave secreta.
const authorizeAndReconcileScheduled = factory.createMiddleware(
  async (c, next) => {
    const headers = c.req.valid("header" as never) as Record<string, string>;
    const range = c.req.valid("json" as never) as ReconcileRange;
    const secret = Deno.env.get("WOMPI_RECONCILE_SECRET");
    if (!secret) {
      console.error("Falta WOMPI_RECONCILE_SECRET");
      throw internalError();
    }
    if (!(await sameSecret(headers["x-reconcile-secret"], secret))) {
      throw new HTTPException(401, { message: "Sin acceso" });
    }
    c.set("reconciliation", await reconcile(serviceDb(), range));
    await next();
  },
);

export const service = {
  factory,
  authorizeAndReceive,
  authorizeAndReconcile,
  authorizeAndReconcileScheduled,
};
