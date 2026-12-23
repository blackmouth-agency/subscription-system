import { env } from "cloudflare:workers";
import { afterEach, beforeEach } from "vitest";
import { fakeServices } from "./wompi.ts";

// Lazefore simulado (nunca se llama al real): recibe los avisos de pago en
// `LAZEFORE_EVENTS_URL` (vitest.config.ts) y responde `status`, como el
// Lazefore simulado de charge-notifications.test.ts (Deno). Con `down`, la
// conexión falla. Va junto con `useFakeWompi`, que reemplaza `fetch`.
export type Delivery = {
  path: string;
  signature: string | null;
  contentType: string | null;
  raw: string;
  body: {
    id: string;
    type: string;
    created_at: string;
    data: Record<string, unknown> & { external_order_id: string };
  };
};

export function useFakeLazefore() {
  const lazefore = {
    deliveries: [] as Delivery[],
    status: 200,
    down: false,
    // Avisos de un pedido.
    of: (orderId: string) =>
      lazefore.deliveries.filter(
        (d) => d.body.data.external_order_id === orderId,
      ),
  };
  const url = new URL(env.LAZEFORE_EVENTS_URL);

  beforeEach(() => {
    Object.assign(lazefore, { deliveries: [], status: 200, down: false });
    fakeServices.set(url.origin, async (request) => {
      if (lazefore.down) throw new TypeError("Network connection lost.");
      const raw = await request.text();
      lazefore.deliveries.push({
        path: new URL(request.url).pathname,
        signature: request.headers.get("x-economia-signature"),
        contentType: request.headers.get("content-type"),
        raw,
        body: JSON.parse(raw),
      });
      return Response.json(
        { received: true },
        { status: lazefore.status },
      );
    });
  });

  afterEach(() => {
    fakeServices.delete(url.origin);
  });

  return lazefore;
}

// HMAC-SHA256 en hex, calculado aparte del Worker para comprobar la firma.
export async function hmacHex(secret: string, message: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message),
  );
  return [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
