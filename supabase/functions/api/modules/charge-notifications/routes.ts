import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { dispatchHeaders } from "./schemas.ts";
import { service } from "./service.ts";

const respond = service.factory.createHandlers((c) => c.json(c.var.dispatch));

// Aviso de pago a Lazefore (lazefore#14): lo llama pg_cron cada minuto si hay
// avisos pendientes.
export const chargeNotifications = new Hono()
  .post(
    "/dispatch",
    zValidator("header", dispatchHeaders),
    service.authorizeAndDispatch,
    ...respond,
  );
