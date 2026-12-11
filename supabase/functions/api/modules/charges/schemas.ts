import { z } from "zod";
// Wompi no cobra menos de $1.500 y solo en COP.
export const createCharge = z.object({
  source: z.enum(["lacre"]),
  external_order_id: z.string().trim().min(1).max(100),
  concept: z.string().trim().min(1).max(200),
  amount: z.number().int().min(1500),
  currency: z.literal("COP").default("COP"),
});
