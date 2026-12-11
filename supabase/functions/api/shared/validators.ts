import { zValidator } from "@hono/zod-validator";
import { authHeaders, idempotencyHeaders, idParam } from "./schemas.ts";

// Validadores (`validate`) que repiten casi todas las rutas.
export const validateHeaders = zValidator("header", authHeaders);
export const validateIdempotentHeaders = zValidator(
  "header",
  idempotencyHeaders,
);
export const validateId = zValidator("param", idParam);
