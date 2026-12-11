import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { verifyWompiEvent } from "../../../_shared/wompi-signature.ts";
import { serviceDb } from "../../shared/admin-db.ts";
import { internalError } from "../../shared/errors.ts";
import type { WompiEvent } from "./schemas.ts";

type Received = { duplicate: boolean; charge_id?: string | null };

const factory = createFactory<{ Variables: { result: Received } }>();

// Wompi no envía un JWT: lo que autoriza es la firma con el secreto de
// eventos. Con la firma válida, receive_wompi_event guarda el evento una sola
// vez y lo aplica a su destino en una transacción. Si no se pudo guardar se
// responde 500 para que Wompi lo reintente.
const authorizeAndReceive = factory.createMiddleware(async (c, next) => {
  const event = c.req.valid("json" as never) as WompiEvent;
  const secret = Deno.env.get("WOMPI_EVENTS_SECRET");
  if (!secret) {
    console.error("Falta WOMPI_EVENTS_SECRET");
    throw internalError();
  }
  if (!(await verifyWompiEvent(event, secret))) {
    throw new HTTPException(401, { message: "Firma inválida." });
  }
  const { data, error } = await serviceDb().rpc("receive_wompi_event", {
    p_event: event,
  });
  if (error) {
    console.error(error);
    throw internalError();
  }
  c.set("result", data as Received);
  await next();
});

export const service = { factory, authorizeAndReceive };
