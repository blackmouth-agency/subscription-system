import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { idParam } from "../../shared/crud.ts";
import { type Env, requireRole } from "../../shared/roles.ts";
import { idempotencyHeader } from "../../shared/schemas.ts";
import { createCharge, listCharges } from "./schemas.ts";
import { service } from "./service.ts";

const { factory } = service;

// 201 solo si el POST creó el cobro; repetirlo o el GET dan 200.
const respondCharge = factory.createHandlers((c) =>
  c.json(c.var.charge, c.var.created ? 201 : 200)
);

const respondResult = factory.createHandlers((c) => c.json(c.var.result));

// Cobros únicos: Lazefore (clave de API) o un admin los crea y consultan.
export const charges = new Hono<Env>()
  .post(
    "/",
    zValidator("header", idempotencyHeader),
    zValidator("json", createCharge),
    requireRole("admin", "lazefore"),
    service.create,
    ...respondCharge,
  )
  .get(
    "/",
    zValidator("query", listCharges),
    requireRole("admin"),
    service.list,
    ...respondResult,
  )
  .get(
    "/:id/activity",
    zValidator("param", idParam),
    requireRole("admin"),
    service.activity,
    ...respondResult,
  )
  .get(
    "/:id",
    zValidator("param", idParam),
    requireRole("admin", "lazefore"),
    service.read,
    ...respondCharge,
  );
