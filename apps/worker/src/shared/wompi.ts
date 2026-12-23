import type { Bindings } from "../env.ts";

// Cliente mínimo del API de Wompi con la llave privada (docs/wompi.md). Las
// pruebas lo apuntan a un Wompi simulado con `WOMPI_API_URL`.
type WompiEnv = Pick<
  Bindings,
  "WOMPI_API_URL" | "WOMPI_PRIVATE_KEY" | "WOMPI_CHECKOUT_URL"
>;

async function call(
  env: WompiEnv,
  method: string,
  path: string,
  body?: unknown,
) {
  if (!env.WOMPI_PRIVATE_KEY) throw new Error("Falta WOMPI_PRIVATE_KEY");
  const res = await fetch(`${env.WOMPI_API_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.WOMPI_PRIVATE_KEY}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Wompi ${method} ${path}: ${res.status} ${text}`);
  }
  return JSON.parse(text) as {
    data: Record<string, unknown>;
    meta?: Record<string, unknown>;
  };
}

// Enlace de uso único, de monto fijo, que vence en `expiresAt`. Con
// `redirectUrl`, Wompi devuelve ahí al cliente al terminar el pago.
export async function createPaymentLink(
  env: WompiEnv,
  link: {
    name: string;
    description: string;
    amountInCents: number;
    currency: string;
    expiresAt: string;
    sku: string;
    redirectUrl: string | null;
  },
) {
  const { data } = await call(env, "POST", "/payment_links", {
    name: link.name,
    description: link.description,
    single_use: true,
    collect_shipping: false,
    currency: link.currency,
    amount_in_cents: link.amountInCents,
    expires_at: link.expiresAt,
    sku: link.sku,
    ...(link.redirectUrl ? { redirect_url: link.redirectUrl } : {}),
  });
  const id = String(data.id);
  const checkout = env.WOMPI_CHECKOUT_URL ?? "https://checkout.wompi.co/l";
  return { id, url: `${checkout}/${id}` };
}

export async function deactivatePaymentLink(env: WompiEnv, id: string) {
  await call(env, "PATCH", `/payment_links/${encodeURIComponent(id)}`, {
    active: false,
  });
}

// Una página de `GET /transactions` entre dos fechas (YYYY-MM-DD, ambas
// incluidas; Wompi ignora la hora). `page_size` máximo: 200.
export async function listTransactions(
  env: WompiEnv,
  query: { fromDate: string; untilDate: string; page: number; pageSize: number },
) {
  const params = new URLSearchParams({
    from_date: query.fromDate,
    until_date: query.untilDate,
    page: String(query.page),
    page_size: String(query.pageSize),
  });
  const { data, meta } = await call(env, "GET", `/transactions?${params}`);
  return {
    transactions: data as unknown as Record<string, unknown>[],
    total: Number(meta?.total_results ?? 0),
  };
}

// Firma de un evento de Wompi: SHA-256 de los valores de
// `signature.properties` (rutas dentro de `data`), el `timestamp` y el
// secreto de eventos, en hexadecimal mayúscula.
type SignedEvent = {
  data: Record<string, unknown>;
  signature: { properties: string[]; checksum: string };
  timestamp: number;
};

const byPath = (data: unknown, path: string) =>
  path.split(".").reduce<unknown>(
    (o, k) => (o as Record<string, unknown> | undefined)?.[k],
    data,
  );

export async function wompiChecksum(event: SignedEvent, secret: string) {
  const raw =
    event.signature.properties.map((p) => byPath(event.data, p)).join("") +
    event.timestamp +
    secret;
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(raw),
  );
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

// Compara en tiempo constante (sobre los SHA-256) para no filtrar cuánto
// coincide la firma.
export async function verifyWompiEvent(event: SignedEvent, secret: string) {
  const digest = async (s: string) =>
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    );
  const [x, y] = await Promise.all([
    digest(await wompiChecksum(event, secret)),
    digest(event.signature.checksum.toUpperCase()),
  ]);
  return x.reduce((diff, byte, i) => diff | (byte ^ y[i]), 0) === 0;
}
