import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { wompiEvent } from "./schemas.ts";
import { service } from "./service.ts";

// 200 solo cuando el evento ya quedó guardado (o ya lo estaba).
const respond = service.factory.createHandlers((c) =>
  c.json({ received: true, duplicate: c.var.result.duplicate })
);

// Webhook genérico de Wompi (LACRE-6). URL de eventos en Wompi:
// https://<proyecto>.supabase.co/functions/v1/api/wompi/events
export const wompi = new Hono().post(
  "/events",
  zValidator("json", wompiEvent),
  service.authorizeAndReceive,
  ...respond,
);
