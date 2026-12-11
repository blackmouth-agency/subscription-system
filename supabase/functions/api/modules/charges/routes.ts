import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import {
  validateHeaders,
  validateId,
  validateIdempotentHeaders,
} from "../../shared/validators.ts";
import { createCharge } from "./schemas.ts";
import { service } from "./service.ts";

// 201 solo si el POST creó el cobro; el GET no fija `created`.
const respond = service.factory.createHandlers((c) =>
  c.json(c.var.charge, c.var.created ? 201 : 200)
);

// Cobros únicos (LACRE-1): los crea y consulta el Manager (Lacre-Manager).
export const charges = new Hono()
  .post(
    "/",
    validateIdempotentHeaders,
    zValidator("json", createCharge),
    service.authorizeAndCreate,
    ...respond,
  )
  .get(
    "/:id",
    validateHeaders,
    validateId,
    service.authorizeAndRead,
    ...respond,
  );
