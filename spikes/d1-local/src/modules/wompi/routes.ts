import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { wompiEvent } from "./schemas.ts";
import { type Env, service } from "./service.ts";

// 200 solo cuando el evento ya quedó guardado (o ya lo estaba).
const respondReceived = service.factory.createHandlers((c) =>
  c.json({ received: true, duplicate: c.var.result.duplicate })
);

export const wompi = new Hono<Env>()
  .post(
    "/events",
    zValidator("json", wompiEvent),
    service.authorizeAndReceive,
    ...respondReceived,
  );
