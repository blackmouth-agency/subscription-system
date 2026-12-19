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

const sources = ["lacre"] as const;
type Source = (typeof sources)[number];

// Orígenes a los que Wompi puede devolver al cliente, por `source` (#57):
// CHARGE_REDIRECT_ORIGINS, JSON como {"lacre": ["https://panel.lacre.co"]}.
// Sin la variable no se acepta ninguna URL; mal formada, error 500.
function allowedOrigins(source: Source) {
  const raw = Deno.env.get("CHARGE_REDIRECT_ORIGINS");
  if (!raw) return [];
  const origins = (JSON.parse(raw) as Record<string, string[]>)[source] ?? [];
  return origins.map((o) => new URL(o).origin);
}

const isLocalHost = (host: string) =>
  host === "127.0.0.1" || host === "localhost";

// Solo https (http únicamente en 127.0.0.1/localhost), sin usuario ni clave
// y con un origen permitido para el `source`: evita redirecciones abiertas.
// create_charge revisa otra vez el formato, pero no conoce los orígenes.
export function isAllowedRedirect(source: Source, value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const secure = url.protocol === "https:" ||
    (url.protocol === "http:" && isLocalHost(url.hostname));
  return secure && !url.username && !url.password &&
    allowedOrigins(source).includes(url.origin);
}

// Wompi no cobra menos de $1.500 y solo en COP.
export const createCharge = z.object({
  source: z.enum(sources),
  external_order_id: z.string().trim().min(1).max(100),
  concept: z.string().trim().min(1).max(200),
  amount: z.number().int().min(1500),
  currency: z.literal("COP").default("COP"),
  client: chargeClient,
  // A dónde vuelve el cliente al terminar el pago en Wompi.
  redirect_url: z.string().min(1).max(2000).optional(),
}).refine(
  (c) => !c.redirect_url || isAllowedRedirect(c.source, c.redirect_url),
  { path: ["redirect_url"], message: "URL de retorno no permitida" },
);
export type CreateCharge = z.infer<typeof createCharge>;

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
export type ListCharges = z.infer<typeof listCharges>;
