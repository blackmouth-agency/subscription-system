import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { idParam } from "../../shared/crud.ts";
import { type Env, requireRole } from "../../shared/roles.ts";
import { idempotencyHeader } from "../../shared/schemas.ts";
import { createPayment } from "./schemas.ts";
import { service } from "./service.ts";

const { factory } = service;

// Pago manual de una suscripción (`/api/subscriptions/:id/payments`).
// Repetir la Idempotency-Key devuelve el pago original, también con 201.
export const payments = new Hono<Env>().post(
  "/:id/payments",
  zValidator("header", idempotencyHeader),
  zValidator("param", idParam),
  zValidator("json", createPayment),
  requireRole("admin"),
  service.pay,
  ...factory.createHandlers((c) => c.json(c.var.payment, 201)),
);
