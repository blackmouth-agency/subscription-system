import { env } from "cloudflare:workers";
import { afterEach, beforeEach, vi } from "vitest";
import { createApiKeySql } from "../scripts/api-key-sql.ts";
import { wompiChecksum } from "../src/shared/wompi.ts";
import { call, mailbox, newIp } from "./helpers.ts";

// Wompi simulado (nunca se llama al real). El Worker y la prueba comparten
// isolate, así que se reemplaza `fetch` mientras dura cada prueba. Responde
// como el sandbox (docs/wompi.md): `POST /payment_links` → `{ data: { id,
// … } }`, `PATCH /payment_links/<id>` y `GET /transactions` paginado con
// `meta.total_results`. Otro origen va a su servicio simulado
// (`fakeServices`, p. ej. Lazefore en test/lazefore.ts); cualquier otra URL
// falla la prueba.
export type WompiRequest = {
  method: string;
  path: string;
  url: URL;
  authorization: string | null;
  body: Record<string, unknown>;
};

export type Transaction = {
  id: string;
  status: string;
  amount_in_cents: number;
  currency: string;
  payment_link_id: string | null;
  reference: string;
  payment_method_type: string;
  created_at: string;
};

// Servicios simulados además de Wompi, por origen.
export const fakeServices = new Map<
  string,
  (request: Request) => Promise<Response>
>();

export function useFakeWompi() {
  const wompi = {
    requests: [] as WompiRequest[],
    // Lo que devuelve `GET /transactions`.
    transactions: [] as Transaction[],
    // Wompi responde con error (422) a todo.
    fail: false,
    // Espera antes de responder (crear un enlace tarda).
    delayMs: 0,
    created: () => wompi.requests.filter((r) => r.method === "POST"),
    deactivated: () => wompi.requests.filter((r) => r.method === "PATCH"),
    listed: () => wompi.requests.filter((r) => r.method === "GET"),
  };

  beforeEach(() => {
    Object.assign(wompi, {
      requests: [],
      transactions: [],
      fail: false,
      delayMs: 0,
    });
    const api = new URL(env.WOMPI_API_URL);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin !== api.origin) {
        const fake = fakeServices.get(url.origin);
        if (fake) return fake(request);
        throw new Error(`Llamada inesperada: ${request.url}`);
      }
      const text = await request.text();
      wompi.requests.push({
        method: request.method,
        path: url.pathname.slice(api.pathname.length),
        url,
        authorization: request.headers.get("authorization"),
        body: text ? JSON.parse(text) : {},
      });
      if (wompi.delayMs) await sleep(wompi.delayMs);
      if (wompi.fail) {
        return Response.json(
          { error: { type: "INPUT_VALIDATION_ERROR" } },
          { status: 422 },
        );
      }
      if (request.method === "POST") {
        const id = `test_${crypto.randomUUID().slice(0, 8)}`;
        return Response.json({ data: { id, ...JSON.parse(text) } });
      }
      if (request.method === "GET") {
        const page = Number(url.searchParams.get("page"));
        const size = Number(url.searchParams.get("page_size"));
        return Response.json({
          data: wompi.transactions.slice((page - 1) * size, page * size),
          meta: { page, page_size: size, total_results: wompi.transactions.length },
        });
      }
      return Response.json({ data: JSON.parse(text) });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  return wompi;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Transacción de Wompi sobre el enlace `linkId`, como las del sandbox.
export const transaction = (
  linkId: string | null,
  amount: number,
  overrides: Partial<Transaction> = {},
): Transaction => ({
  id: `${Math.floor(Math.random() * 1e6)}-${Date.now()}-${
    crypto.randomUUID().slice(0, 5)
  }`,
  status: "APPROVED",
  amount_in_cents: amount * 100,
  currency: "COP",
  payment_link_id: linkId,
  reference: `${linkId}_${Date.now()}_x`,
  payment_method_type: "CARD",
  created_at: new Date().toISOString(),
  ...overrides,
});

// Evento `transaction.updated` firmado con `key` (por defecto, el secreto de
// eventos de las pruebas, vitest.config.ts).
export async function signedEvent(tx: Transaction, key?: string) {
  const event = {
    event: "transaction.updated",
    data: { transaction: tx },
    environment: "test",
    signature: {
      properties: [
        "transaction.id",
        "transaction.status",
        "transaction.amount_in_cents",
      ],
      checksum: "",
    },
    timestamp: Math.floor(Date.now() / 1000),
    sent_at: new Date().toISOString(),
  };
  event.signature.checksum = await wompiChecksum(
    event,
    key ?? env.WOMPI_EVENTS_SECRET,
  );
  return event;
}

// Cobro pending de $amount creado por Lazefore, con su enlace vigente.
// `renew()` repite la solicitud (misma clave) y devuelve el enlace que
// queda vigente, como Lazefore tras un rechazo o una anulación.
export async function newCharge(amount = 1500) {
  const { key, sql } = await createApiKeySql({ name: "Lazefore pruebas" });
  await env.DB.exec(sql);
  const idempotencyKey = crypto.randomUUID();
  const body = {
    source: "lazefore",
    external_order_id: `pedido-${crypto.randomUUID()}`,
    concept: "Sello",
    amount,
    client: {
      name: "Ana",
      email: `c-${crypto.randomUUID()}@test.local`,
      type: "natural",
    },
  };
  const request = async () => {
    const res = await call(mailbox(), "/api/charges", {
      ip: newIp(),
      headers: { "x-api-key": key, "idempotency-key": idempotencyKey },
      json: body,
    });
    return res.json<{ id: string; link: { url: string } }>();
  };
  const charge = await request();
  const linkId = charge.link.url.split("/").pop()!;
  return {
    id: charge.id,
    orderId: body.external_order_id,
    linkId,
    amount,
    tx: (overrides: Partial<Transaction> = {}) =>
      transaction(linkId, amount, overrides),
    renew: async () => (await request()).link.url.split("/").pop()!,
  };
}
