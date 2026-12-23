import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import type { Env } from "../../shared/roles.ts";
import { verifyWompiEvent } from "../../shared/wompi.ts";
import { type Reconciliation, reconcile } from "./reconcile.ts";
import type { ReconcileRange, WompiEvent } from "./schemas.ts";
import { recordTransaction } from "./transactions.ts";

const factory = createFactory<
  Env & {
    Variables: {
      received: { duplicate: boolean };
      reconciliation: Reconciliation;
    };
  }
>();

// Wompi no inicia sesión: lo que autoriza es la firma con el secreto de
// eventos. Con la firma válida, el evento se guarda una sola vez y se
// aplica a su cobro (transactions.ts). Si no se pudo guardar, 500: Wompi
// lo reintenta.
const receive = factory.createMiddleware(async (c, next) => {
  const event = c.req.valid("json" as never) as WompiEvent;
  const secret = c.env.WOMPI_EVENTS_SECRET;
  if (!secret) {
    console.error("Falta WOMPI_EVENTS_SECRET");
    throw new HTTPException(500, { message: "Error interno." });
  }
  if (!(await verifyWompiEvent(event, secret))) {
    throw new HTTPException(401, { message: "Firma inválida." });
  }
  c.set(
    "received",
    await recordTransaction(c.env.DB, {
      origin: "webhook",
      event: event.event,
      transaction: event.data.transaction,
      payload: event,
    }),
  );
  await next();
});

// «Conciliar ahora» del admin (`requireRole` en la ruta).
const reconcileNow = factory.createMiddleware(async (c, next) => {
  const range = c.req.valid("json" as never) as ReconcileRange;
  c.set("reconciliation", await reconcile(c.env, range));
  await next();
});

export const service = { factory, receive, reconcileNow };
