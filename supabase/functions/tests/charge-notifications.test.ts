// Aviso de pago a Lazefore (lazefore#14). La API corre en este proceso y envía los
// avisos a un Lazefore simulado; la base es la local. Los avisos que dejan otras
// pruebas también se despachan aquí: cada prueba mira solo los de su cobro.
import { assert, assertEquals, assertMatch } from "@std/assert";
import postgres from "postgres";
import app from "../api/index.ts";
import { wompiChecksum } from "../_shared/wompi-signature.ts";

const dispatchSecret = "secreto_del_despacho_simulado";
const lazeforeSecret = "secreto_de_lazefore_simulado";
const wompiSecret = "test_events_simulado";
Deno.env.set("SUPABASE_URL", Deno.env.get("API_URL")!);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", Deno.env.get("SERVICE_ROLE_KEY")!);
Deno.env.set("WOMPI_EVENTS_SECRET", wompiSecret);
Deno.env.set("CHARGE_NOTIFICATIONS_SECRET", dispatchSecret);
Deno.env.set("LAZEFORE_EVENTS_SECRET", lazeforeSecret);

async function withSql<T>(fn: (sql: postgres.Sql) => Promise<T>) {
  const sql = postgres(Deno.env.get("DB_URL")!, { onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

type Delivery = {
  path: string;
  signature: string | null;
  raw: string;
  body: {
    id: string;
    type: string;
    data: { external_order_id: string; amount: number };
  };
};

// Lazefore simulado: guarda lo que recibe y responde con `status`.
async function withLazefore(
  fn: (deliveries: Delivery[], respond: (status: number) => void) => Promise<
    void
  >,
) {
  const deliveries: Delivery[] = [];
  let status = 200;
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    async (req) => {
      const raw = await req.text();
      deliveries.push({
        path: new URL(req.url).pathname,
        signature: req.headers.get("x-economia-signature"),
        raw,
        body: JSON.parse(raw),
      });
      return Response.json({ received: true }, { status });
    },
  );
  Deno.env.set(
    "LAZEFORE_EVENTS_URL",
    `http://127.0.0.1:${server.addr.port}/functions/v1/api/payments/events`,
  );
  try {
    await fn(deliveries, (s) => status = s);
  } finally {
    await server.shutdown();
  }
}

// Cobro de Lazefore pending con un enlace vigente, como lo deja LACRE-5.
function newCharge(amount = 1500) {
  return withSql(async (sql) => {
    const orderId = `pedido-${crypto.randomUUID()}`;
    const [charge] = await sql`insert into public.charges (source,
        external_order_id, concept, amount)
      values ('lazefore', ${orderId}, 'Invitación', ${amount})
      returning id`;
    const linkId = `test_${crypto.randomUUID().slice(0, 8)}`;
    await sql`insert into public.charge_links (charge_id, wompi_link_id, url,
        amount, currency, expires_at, status)
      values (${charge.id}, ${linkId},
        ${`https://checkout.wompi.co/l/${linkId}`}, ${amount}, 'COP',
        now() + interval '2 hours', 'active')`;
    return { id: charge.id as string, orderId, linkId, amount };
  });
}

// Wompi aprueba el pago del enlace (webhook firmado de LACRE-6).
async function approve(charge: { linkId: string; amount: number }) {
  const event = {
    event: "transaction.updated",
    data: {
      transaction: {
        id: `tx-${crypto.randomUUID()}`,
        status: "APPROVED",
        amount_in_cents: charge.amount * 100,
        currency: "COP",
        payment_link_id: charge.linkId,
        reference: "ref",
        payment_method_type: "CARD",
      },
    },
    signature: {
      properties: ["transaction.id", "transaction.status"],
      checksum: "",
    },
    timestamp: Math.floor(Date.now() / 1000),
  };
  event.signature.checksum = await wompiChecksum(event, wompiSecret);
  const res = await app.request("/api/wompi/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(event),
  });
  assertEquals(res.status, 200);
  await res.body?.cancel();
}

function dispatch(secret: string | null = dispatchSecret) {
  return app.request("/api/charge-notifications/dispatch", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret ? { "x-dispatch-secret": secret } : {}),
    },
    body: "{}",
  });
}

async function dispatchNow() {
  const res = await dispatch();
  assertEquals(res.status, 200);
  return await res.json();
}

const notificationOf = (chargeId: string) =>
  withSql(async (sql) => {
    const [row] = await sql`select id, attempts, last_error, delivered_at,
        failed_at, next_attempt_at
      from public.charge_notifications where charge_id = ${chargeId}`;
    return row;
  });

const makeDue = (chargeId: string) =>
  withSql((sql) =>
    sql`update public.charge_notifications set next_attempt_at = now()
      where charge_id = ${chargeId}`
  );

const forOrder = (deliveries: Delivery[], orderId: string) =>
  deliveries.filter((d) => d.body.data.external_order_id === orderId);

async function hmacHex(secret: string, message: string) {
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
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("sin el secreto del despacho no se envía nada", async () => {
  const charge = await newCharge();
  await approve(charge);
  await withLazefore(async (deliveries) => {
    const missing = await dispatch(null);
    assertEquals(missing.status, 400);
    await missing.body?.cancel();
    const wrong = await dispatch("otro");
    assertEquals(wrong.status, 401);
    await wrong.body?.cancel();
    assertEquals(deliveries.length, 0);
  });
  assertEquals((await notificationOf(charge.id)).attempts, 0);
});

Deno.test("el pago aprobado llega a Lazefore firmado, una sola vez", async () => {
  const charge = await newCharge(250_000);
  await approve(charge);
  await withLazefore(async (deliveries) => {
    const summary = await dispatchNow();
    assert(summary.delivered >= 1);
    const [delivery] = forOrder(deliveries, charge.orderId);
    assertEquals(delivery.path, "/functions/v1/api/payments/events");
    assertEquals(delivery.body.type, "charge.paid");
    assertEquals(delivery.body.data.amount, 250_000);
    assertEquals(delivery.body.id, (await notificationOf(charge.id)).id);

    // t=<segundos>,v1=<HMAC-SHA256 hex de "<t>.<cuerpo>">
    const match = delivery.signature!.match(/^t=(\d+),v1=([0-9a-f]{64})$/);
    assert(match);
    assert(Math.abs(Number(match[1]) - Date.now() / 1000) < 60);
    assertEquals(
      match[2],
      await hmacHex(lazeforeSecret, `${match[1]}.${delivery.raw}`),
    );

    await dispatchNow();
    assertEquals(forOrder(deliveries, charge.orderId).length, 1);
  });
  assert((await notificationOf(charge.id)).delivered_at);
});

Deno.test("si Lazefore no lo recibe, el aviso se reintenta hasta que llegue", async () => {
  const charge = await newCharge();
  await approve(charge);
  await withLazefore(async (deliveries, respond) => {
    respond(500);
    await dispatchNow();
    let row = await notificationOf(charge.id);
    assertEquals([row.attempts, row.last_error, row.delivered_at], [
      1,
      "HTTP 500",
      null,
    ]);

    // Antes de su hora no se reintenta.
    await dispatchNow();
    assertEquals(forOrder(deliveries, charge.orderId).length, 1);

    respond(200);
    await makeDue(charge.id);
    await dispatchNow();
    row = await notificationOf(charge.id);
    assertEquals(row.attempts, 2);
    assert(row.delivered_at);
    const [first, second] = forOrder(deliveries, charge.orderId);
    assertEquals(first.body.id, second.body.id);
  });
});

Deno.test("si Lazefore lo rechaza (404 o 409), el aviso falla y no se reintenta", async () => {
  for (const status of [404, 409]) {
    const charge = await newCharge();
    await approve(charge);
    await withLazefore(async (deliveries, respond) => {
      respond(status);
      const summary = await dispatchNow();
      assert(summary.rejected >= 1);
      const row = await notificationOf(charge.id);
      assertEquals(
        [row.attempts, row.last_error, row.delivered_at, row.next_attempt_at],
        [1, `HTTP ${status}`, null, null],
      );
      assert(row.failed_at);

      // Ni a su hora se vuelve a enviar.
      respond(200);
      await dispatchNow();
      assertEquals(forOrder(deliveries, charge.orderId).length, 1);
      assertEquals((await notificationOf(charge.id)).delivered_at, null);
    });
  }
});

Deno.test("si Lazefore no responde, el error queda para reintentar", async () => {
  const charge = await newCharge();
  await approve(charge);
  // Un puerto sin nadie escuchando.
  const closed = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (closed.addr as Deno.NetAddr).port;
  closed.close();
  Deno.env.set("LAZEFORE_EVENTS_URL", `http://127.0.0.1:${port}/api`);
  await dispatchNow();
  const row = await notificationOf(charge.id);
  assertEquals([row.attempts, row.delivered_at], [1, null]);
  assertMatch(row.last_error, /.+/);
});

Deno.test("sin la configuración de Lazefore no reclama avisos", async () => {
  const charge = await newCharge();
  await approve(charge);
  Deno.env.delete("LAZEFORE_EVENTS_URL");
  const res = await dispatch();
  assertEquals(res.status, 500);
  await res.body?.cancel();
  assertEquals((await notificationOf(charge.id)).attempts, 0);
});
