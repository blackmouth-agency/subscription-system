import { z } from "zod";

// Pedido de Lazefore. Importe en COP enteros.
export const newCharge = z.object({
  externalOrderId: z.string().trim().min(1).max(100),
  concept: z.string().trim().min(1).max(200),
  amount: z.number().int().positive(),
});
