import { z } from "zod";
import { contactEmail, contactFields } from "../../shared/schemas.ts";

// Las operaciones con dinero llevan una Idempotency-Key (uuid).
export const idempotencyHeader = z.object({ "idempotency-key": z.uuid() });

// El Cliente del cobro: se busca por correo y se crea si no existe.
export const chargeClient = z.object({
  name: contactFields.name,
  email: contactEmail,
  type: z.enum(["commercial", "natural"]),
});

// Solo https, o http en 127.0.0.1/localhost (local), sin usuario ni clave.
// Además, el origen debe estar en `charge_redirect_origins` (service.ts).
const redirectPattern = new RegExp(
  String.raw`^(https://[^/?#@\s\\]+|http://(127\.0\.0\.1|localhost)` +
    String.raw`(:[0-9]+)?)([/?#][^\s\\]*)?$`,
);

// A dónde vuelve el cliente al terminar el pago en Wompi. Se guarda
// normalizada (`URL.href`).
const redirectUrl = z
  .string()
  .refine((value) => URL.canParse(value), "URL de retorno no permitida")
  .transform((value) => new URL(value).href)
  .refine(
    (href) => href.length <= 2000 && redirectPattern.test(href),
    "URL de retorno no permitida",
  );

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

// Listado del portal admin.
export const listCharges = z
  .object({
    status: z.enum(["pending", "paid", "review"]).optional(),
    source: z.enum(["lazefore"]).optional(),
    q: z.string().trim().max(100).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    page: z.coerce.number().int().min(1).default(1),
    size: z.coerce.number().int().min(1).max(100).default(10),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ["from"] });
export type ListCharges = z.infer<typeof listCharges>;
