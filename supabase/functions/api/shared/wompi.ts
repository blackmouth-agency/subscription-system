// Cliente mínimo del API de Wompi (llave privada). Las variables se leen en
// cada llamada para que las pruebas puedan apuntar a un Wompi simulado.
const config = () => {
  const privateKey = Deno.env.get("WOMPI_PRIVATE_KEY");
  if (!privateKey) throw new Error("Falta WOMPI_PRIVATE_KEY");
  return {
    privateKey,
    apiUrl: Deno.env.get("WOMPI_API_URL") ?? "https://sandbox.wompi.co/v1",
    checkoutUrl: Deno.env.get("WOMPI_CHECKOUT_URL") ??
      "https://checkout.wompi.co/l",
  };
};

async function call(method: string, path: string, body?: unknown) {
  const { privateKey, apiUrl } = config();
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${privateKey}`,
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

// Enlace de uso único, de monto fijo en COP, que vence en `expiresAt`. Con
// `redirectUrl`, Wompi devuelve ahí al cliente al terminar el pago.
export async function createPaymentLink(link: {
  name: string;
  description: string;
  amountInCents: number;
  currency: string;
  expiresAt: string;
  sku: string;
  redirectUrl?: string | null;
}) {
  const { data } = await call("POST", "/payment_links", {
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
  return { id, url: `${config().checkoutUrl}/${id}` };
}

export async function deactivatePaymentLink(id: string) {
  await call("PATCH", `/payment_links/${encodeURIComponent(id)}`, {
    active: false,
  });
}

// Una página de GET /transactions entre dos fechas (YYYY-MM-DD, ambas
// incluidas; Wompi ignora la hora). page_size máximo: 200.
export async function listTransactions(query: {
  fromDate: string;
  untilDate: string;
  page: number;
  pageSize: number;
}) {
  const params = new URLSearchParams({
    from_date: query.fromDate,
    until_date: query.untilDate,
    page: String(query.page),
    page_size: String(query.pageSize),
  });
  const { data, meta } = await call("GET", `/transactions?${params}`);
  return {
    transactions: data as unknown as Record<string, unknown>[],
    total: Number(meta?.total_results ?? 0),
  };
}
