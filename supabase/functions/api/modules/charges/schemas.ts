import { z } from "zod";
import { contactFields } from "../../shared/schemas.ts";

// Wompi no cobra menos de $1.500 y solo en COP. El Cliente se busca por
// correo y se crea si no existe (LACRE-11).
export const createCharge = z.object({
  source: z.enum(["lacre"]),
  external_order_id: z.string().trim().min(1).max(100),
  concept: z.string().trim().min(1).max(200),
  amount: z.number().int().min(1500),
  currency: z.literal("COP").default("COP"),
  client: z.object({
    name: contactFields.name,
    email: z.string().trim().email().max(254),
    type: z.enum(["commercial", "natural"]),
  }),
});

// Listado del portal admin (LACRE-8).
export const listCharges = z.object({
  status: z.enum(["pending", "paid", "review"]).optional(),
  source: z.enum(["lacre"]).optional(),
  q: z.string().trim().max(100).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(10),
}).refine((q) => !q.from || !q.to || q.from <= q.to, { path: ["from"] });
