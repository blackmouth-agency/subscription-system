import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { type Env, requireRole } from "../../shared/roles.ts";
import { reconcileRange, wompiEvent } from "./schemas.ts";
import { service } from "./service.ts";

const { factory } = service;

// 200 solo cuando el evento ya quedó guardado (o ya lo estaba).
const respondReceived = factory.createHandlers((c) =>
  c.json({ received: true, duplicate: c.var.received.duplicate })
);

const respondReconciliation = factory.createHandlers((c) =>
  c.json(c.var.reconciliation)
);

export const wompi = new Hono<Env>()
  // Webhook de Wompi. URL de eventos en el panel de Wompi:
  // https://<worker>/api/wompi/events
  .post(
    "/events",
    zValidator("json", wompiEvent),
    service.receive,
    ...respondReceived,
  )
  // «Conciliar ahora» del admin; la tarea diaria es un Cron Trigger.
  .post(
    "/reconcile",
    zValidator("json", reconcileRange),
    requireRole("admin"),
    service.reconcileNow,
    ...respondReconciliation,
  );
