import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { validateHeaders } from "../../shared/validators.ts";
import { reconcileRange, scheduledHeaders, wompiEvent } from "./schemas.ts";
import { service } from "./service.ts";

// 200 solo cuando el evento ya quedó guardado (o ya lo estaba).
const respondReceived = service.factory.createHandlers((c) =>
  c.json({ received: true, duplicate: c.var.result.duplicate })
);

const respondReconciliation = service.factory.createHandlers((c) =>
  c.json(c.var.reconciliation)
);

const validateRange = zValidator("json", reconcileRange);

export const wompi = new Hono()
  // Webhook genérico de Wompi (LACRE-6). URL de eventos en Wompi:
  // https://<proyecto>.supabase.co/functions/v1/api/wompi/events
  .post(
    "/events",
    zValidator("json", wompiEvent),
    service.authorizeAndReceive,
    ...respondReceived,
  )
  // Conciliación (LACRE-7): botón «Conciliar ahora» del admin.
  .post(
    "/reconcile",
    validateHeaders,
    validateRange,
    service.authorizeAndReconcile,
    ...respondReconciliation,
  )
  // Conciliación (LACRE-7): tarea diaria de pg_cron.
  .post(
    "/reconcile/scheduled",
    zValidator("header", scheduledHeaders),
    validateRange,
    service.authorizeAndReconcileScheduled,
    ...respondReconciliation,
  );
