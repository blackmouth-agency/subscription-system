import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import type { Env } from "../../shared/roles.ts";
import { wompiEvent } from "./schemas.ts";
import { service } from "./service.ts";

const { factory } = service;

// 200 solo cuando el evento ya quedó guardado (o ya lo estaba).
const respondReceived = factory.createHandlers((c) =>
  c.json({ received: true, duplicate: c.var.received.duplicate })
);

export const wompi = new Hono<Env>()
  // Webhook de Wompi. URL de eventos en el panel de Wompi:
  // https://<worker>/api/wompi/events
  .post(
    "/events",
    zValidator("json", wompiEvent),
    service.receive,
    ...respondReceived,
  );
