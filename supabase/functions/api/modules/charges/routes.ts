import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import {
  validateHeaders,
  validateId,
  validateIdempotentHeaders,
} from "../../shared/validators.ts";
import { createCharge, listCharges } from "./schemas.ts";
import { service } from "./service.ts";

// 201 solo si el POST creó el cobro; el GET no fija `created`.
const respond = service.factory.createHandlers((c) =>
  c.json(c.var.charge, c.var.created ? 201 : 200)
);

const respondResult = service.factory.createHandlers((c) =>
  c.json(c.var.result)
);

// Cobros únicos (LACRE-1): los crea y consulta el Manager (Lazefore-Manager).
export const charges = new Hono()
  .post(
    "/",
    validateIdempotentHeaders,
    zValidator("json", createCharge),
    service.authorizeAndCreate,
    ...respond,
  )
  .get(
    "/",
    validateHeaders,
    zValidator("query", listCharges),
    service.authorizeAndList,
    ...respondResult,
  )
  .get(
    "/:id/activity",
    validateHeaders,
    validateId,
    service.authorizeAndReadActivity,
    ...respondResult,
  )
  .get(
    "/:id",
    validateHeaders,
    validateId,
    service.authorizeAndRead,
    ...respond,
  );
