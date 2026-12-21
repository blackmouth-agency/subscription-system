import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { serviceDb } from "../../shared/admin-db.ts";
import { internalError, rpcError } from "../../shared/errors.ts";
import { sameSecret } from "../../shared/secrets.ts";
import type { Dispatch } from "./schemas.ts";

const factory = createFactory<{ Variables: { dispatch: Dispatch } }>();

const batch = 50;
const parallel = 10;
const timeoutMs = 10_000;

type Notification = { id: string; payload: unknown };

// Lazefore no conoce el pedido (404) o el monto no es su total (409): reintentar
// no cambia nada.
const finalStatuses = [404, 409];

/** Resultado de un envío: `error` nulo si Lazefore lo recibió; `final` si lo
 * rechazó y no se reintenta. */
type Sent = { error: string | null; final: boolean };

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");

// Firma del aviso: `t=<segundos>,v1=<HMAC-SHA256 hex de "<t>.<cuerpo>">` con
// el secreto que comparte con Lazefore.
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

// Envía un aviso a Lazefore.
async function send(
  url: string,
  secret: string,
  n: Notification,
): Promise<Sent> {
  const body = JSON.stringify(n.payload);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-economia-signature": await sign(secret, body),
      },
      body,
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

// Reclama los avisos que tocan (claim_charge_notifications ya fija el
// siguiente intento), los envía a Lazefore y anota cada resultado. Un aviso que
// falla se reintenta en el siguiente despacho que le toque, salvo que Lazefore
// lo rechace.
async function dispatch(url: string, secret: string): Promise<Dispatch> {
  const db = serviceDb();
  const { data, error } = await db.rpc("claim_charge_notifications", {
    p_limit: batch,
  });
  if (error) throw rpcError(error);
  const claimed = data as Notification[];
  const summary = {
    sent: claimed.length,
    delivered: 0,
    failed: 0,
    rejected: 0,
  };
  for (let i = 0; i < claimed.length; i += parallel) {
    await Promise.all(
      claimed.slice(i, i + parallel).map(async (n) => {
        const sent = await send(url, secret, n);
        const { error } = await db.rpc("finish_charge_notification", {
          p_id: n.id,
          p_error: sent.error,
          p_final: sent.final,
        });
        if (error) console.error(error);
        if (!sent.error) summary.delivered++;
        else if (sent.final) summary.rejected++;
        else summary.failed++;
      }),
    );
  }
  return summary;
}

// Llega de pg_cron por pg_net, sin usuario: lo autoriza el secreto compartido
// CHARGE_NOTIFICATIONS_SECRET (el mismo que guarda Vault). Sin la URL o el
// secreto de Lazefore no reclama nada.
const authorizeAndDispatch = factory.createMiddleware(async (c, next) => {
  const headers = c.req.valid("header" as never) as Record<string, string>;
  const secret = Deno.env.get("CHARGE_NOTIFICATIONS_SECRET");
  const lazeforeUrl = Deno.env.get("LAZEFORE_EVENTS_URL");
  const lazeforeSecret = Deno.env.get("LAZEFORE_EVENTS_SECRET");
  if (!secret) {
    console.error("Falta CHARGE_NOTIFICATIONS_SECRET");
    throw internalError();
  }
  if (!(await sameSecret(headers["x-dispatch-secret"], secret))) {
    throw new HTTPException(401, { message: "Sin acceso" });
  }
  if (!lazeforeUrl || !lazeforeSecret) {
    console.error("Falta LAZEFORE_EVENTS_URL o LAZEFORE_EVENTS_SECRET");
    throw internalError();
  }
  c.set("dispatch", await dispatch(lazeforeUrl, lazeforeSecret));
  await next();
});

export const service = { factory, authorizeAndDispatch };
