// Cobros únicos (LACRE-5). La API corre en este proceso para apuntarla a un
// Wompi simulado; la base es la local.
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import app from "../api/index.ts";
import { wompiChecksum } from "../_shared/wompi-signature.ts";

const apiUrl = Deno.env.get("API_URL")!;
const publishableKey = Deno.env.get("PUBLISHABLE_KEY")!;
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(apiUrl, Deno.env.get("SECRET_KEY")!, noSession);

Deno.env.set("SUPABASE_URL", apiUrl);
Deno.env.set("WOMPI_PRIVATE_KEY", "prv_test_simulado");
// El webhook de Wompi (LACRE-6), para los rechazos y anulaciones.
const wompiEventsSecret = "test_events_simulado";
Deno.env.set("WOMPI_EVENTS_SECRET", wompiEventsSecret);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", Deno.env.get("SERVICE_ROLE_KEY")!);

async function withSql<T>(fn: (sql: postgres.Sql) => Promise<T>) {
  const sql = postgres(Deno.env.get("DB_URL")!, { onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

async function signInNewUser(role?: "managers" | "admins") {
  const email = `charges-${crypto.randomUUID()}@test.local`;
  const password = "clave-de-prueba-123";
  const { data: created } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (role) {
    // La API no puede dar roles: se insertan con la conexión directa.
    await withSql((sql) =>
      sql`insert into public.${sql(role)} (user_id)
        values (${created.user!.id})`
    );
  }
  const client = createClient(apiUrl, publishableKey, noSession);
  const { data } = await client.auth.signInWithPassword({ email, password });
  return data.session!.access_token;
}

type WompiRequest = {
  method: string;
  path: string;
  body: Record<string, unknown>;
};

// Wompi simulado: guarda lo que recibe y responde como el sandbox.
async function withWompi(
  fn: (requests: WompiRequest[]) => Promise<void>,
  { delayMs = 0, fail = false } = {},
) {
  const requests: WompiRequest[] = [];
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    async (req) => {
      const body = await req.json();
      requests.push({
        method: req.method,
        path: new URL(req.url).pathname,
        body,
      });
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (fail) return Response.json({ error: {} }, { status: 422 });
      if (req.method === "POST") {
        return Response.json({
          data: { id: `test_${crypto.randomUUID().slice(0, 8)}`, ...body },
        });
      }
      return Response.json({ data: body });
    },
  );
  Deno.env.set("WOMPI_API_URL", `http://127.0.0.1:${server.addr.port}`);
  try {
    await fn(requests);
  } finally {
    await server.shutdown();
  }
}

const createdLinks = (requests: WompiRequest[]) =>
  requests.filter((r) => r.method === "POST");

function post(token: string, body: unknown, key?: string) {
  return app.request("/api/charges", {
    method: "POST",
    headers: {
      apikey: publishableKey,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: JSON.stringify(body),
  });
}

function get(token: string, id: string) {
  return app.request(`/api/charges/${id}`, {
    headers: { apikey: publishableKey, authorization: `Bearer ${token}` },
  });
}

const newEmail = () => `cliente-${crypto.randomUUID()}@test.local`;

const order = (overrides: Record<string, unknown> = {}) => ({
  source: "lazefore",
  external_order_id: `pedido-${crypto.randomUUID()}`,
  concept: "Sello personalizado",
  amount: 1500,
  client: { name: "Ana Pérez", email: newEmail(), type: "natural" },
  ...overrides,
});

// Lo que ve el admin en el portal: el cobro en el listado y los Clientes.
async function listedCharge(adminToken: string, orderId: string) {
  const res = await app.request(
    `/api/charges?${new URLSearchParams({ q: orderId })}`,
    {
      headers: {
        apikey: publishableKey,
        authorization: `Bearer ${adminToken}`,
      },
    },
  );
  assertEquals(res.status, 200);
  const { rows } = await res.json();
  assertEquals(rows.length, 1);
  return rows[0];
}

async function clientsWithEmail(adminToken: string, email: string) {
  const res = await app.request("/api/clients", {
    headers: { apikey: publishableKey, authorization: `Bearer ${adminToken}` },
  });
  assertEquals(res.status, 200);
  const rows: Record<string, string>[] = await res.json();
  return rows.filter((c) => c.email.toLowerCase() === email.toLowerCase());
}

const countCharges = (orderId: string) =>
  withSql(async (sql) => {
    const [{ n }] = await sql`select count(*)::int as n from public.charges
      where external_order_id = ${orderId}`;
    return n as number;
  });

const linksOf = (chargeId: string) =>
  withSql((sql) =>
    sql`select status, wompi_link_id, wompi_deactivated_at, expires_at,
        created_at from public.charge_links
      where charge_id = ${chargeId} order by created_at`
  );

Deno.test("crea un cobro pending con un enlace de Wompi y lo consulta", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async (requests) => {
    const body = order();
    const res = await post(token, body, crypto.randomUUID());
    assertEquals(res.status, 201);
    const charge = await res.json();
    assertEquals(charge.status, "pending");
    assertEquals(charge.amount, 1500);
    assertEquals(charge.currency, "COP");
    assert(charge.link.url.startsWith("https://checkout.wompi.co/l/test_"));

    // Enlace de uso único, monto fijo en COP y vence a las dos horas.
    const [link] = createdLinks(requests);
    assertEquals(link.path, "/payment_links");
    assertEquals(link.body.single_use, true);
    assertEquals(link.body.amount_in_cents, 150000);
    assertEquals(link.body.currency, "COP");
    assertEquals(link.body.sku, charge.id);
    const [saved] = await linksOf(charge.id);
    assertEquals(saved.status, "active");
    const created = new Date(saved.created_at).getTime();
    const expires = new Date(saved.expires_at).getTime();
    assert(Math.abs(expires - created - 2 * 3600_000) < 1000);
    assertEquals(
      new Date(link.body.expires_at as string).getTime(),
      expires,
    );

    const read = await get(token, charge.id);
    assertEquals(read.status, 200);
    assertEquals(await read.json(), charge);
  });
});

Deno.test("un cobro con un correo nuevo crea el Cliente y queda ligado a él", async () => {
  const token = await signInNewUser("managers");
  const adminToken = await signInNewUser("admins");
  await withWompi(async () => {
    const email = newEmail();
    const body = order({
      client: { name: "Panadería La Espiga", email, type: "commercial" },
    });
    const res = await post(token, body, crypto.randomUUID());
    assertEquals(res.status, 201);
    await res.body?.cancel();

    const [client] = await clientsWithEmail(adminToken, email);
    assertEquals(
      [client.name, client.email, client.type],
      ["Panadería La Espiga", email, "commercial"],
    );
    const charge = await listedCharge(adminToken, body.external_order_id);
    assertEquals(charge.client, {
      id: client.id,
      name: "Panadería La Espiga",
      email,
      type: "commercial",
    });
  });
});

Deno.test("el Manager ve el Cliente en el detalle del cobro", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async () => {
    const email = newEmail();
    const client = { name: "Panadería La Espiga", email, type: "commercial" };
    const res = await post(token, order({ client }), crypto.randomUUID());
    assertEquals(res.status, 201);
    const charge = await res.json();
    assertEquals(charge.client, client);

    const read = await get(token, charge.id);
    assertEquals(read.status, 200);
    assertEquals((await read.json()).client, client);
  });
});

Deno.test("el mismo correo con otras mayúsculas se liga al mismo Cliente", async () => {
  const token = await signInNewUser("managers");
  const adminToken = await signInNewUser("admins");
  await withWompi(async () => {
    const email = newEmail();
    const first = order({
      client: { name: "Ana Pérez", email, type: "natural" },
    });
    const second = order({
      client: {
        name: "Ana Pérez",
        email: email.toUpperCase(),
        type: "natural",
      },
    });
    for (const body of [first, second]) {
      const res = await post(token, body, crypto.randomUUID());
      assertEquals(res.status, 201);
      await res.body?.cancel();
    }

    const clients = await clientsWithEmail(adminToken, email);
    assertEquals(clients.length, 1);
    for (const body of [first, second]) {
      const charge = await listedCharge(adminToken, body.external_order_id);
      assertEquals(charge.client.id, clients[0].id);
    }
  });
});

Deno.test("un Cliente que ya existe no cambia de nombre ni de tipo", async () => {
  const token = await signInNewUser("managers");
  const adminToken = await signInNewUser("admins");
  await withWompi(async () => {
    const email = newEmail();
    const first = order({
      client: { name: "Panadería La Espiga", email, type: "commercial" },
    });
    const second = order({
      client: { name: "Juan Gómez", email, type: "natural" },
    });
    for (const body of [first, second]) {
      await (await post(token, body, crypto.randomUUID())).body?.cancel();
    }

    const [client] = await clientsWithEmail(adminToken, email);
    assertEquals(
      [client.name, client.type],
      ["Panadería La Espiga", "commercial"],
    );
    const charge = await listedCharge(adminToken, second.external_order_id);
    assertEquals(charge.client.name, "Panadería La Espiga");
  });
});

Deno.test("rechaza importes bajos, otra moneda, sin clave válida o sin Cliente válido", async () => {
  const token = await signInNewUser("managers");
  const adminToken = await signInNewUser("admins");
  const key = () => crypto.randomUUID();
  await withWompi(async (requests) => {
    const cases: [Record<string, unknown>, string | undefined][] = [
      [order({ amount: 1499 }), crypto.randomUUID()],
      [order({ currency: "USD" }), crypto.randomUUID()],
      [order({ amount: 2000.5 }), crypto.randomUUID()],
      [order(), undefined],
      [order(), "no-es-uuid"],
      [order({ client: undefined }), crypto.randomUUID()],
      [order({ client: { email: newEmail(), type: "natural" } }), key()],
      [
        order({ client: { name: " ", email: newEmail(), type: "natural" } }),
        key(),
      ],
      [
        order({ client: { name: "Ana", email: "ana@", type: "natural" } }),
        key(),
      ],
      [
        order({ client: { name: "Ana", email: newEmail(), type: "otro" } }),
        key(),
      ],
    ];
    for (const [body, key] of cases) {
      const res = await post(token, body, key);
      assertEquals(res.status, 400);
      await res.body?.cancel();
      assertEquals(await countCharges(body.external_order_id as string), 0);
      const email = (body.client as { email?: string } | undefined)?.email;
      if (email) {
        assertEquals(await clientsWithEmail(adminToken, email), []);
      }
    }
    assertEquals(requests.length, 0);
  });
});

Deno.test("solo el Manager crea cobros; sin rol no los consulta", async () => {
  const adminToken = await signInNewUser("admins");
  const userToken = await signInNewUser();
  const managerToken = await signInNewUser("managers");
  await withWompi(async () => {
    const body = order();
    for (const token of [adminToken, userToken]) {
      const res = await post(token, body, crypto.randomUUID());
      assertEquals(res.status, 403);
      await res.body?.cancel();
    }
    assertEquals(await countCharges(body.external_order_id), 0);

    const { id } = await (await post(managerToken, body, crypto.randomUUID()))
      .json();
    assertEquals((await get(adminToken, id)).status, 200);
    const denied = await get(userToken, id);
    assertEquals(denied.status, 403);
    await denied.body?.cancel();
    const missing = await get(managerToken, crypto.randomUUID());
    assertEquals(missing.status, 404);
    await missing.body?.cancel();
  });
});

Deno.test("la misma clave devuelve el original; con otros datos, 409", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async (requests) => {
    const key = crypto.randomUUID();
    const body = order();
    const first = await (await post(token, body, key)).json();

    const again = await post(token, body, key);
    assertEquals(again.status, 200);
    assertEquals(await again.json(), first);

    for (
      const changed of [
        { ...body, amount: 2000 },
        { ...body, concept: "Otro" },
        { ...body, external_order_id: `pedido-${crypto.randomUUID()}` },
        { ...body, client: { ...body.client, email: newEmail() } },
        { ...body, client: { ...body.client, name: "Otra" } },
        { ...body, client: { ...body.client, type: "commercial" } },
      ]
    ) {
      const res = await post(token, changed, key);
      assertEquals(res.status, 409);
      assertEquals(
        (await res.json()).message,
        "La clave de idempotencia ya se usó con otros datos",
      );
      if (changed.external_order_id !== body.external_order_id) {
        assertEquals(await countCharges(changed.external_order_id), 0);
      }
    }
    assertEquals(await countCharges(body.external_order_id), 1);
    assertEquals(await (await get(token, first.id)).json(), first);
    assertEquals(createdLinks(requests).length, 1);
  });
});

Deno.test("otra clave para el mismo pedido: mismo cobro o 409", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async (requests) => {
    const body = order();
    const first = await (await post(token, body, crypto.randomUUID())).json();

    const same = await post(token, body, crypto.randomUUID());
    assertEquals(same.status, 200);
    assertEquals((await same.json()).id, first.id);

    for (
      const changed of [
        { ...body, amount: 2000 },
        { ...body, concept: "Otro" },
      ]
    ) {
      // La moneda solo puede ser COP: otra se rechaza antes (400).
      const res = await post(token, changed, crypto.randomUUID());
      assertEquals(res.status, 409);
      assertEquals(
        (await res.json()).message,
        "El pedido ya tiene un cobro con otros datos",
      );
    }
    assertEquals(await (await get(token, first.id)).json(), first);
    assertEquals(await countCharges(body.external_order_id), 1);
    assertEquals(createdLinks(requests).length, 1);
  });
});

Deno.test("dos cobros a la vez con un correo nuevo crean un solo Cliente", async () => {
  const token = await signInNewUser("managers");
  const adminToken = await signInNewUser("admins");
  await withWompi(async () => {
    const email = newEmail();
    const client = { name: "Ana Pérez", email, type: "natural" };
    const responses = await Promise.all(
      [order({ client }), order({ client })].map((body) =>
        post(token, body, crypto.randomUUID())
      ),
    );
    for (const res of responses) {
      assertEquals(res.status, 201);
      await res.body?.cancel();
    }
    assertEquals((await clientsWithEmail(adminToken, email)).length, 1);
  });
});

Deno.test("dos solicitudes a la vez dejan un cobro y un enlace", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async (requests) => {
    const body = order();
    const [a, b] = await Promise.all([
      post(token, body, crypto.randomUUID()),
      post(token, body, crypto.randomUUID()),
    ]);
    const [ca, cb] = [await a.json(), await b.json()];
    assertEquals(ca.id, cb.id);
    assertEquals(ca.link, cb.link);
    assertNotEquals(ca.link, null);
    assertEquals(await countCharges(body.external_order_id), 1);
    assertEquals(createdLinks(requests).length, 1);
    assertEquals((await linksOf(ca.id)).length, 1);
  }, { delayMs: 300 });
});

Deno.test("renueva el enlace vencido de un cobro pending y guarda el historial", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async (requests) => {
    const key = crypto.randomUUID();
    const body = order();
    const first = await (await post(token, body, key)).json();

    // Mientras siga vigente, un reintento no genera otro.
    await (await post(token, body, key)).body?.cancel();
    assertEquals(createdLinks(requests).length, 1);

    await withSql((sql) =>
      sql`update public.charge_links set expires_at = now() - interval '1 minute'
        where charge_id = ${first.id}`
    );
    // El GET no presenta el vencido como utilizable.
    assertEquals((await (await get(token, first.id)).json()).link, null);

    const renewed = await (await post(token, body, key)).json();
    assertNotEquals(renewed.link, null);
    assertNotEquals(renewed.link.url, first.link.url);
    assertEquals(createdLinks(requests).length, 2);

    // El anterior se desactiva en Wompi y ambos quedan en el historial.
    const oldId = first.link.url.split("/").pop();
    const patch = requests.find((r) => r.method === "PATCH")!;
    assertEquals(patch.path, `/payment_links/${oldId}`);
    assertEquals(patch.body, { active: false });
    const links = await linksOf(first.id);
    assertEquals(links.map((l) => l.status), ["inactive", "active"]);
    assertEquals(links[0].wompi_link_id, oldId);
    assertNotEquals(links[0].wompi_deactivated_at, null);
  });
});

Deno.test("no renueva el enlace de un cobro paid o review", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async (requests) => {
    for (const status of ["paid", "review"]) {
      const key = crypto.randomUUID();
      const body = order();
      const { id } = await (await post(token, body, key)).json();
      // El estado lo cambia el webhook (LACRE-6); aquí, la conexión directa.
      await withSql(async (sql) => {
        await sql`update public.charge_links
          set expires_at = now() - interval '1 minute' where charge_id = ${id}`;
        await sql`update public.charges set status = ${status}
          where id = ${id}`;
      });
      const res = await post(token, body, key);
      const charge = await res.json();
      assertEquals(charge.status, status);
      assertEquals(charge.link, null);
    }
    assertEquals(createdLinks(requests).length, 2);
  });
});

// Wompi avisa el resultado de una transacción sobre el enlace `linkUrl`.
async function wompiEvent(
  linkUrl: string,
  transactionId: string,
  status: string,
  amount: number,
) {
  const event = {
    event: "transaction.updated",
    data: {
      transaction: {
        id: transactionId,
        status,
        amount_in_cents: amount * 100,
        currency: "COP",
        payment_link_id: linkUrl.split("/").pop(),
        reference: `${transactionId}_ref`,
        payment_method_type: "CARD",
      },
    },
    signature: {
      properties: ["transaction.id", "transaction.status"],
      checksum: "",
    },
    timestamp: Math.floor(Date.now() / 1000),
  };
  event.signature.checksum = await wompiChecksum(event, wompiEventsSecret);
  const res = await app.request("/api/wompi/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(event),
  });
  assertEquals(res.status, 200);
  await res.body?.cancel();
}

// Lazefore reintenta el pago de un pedido con la misma clave (lazefore#14).
Deno.test("tras un pago rechazado o anulado, la misma clave da un enlace para reintentar", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async (requests) => {
    // DECLINED y ERROR: Wompi sigue aceptando el enlace de un solo uso hasta
    // un pago aprobado, así que se entrega el mismo mientras esté vigente.
    for (const status of ["DECLINED", "ERROR"]) {
      const key = crypto.randomUUID();
      const body = order();
      const first = await (await post(token, body, key)).json();
      await wompiEvent(
        first.link.url,
        `tx-${crypto.randomUUID()}`,
        status,
        1500,
      );

      const res = await post(token, body, key);
      assertEquals(res.status, 200);
      const retry = await res.json();
      assertEquals(retry.status, "pending");
      assertEquals(retry.link.url, first.link.url);
      assert(new Date(retry.link.expires_at).getTime() > Date.now());
    }
    assertEquals(createdLinks(requests).length, 2);

    // VOIDED del pago: el enlace pagado ya no sirve; se crea uno nuevo.
    const key = crypto.randomUUID();
    const body = order();
    const first = await (await post(token, body, key)).json();
    const paid = `tx-${crypto.randomUUID()}`;
    await wompiEvent(first.link.url, paid, "APPROVED", 1500);
    await wompiEvent(first.link.url, paid, "VOIDED", 1500);

    const res = await post(token, body, key);
    assertEquals(res.status, 200);
    const retry = await res.json();
    assertEquals(retry.status, "pending");
    assertNotEquals(retry.link, null);
    assertNotEquals(retry.link.url, first.link.url);
    assertEquals(createdLinks(requests).length, 4);
  });
});

Deno.test("si Wompi falla responde 502 y el reintento crea el enlace", async () => {
  const token = await signInNewUser("managers");
  const key = crypto.randomUUID();
  const body = order();
  await withWompi(async () => {
    const res = await post(token, body, key);
    assertEquals(res.status, 502);
    await res.body?.cancel();
  }, { fail: true });
  await withWompi(async (requests) => {
    const res = await post(token, body, key);
    assertEquals(res.status, 200);
    const charge = await res.json();
    assertNotEquals(charge.link, null);
    assertEquals(createdLinks(requests).length, 1);
    const links = await linksOf(charge.id);
    assertEquals(links.map((l) => l.status), ["failed", "active"]);
  });
});

// Cada prueba permite su propio origen de retorno (#57): solo por SQL.
async function allowOrigin(origin = `https://${crypto.randomUUID()}.test`) {
  await withSql((sql) =>
    sql`insert into public.charge_redirect_origins (source, origin)
      values ('lazefore', ${origin}) on conflict do nothing`
  );
  return origin;
}

Deno.test("pasa la URL de retorno a Wompi y el enlace renovado la conserva", async () => {
  const token = await signInNewUser("managers");
  const origin = await allowOrigin();
  await withWompi(async (requests) => {
    const key = crypto.randomUUID();
    const body = order();
    const redirect_url = `${origin}/reserva/${body.external_order_id}?a=1`;
    const res = await post(token, { ...body, redirect_url }, key);
    assertEquals(res.status, 201);
    const first = await res.json();
    assertEquals(createdLinks(requests)[0].body.redirect_url, redirect_url);

    // Otra clave para el pedido con otra URL: el cobro conserva la suya.
    const other = await post(
      token,
      { ...body, redirect_url: `${origin}/otra` },
      crypto.randomUUID(),
    );
    assertEquals(other.status, 200);
    assertEquals((await other.json()).id, first.id);

    await withSql((sql) =>
      sql`update public.charge_links set expires_at = now() - interval '1 minute'
        where charge_id = ${first.id}`
    );
    const renewed = await post(token, { ...body, redirect_url }, key);
    assertEquals(renewed.status, 200);
    await renewed.body?.cancel();
    const links = createdLinks(requests);
    assertEquals(links.length, 2);
    assertEquals(links[1].body.redirect_url, redirect_url);
  });
});

Deno.test("sin URL de retorno el enlace de Wompi no lleva ninguna", async () => {
  const token = await signInNewUser("managers");
  await withWompi(async (requests) => {
    const res = await post(token, order(), crypto.randomUUID());
    assertEquals(res.status, 201);
    await res.body?.cancel();
    assertEquals("redirect_url" in createdLinks(requests)[0].body, false);
  });
});

Deno.test("acepta http en 127.0.0.1 si es un origen permitido", async () => {
  const token = await signInNewUser("managers");
  const port = 20000 + Math.floor(Math.random() * 40000);
  const origin = await allowOrigin(`http://127.0.0.1:${port}`);
  await withWompi(async (requests) => {
    const redirect_url = `${origin}/ajuste/1`;
    const res = await post(
      token,
      order({ redirect_url }),
      crypto.randomUUID(),
    );
    assertEquals(res.status, 201);
    await res.body?.cancel();
    assertEquals(createdLinks(requests)[0].body.redirect_url, redirect_url);
  });
});

Deno.test("guarda y envía la URL de retorno normalizada", async () => {
  const token = await signInNewUser("managers");
  const origin = await allowOrigin();
  const host = new URL(origin).host;
  await withWompi(async (requests) => {
    const cases = [
      [
        `https://${host.toUpperCase()}:443/reserva/a b`,
        `${origin}/reserva/a%20b`,
      ],
      [`https://${host}\\ajuste\\1`, `${origin}/ajuste/1`],
    ];
    for (const [redirect_url, normalized] of cases) {
      const body = order({ redirect_url });
      const res = await post(token, body, crypto.randomUUID());
      assertEquals(res.status, 201, redirect_url);
      await res.body?.cancel();
      const [{ url }] = await withSql((sql) =>
        sql`select redirect_url as url from public.charges
          where external_order_id = ${body.external_order_id}`
      );
      assertEquals(url, normalized);
    }
    assertEquals(
      createdLinks(requests).map((r) => r.body.redirect_url),
      cases.map(([, normalized]) => normalized),
    );
  });
});

Deno.test("rechaza una URL de retorno fuera de los orígenes permitidos", async () => {
  const token = await signInNewUser("managers");
  const origin = await allowOrigin();
  const host = new URL(origin).host;
  await withWompi(async (requests) => {
    const urls = [
      "https://evil.test/reserva/1",
      `https://${host}.evil.test/reserva/1`,
      `https://${host}@evil.test/reserva/1`,
      `https://user:clave@${host}/reserva/1`,
      `http://${host}/reserva/1`,
      `https://${host}:8443/reserva/1`,
      "http://127.0.0.1:9/reserva/1",
      "http://localhost:9/reserva/1",
      "javascript:alert(1)",
      `//${host}/reserva/1`,
      "/reserva/1",
      "no es una url",
      "",
      `${origin}/${"a".repeat(2000)}`,
    ];
    for (const redirect_url of urls) {
      const body = order({ redirect_url });
      const res = await post(token, body, crypto.randomUUID());
      assertEquals(res.status, 400, redirect_url);
      await res.body?.cancel();
      assertEquals(await countCharges(body.external_order_id), 0);
    }
    assertEquals(requests.length, 0);
  });
});

Deno.test("la misma clave con otra URL de retorno, o sin ella, da 409", async () => {
  const token = await signInNewUser("managers");
  const origin = await allowOrigin();
  await withWompi(async (requests) => {
    const key = crypto.randomUUID();
    const without = order();
    const body = { ...without, redirect_url: `${origin}/reserva/1` };
    const first = await post(token, body, key);
    assertEquals(first.status, 201);
    await first.body?.cancel();

    for (
      const changed of [{ ...body, redirect_url: `${origin}/x` }, without]
    ) {
      const res = await post(token, changed, key);
      assertEquals(res.status, 409);
      assertEquals(
        (await res.json()).message,
        "La clave de idempotencia ya se usó con otros datos",
      );
    }
    const again = await post(token, body, key);
    assertEquals(again.status, 200);
    await again.body?.cancel();
    assertEquals(createdLinks(requests).length, 1);
  });
});
