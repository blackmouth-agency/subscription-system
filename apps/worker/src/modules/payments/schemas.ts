import { z } from "zod";
import { bogotaDate } from "../../shared/dates.ts";

// Las operaciones con dinero llevan una Idempotency-Key (uuid).
export const idempotencyHeader = z.object({ "idempotency-key": z.uuid() });

export const createPayment = z.object({
  amount: z.number().int().positive(),
  // `YYYY-MM-DD` ordena como texto: no puede ser futura (Bogotá).
  paid_at: z.iso.date().refine((d) => d <= bogotaDate()),
  method: z.enum(["transfer", "cash", "other"]),
  reference: z.string().trim().max(200).default(""),
});

export type CreatePayment = z.infer<typeof createPayment>;
