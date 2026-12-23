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

// Rango de la conciliación (YYYY-MM-DD de Bogotá, ambos incluidos). Sin
// fechas se revisan los últimos días (reconcile.ts). Máximo 31 días.
export const reconcileRange = z
  .object({
    from_date: z.iso.date().optional(),
    until_date: z.iso.date().optional(),
  })
  .refine((r) => (r.from_date === undefined) === (r.until_date === undefined))
  .refine(
    (r) =>
      !r.from_date ||
      !r.until_date ||
      (r.from_date <= r.until_date &&
        Date.parse(r.until_date) - Date.parse(r.from_date) <=
          30 * 86_400_000),
  );
export type ReconcileRange = z.infer<typeof reconcileRange>;

// Lo que se usa de cada transacción de `GET /transactions`; el resto se
// guarda tal cual.
export const wompiTransaction = z.looseObject({
  id: z.string().min(1),
  status: z.string().min(1),
  amount_in_cents: z.number().int().nonnegative(),
  currency: z.string().min(1),
  payment_link_id: z.string().nullish(),
  reference: z.string().nullish(),
  payment_method_type: z.string().nullish(),
});
