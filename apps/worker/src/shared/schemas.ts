import { z } from "zod";

// Correo de contacto válido (no vacío).
export const contactEmail = z.string().trim().max(254).pipe(z.email());

// Campos de contacto comunes a clientes y socios.
export const contactFields = {
  name: z.string().trim().min(1).max(100),
  contact_name: z.string().trim().max(100),
  email: z.union([z.literal(""), contactEmail]),
  phone: z.string().trim().max(30),
};

// Al crear, todo es opcional salvo `name`.
export const contactCreate = {
  name: contactFields.name,
  contact_name: contactFields.contact_name.default(""),
  email: contactFields.email.default(""),
  phone: contactFields.phone.default(""),
};

// Cambios parciales: al menos un campo.
export const updateBody = <T extends z.ZodRawShape>(fields: T) =>
  z.object(fields).partial().refine((body) => Object.keys(body).length > 0);

// Las operaciones con dinero llevan una Idempotency-Key (uuid).
export const idempotencyHeader = z.object({ "idempotency-key": z.uuid() });
