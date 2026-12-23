import { z } from "zod";

// Evento de Wompi (`transaction.updated`). Se conservan los campos que no se
// listan: la firma puede usar cualquiera de `data` y el evento se guarda
// completo.
export const wompiEvent = z.looseObject({
  event: z.literal("transaction.updated"),
  data: z.looseObject({
    transaction: z.looseObject({
      id: z.string().min(1),
      status: z.enum(["PENDING", "APPROVED", "DECLINED", "VOIDED", "ERROR"]),
      amount_in_cents: z.number().int().nonnegative(),
      currency: z.string().min(1),
      payment_link_id: z.string().nullish(),
      reference: z.string().nullish(),
      payment_method_type: z.string().nullish(),
      created_at: z.unknown().optional(),
    }),
  }),
  signature: z.object({
    properties: z.array(z.string().min(1)).min(1),
    checksum: z.string().min(1),
  }),
  timestamp: z.number().int(),
});
export type WompiEvent = z.infer<typeof wompiEvent>;
