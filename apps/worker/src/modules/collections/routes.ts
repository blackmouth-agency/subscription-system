import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { idParam } from "../../shared/crud.ts";
import { requireRole } from "../../shared/roles.ts";
import { listCollections, mapCollections } from "./schemas.ts";
import { service } from "./service.ts";

const { factory } = service;
const admin = requireRole("admin");
const respond = factory.createHandlers((c) => c.json(c.var.result));

// Cobranza de Mensualidades (`/api/installments`), solo admins.
export const collections = new Hono()
  .get(
    "/",
    zValidator("query", listCollections),
    admin,
    service.list,
    ...respond,
  )
  .get(
    "/map",
    zValidator("query", mapCollections),
    admin,
    service.map,
    ...respond,
  )
  .get("/payable", admin, service.payable, ...respond)
  .get("/options", admin, service.options, ...respond);

// Aviso de cobro por WhatsApp (`/api/subscriptions/:id/reminder`).
export const reminders = new Hono().get(
  "/:id/reminder",
  zValidator("param", idParam),
  admin,
  service.reminder,
  ...respond,
);
