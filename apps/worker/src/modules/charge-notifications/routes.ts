import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { type Env, requireRole } from "../../shared/roles.ts";
import { listNotifications } from "./schemas.ts";
import { service } from "./service.ts";

const respond = service.factory.createHandlers((c) => c.json(c.var.result));

// Avisos de pago a Lazefore (#80). Los envía el Cron Trigger de cada minuto
// (dispatch.ts); el admin solo los consulta.
export const chargeNotifications = new Hono<Env>().get(
  "/",
  zValidator("query", listNotifications),
  requireRole("admin"),
  service.list,
  ...respond,
);
