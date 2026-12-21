import { z } from "zod";
import {
  clientTypes,
  contactEmail,
  contactFields,
} from "../../shared/schemas.ts";

// El Cliente del cobro: se busca por correo y se crea si no existe
// (LACRE-11). create_charge lo valida otra vez en SQL, porque se puede llamar
// por PostgREST sin pasar por la API; las reglas de las dos deben coincidir.
export const chargeClient = z.object({
  name: contactFields.name,
  email: contactEmail,
  type: z.enum(clientTypes),
});
export type ChargeClient = z.infer<typeof chargeClient>;

// A dónde vuelve el cliente al terminar el pago en Wompi (#57). Se guarda
// normalizada (`URL.href`); create_charge revisa el formato y que el origen
// esté permitido para el `source` (charge_redirect_origins).
const redirectUrl = z.string().refine((value) => URL.canParse(value), {
  message: "URL de retorno no permitida",
}).transform((value) => new URL(value).href);

// Wompi no cobra menos de $1.500 y solo en COP.
export const createCharge = z.object({
  source: z.enum(["lazefore"]),
  external_order_id: z.string().trim().min(1).max(100),
  concept: z.string().trim().min(1).max(200),
  amount: z.number().int().min(1500),
  currency: z.literal("COP").default("COP"),
  client: chargeClient,
  redirect_url: redirectUrl.optional(),
});
export type CreateCharge = z.infer<typeof createCharge>;

// Listado del portal admin (LACRE-8).
export const listCharges = z.object({
  status: z.enum(["pending", "paid", "review"]).optional(),
  source: z.enum(["lazefore"]).optional(),
  q: z.string().trim().max(100).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(10),
}).refine((q) => !q.from || !q.to || q.from <= q.to, { path: ["from"] });
export type ListCharges = z.infer<typeof listCharges>;
