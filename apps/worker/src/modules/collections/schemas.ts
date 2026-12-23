import { z } from "zod";

const filters = {
  client_id: z.uuid().optional(),
  product_id: z.uuid().optional(),
  status: z.enum(["paid", "pending", "overdue"]).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(10),
};

export const listCollections = z
  .object({
    ...filters,
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ["from"] });

export const mapCollections = z.object(filters);

export type Filters = z.infer<typeof listCollections>;
