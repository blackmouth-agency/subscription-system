import type { Bindings } from "../../env.ts";

// Despacho de los avisos `charge.paid` a Lazefore (#80; antes la API
// `/api/charge-notifications/dispatch` que llamaba pg_cron). Lo corre el
// Cron Trigger de cada minuto. El aviso nace en el `batch` que paga el
// cobro (src/modules/wompi/transactions.ts).

// Resumen de un despacho: avisos enviados, recibidos por Lazefore (2xx),
// fallidos (quedan para reintentar) y rechazados por Lazefore (404 o 409,
// no se reintentan).
export type Dispatch = {
  sent: number;
  delivered: number;
  failed: number;
  rejected: number;
};

const batchSize = 50;
const parallel = 10;
const timeoutMs = 10_000;

// Lazefore no conoce el pedido (404) o el monto no es su total (409):
// reintentar no cambia nada.
const finalStatuses = [404, 409];

type Notification = { id: string; payload: string };

/** Resultado de un envío: `error` nulo si Lazefore lo recibió; `final` si
 * lo rechazó y no se reintenta. */
type Sent = { error: string | null; final: boolean };

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

// Firma del aviso: `t=<segundos>,v1=<HMAC-SHA256 hex de "<t>.<cuerpo>">`
// con el secreto que comparte con Lazefore. Cada intento se firma de nuevo.
async function sign(secret: string, body: string) {
  const t = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${t}.${body}`),
  );
  return `t=${t},v1=${hex(mac)}`;
}

// Envía un aviso a Lazefore. Recibido = 2xx en menos de 10 s.
async function send(
  url: string,
  secret: string,
  n: Notification,
): Promise<Sent> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-economia-signature": await sign(secret, n.payload),
      },
      body: n.payload,
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    if (res.ok) return { error: null, final: false };
    return {
      error: `HTTP ${res.status}`,
      final: finalStatuses.includes(res.status),
    };
  } catch (e) {
    return { error: String(e).slice(0, 500), final: false };
  }
}

const isoNow = "strftime('%Y-%m-%dT%H:%M:%fZ')";

// Reclama los avisos que tocan a la hora `time`: cuenta el intento y fija
// ya el siguiente (1, 2, 4… minutos, hasta una hora). Es una sola
// sentencia: otro despacho a la vez no los toma mientras se envían y, si
// este no termina, se reintentan solos.
async function claim(db: D1Database, time: string) {
  const { results } = await db
    .prepare(`update charge_notifications
      set attempts = attempts + 1,
        last_attempt_at = ?1,
        next_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ', ?1,
          '+' || min(60 << min(attempts, 6), 3600) || ' seconds')
      where id in (select id from charge_notifications
        where delivered_at is null and failed_at is null
          and next_attempt_at <= ?1
        order by next_attempt_at limit ?2)
      returning id, payload`)
    .bind(time, batchSize)
    .all<Notification>();
  return results;
}

// Resultado de un envío: sin error, entregado; con error, queda para el
// reintento ya fijado al reclamarlo, salvo que sea definitivo: entonces
// falla y no se reintenta.
function finish(db: D1Database, id: string, sent: Sent) {
  return db
    .prepare(`update charge_notifications
      set delivered_at = case when ?2 is null then ${isoNow} end,
        failed_at = case when ?2 is not null and ?3 then ${isoNow} end,
        next_attempt_at = case when ?2 is null or ?3 then null
          else next_attempt_at end,
        last_error = ?2
      where id = ?1 and delivered_at is null and failed_at is null`)
    .bind(id, sent.error, sent.final ? 1 : 0)
    .run();
}

// Reclama los avisos que tocan, los envía a Lazefore y anota cada
// resultado. Sin la URL o el secreto de Lazefore no reclama nada (el cron
// falla y queda en el log).
export async function dispatchNotifications(
  env: Bindings,
  now = Date.now(),
): Promise<Dispatch> {
  const url = env.LAZEFORE_EVENTS_URL;
  const secret = env.LAZEFORE_EVENTS_SECRET;
  if (!url || !secret) {
    throw new Error("Falta LAZEFORE_EVENTS_URL o LAZEFORE_EVENTS_SECRET");
  }
  const claimed = await claim(env.DB, new Date(now).toISOString());
  const summary: Dispatch = {
    sent: claimed.length,
    delivered: 0,
    failed: 0,
    rejected: 0,
  };
  for (let i = 0; i < claimed.length; i += parallel) {
    await Promise.all(
      claimed.slice(i, i + parallel).map(async (n) => {
        const sent = await send(url, secret, n);
        // Si no se pudo anotar, se reenvía a su hora con el mismo id:
        // Lazefore lo procesa una sola vez.
        await finish(env.DB, n.id, sent).catch(console.error);
        if (!sent.error) summary.delivered++;
        else if (sent.final) summary.rejected++;
        else summary.failed++;
      }),
    );
  }
  return summary;
}
