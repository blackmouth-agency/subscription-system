// Cobros únicos en el portal admin (LACRE-8): listado y detalle. Los datos se
// siembran por la conexión directa; cada prueba usa un prefijo propio en el
// pedido y filtra por él, así no ve los cobros de otras pruebas.
import { assertEquals } from "@std/assert";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import app from "../api/index.ts";

const apiUrl = Deno.env.get("API_URL")!;
const publishableKey = Deno.env.get("PUBLISHABLE_KEY")!;
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(apiUrl, Deno.env.get("SECRET_KEY")!, noSession);

Deno.env.set("SUPABASE_URL", apiUrl);

async function withSql<T>(fn: (sql: postgres.Sql) => Promise<T>) {
  const sql = postgres(Deno.env.get("DB_URL")!, { onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

async function signInNewUser(role?: "managers" | "admins") {
  const email = `charges-admin-${crypto.randomUUID()}@test.local`;
  const password = "clave-de-prueba-123";
  const { data: created } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (role) {
    await withSql((sql) =>
      sql`insert into public.${sql(role)} (user_id)
        values (${created.user!.id})`
    );
  }
  const client = createClient(apiUrl, publishableKey, noSession);
  const { data } = await client.auth.signInWithPassword({ email, password });
  return data.session!.access_token;
}

type Seed = {
  order: string;
  concept?: string;
  amount?: number;
  status?: "pending" | "paid" | "review";
  review_reason?: string;
  created_at?: string;
};

const seedCharge = (s: Seed) =>
  withSql(async (sql) => {
    const [row] = await sql`insert into public.charges (source,
        external_order_id, concept, amount, status, review_reason, created_at)
      values ('lazefore', ${s.order}, ${s.concept ?? "Sello"},
        ${s.amount ?? 1500}, ${s.status ?? "pending"},
        ${s.review_reason ?? null}, ${s.created_at ?? new Date().toISOString()})
      returning id`;
    return row.id as string;
  });

function list(token: string | null, query: Record<string, string> = {}) {
  const headers: Record<string, string> = { apikey: publishableKey };
  if (token) headers.authorization = `Bearer ${token}`;
  return app.request(`/api/charges?${new URLSearchParams(query)}`, {
    headers,
  });
}

function activity(token: string, id: string) {
  return app.request(`/api/charges/${id}/activity`, {
    headers: { apikey: publishableKey, authorization: `Bearer ${token}` },
  });
}

const seedLink = (
  chargeId: string,
  { status, expiresAt, createdAt }: {
    status: "active" | "inactive";
    expiresAt: string;
    createdAt: string;
  },
) =>
  withSql(async (sql) => {
    const wompiId = `test_${crypto.randomUUID().slice(0, 8)}`;
    const [row] = await sql`insert into public.charge_links (charge_id,
        wompi_link_id, url, amount, currency, expires_at, status, created_at)
      values (${chargeId}, ${wompiId}, ${`https://checkout.wompi.co/l/${wompiId}`},
        1500, 'COP', ${expiresAt}, ${status}, ${createdAt})
      returning id, url`;
    return row as { id: string; url: string };
  });

// `createdAt` es cuándo se registró; `wompiCreatedAt`, cuándo ocurrió en
// Wompi (por defecto, el mismo instante).
const seedAttempt = (
  chargeId: string,
  linkId: string,
  status: string,
  createdAt: string,
  wompiCreatedAt = createdAt,
) =>
  withSql(async (sql) => {
    const tx = `tx-${crypto.randomUUID()}`;
    await sql`insert into public.charge_attempts (charge_id, charge_link_id,
        wompi_transaction_id, status, amount_in_cents, currency,
        payment_method_type, created_at, wompi_created_at)
      values (${chargeId}, ${linkId}, ${tx}, ${status}, 150000, 'COP', 'CARD',
        ${createdAt}, ${wompiCreatedAt})`;
    return tx;
  });

Deno.test("admin: ve los enlaces y los intentos de un cobro", async () => {
  const token = await signInNewUser("admins");
  const id = await seedCharge({ order: `adm-${crypto.randomUUID()}` });
  const hour = 3600_000;
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
  // El primer enlace venció sin pago; el segundo sigue vigente.
  const expired = await seedLink(id, {
    status: "inactive",
    createdAt: iso(-4 * hour),
    expiresAt: iso(-2 * hour),
  });
  const current = await seedLink(id, {
    status: "active",
    createdAt: iso(-hour),
    expiresAt: iso(hour),
  });
  const declined = await seedAttempt(id, current.id, "DECLINED", iso(-50_000));
  const approved = await seedAttempt(id, current.id, "APPROVED", iso(-10_000));

  const res = await activity(token, id);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(
    body.links.map((l: { id: string; url: string; state: string }) => [
      l.id,
      l.url,
      l.state,
    ]),
    [[expired.id, expired.url, "expired"], [
      current.id,
      current.url,
      "current",
    ]],
  );
  assertEquals(
    body.attempts.map((a: Record<string, unknown>) => [
      a.wompi_transaction_id,
      a.status,
      a.amount,
      a.currency,
      a.link_id,
    ]),
    [
      [declined, "DECLINED", 1500, "COP", current.id],
      [approved, "APPROVED", 1500, "COP", current.id],
    ],
  );
});

Deno.test("admin: ordena los intentos por la hora de Wompi", async () => {
  const token = await signInNewUser("admins");
  const id = await seedCharge({ order: `adm-${crypto.randomUUID()}` });
  const min = 60_000;
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
  const link = await seedLink(id, {
    status: "active",
    createdAt: iso(-30 * min),
    expiresAt: iso(60 * min),
  });
  // La conciliación registró primero la aprobación, aunque en Wompi el
  // rechazo ocurrió antes.
  const approved = await seedAttempt(
    id,
    link.id,
    "APPROVED",
    iso(-2 * min),
    iso(-5 * min),
  );
  const declined = await seedAttempt(
    id,
    link.id,
    "DECLINED",
    iso(-min),
    iso(-10 * min),
  );

  const body = await (await activity(token, id)).json();
  assertEquals(
    body.attempts.map((a: { wompi_transaction_id: string }) =>
      a.wompi_transaction_id
    ),
    [declined, approved],
  );
});

Deno.test("admin: un enlace retirado al pagarse no figura como vencido", async () => {
  const token = await signInNewUser("admins");
  const id = await seedCharge({
    order: `adm-${crypto.randomUUID()}`,
    status: "paid",
  });
  const hour = 3600_000;
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
  // Se pagó y se retiró antes de vencer; hoy ya pasó su hora.
  const paid = await seedLink(id, {
    status: "inactive",
    createdAt: iso(-4 * hour),
    expiresAt: iso(-2 * hour),
  });
  await seedAttempt(id, paid.id, "APPROVED", iso(-3 * hour));

  const body = await (await activity(token, id)).json();
  assertEquals(
    body.links.map((l: { state: string }) => l.state),
    ["inactive"],
  );
});

Deno.test("admin: detalle de un cobro inexistente o sin rol admin", async () => {
  const missing = await activity(
    await signInNewUser("admins"),
    crypto.randomUUID(),
  );
  assertEquals(missing.status, 404);
  assertEquals((await missing.json()).message, "Cobro no encontrado");

  const id = await seedCharge({ order: `adm-${crypto.randomUUID()}` });
  const forbidden = await activity(await signInNewUser("managers"), id);
  assertEquals(forbidden.status, 403);
  await forbidden.body?.cancel();
});

Deno.test("admin: el listado es solo para admins", async () => {
  for (const role of ["managers", undefined] as const) {
    const res = await list(await signInNewUser(role));
    assertEquals(res.status, 403);
    assertEquals((await res.json()).message, "Sin acceso");
  }
  // Sin sesión la validación de headers lo rechaza, como en el resto de la API.
  const anonymous = await list(null);
  assertEquals(anonymous.status, 400);
  await anonymous.body?.cancel();
});

Deno.test("admin: filtra por estado y pagina, más reciente primero", async () => {
  const token = await signInNewUser("admins");
  const prefix = `adm-${crypto.randomUUID().slice(0, 8)}`;
  const at = (day: number) => `2026-12-0${day}T12:00:00Z`;
  await seedCharge({ order: `${prefix}-a`, created_at: at(1) });
  await seedCharge({ order: `${prefix}-b`, created_at: at(2), status: "paid" });
  await seedCharge({ order: `${prefix}-c`, created_at: at(3) });
  const orders = async (query: Record<string, string>) => {
    const body = await (await list(token, { q: prefix, ...query })).json();
    return {
      total: body.total,
      orders: body.rows.map((
        r: Seed & {
          external_order_id: string;
        },
      ) => r.external_order_id),
    };
  };

  assertEquals(await orders({}), {
    total: 3,
    orders: [`${prefix}-c`, `${prefix}-b`, `${prefix}-a`],
  });
  assertEquals(await orders({ status: "pending" }), {
    total: 2,
    orders: [`${prefix}-c`, `${prefix}-a`],
  });
  assertEquals(await orders({ size: "2", page: "2" }), {
    total: 3,
    orders: [`${prefix}-a`],
  });
  const invalid = await list(token, { status: "overdue" });
  assertEquals(invalid.status, 400);
  await invalid.body?.cancel();
});

Deno.test("admin: filtra por origen y por fecha de creación en Bogotá", async () => {
  const token = await signInNewUser("admins");
  const prefix = `adm-${crypto.randomUUID().slice(0, 8)}`;
  await seedCharge({
    order: `${prefix}-1`,
    created_at: "2026-12-01T12:00:00Z",
  });
  // 22:00 del 2 de diciembre en Bogotá, aunque en UTC ya sea el 3.
  await seedCharge({
    order: `${prefix}-2`,
    created_at: "2026-12-03T03:00:00Z",
  });
  await seedCharge({
    order: `${prefix}-3`,
    created_at: "2026-12-03T12:00:00Z",
  });
  const orders = async (query: Record<string, string>) => {
    const body = await (await list(token, { q: prefix, ...query })).json();
    return body.rows.map((r: { external_order_id: string }) =>
      r.external_order_id
    );
  };

  assertEquals(await orders({ from: "2026-12-02", to: "2026-12-02" }), [
    `${prefix}-2`,
  ]);
  assertEquals(await orders({ from: "2026-12-02" }), [
    `${prefix}-3`,
    `${prefix}-2`,
  ]);
  assertEquals((await orders({ source: "lazefore" })).length, 3);
  const invalid: Record<string, string>[] = [
    { source: "otro" },
    { from: "2026-12-03", to: "2026-12-01" },
  ];
  for (const bad of invalid) {
    const res = await list(token, bad);
    assertEquals(res.status, 400);
    await res.body?.cancel();
  }
});

Deno.test("admin: busca por concepto sin importar mayúsculas ni acentos", async () => {
  const token = await signInNewUser("admins");
  const word = `Lacré-${crypto.randomUUID().slice(0, 8)}`;
  const id = await seedCharge({
    order: `adm-${crypto.randomUUID()}`,
    concept: `Sello ${word} dorado`,
  });
  await seedCharge({ order: `adm-${crypto.randomUUID()}`, concept: "Otro" });

  const query = word.toUpperCase().replace("É", "E");
  const body = await (await list(token, { q: query })).json();
  assertEquals(body.rows.map((r: { id: string }) => r.id), [id]);
});

Deno.test("admin: suma los cobros del filtro por estado", async () => {
  const token = await signInNewUser("admins");
  const prefix = `adm-${crypto.randomUUID().slice(0, 8)}`;
  await seedCharge({ order: `${prefix}-1`, amount: 3000, status: "paid" });
  await seedCharge({ order: `${prefix}-2`, amount: 1500 });
  await seedCharge({ order: `${prefix}-3`, amount: 1500 });
  await seedCharge({
    order: `${prefix}-4`,
    amount: 6000,
    status: "review",
    review_reason: "amount_mismatch",
  });

  // Los totales cubren todo el filtro, no solo la página.
  const body = await (await list(token, { q: prefix, size: "1" })).json();
  assertEquals(body.any, true);
  assertEquals(body.totals, [
    { status: "paid", amount: 3000, count: 1, percent: 25 },
    { status: "pending", amount: 3000, count: 2, percent: 25 },
    { status: "review", amount: 6000, count: 1, percent: 50 },
  ]);

  // Sin resultados: totales en cero, pero `any` sigue diciendo que hay cobros.
  const none = await (await list(token, { q: `${prefix}-nada` })).json();
  assertEquals(none.total, 0);
  assertEquals(none.rows, []);
  assertEquals(none.any, true);
  assertEquals(none.totals, [
    { status: "paid", amount: 0, count: 0, percent: 0 },
    { status: "pending", amount: 0, count: 0, percent: 0 },
    { status: "review", amount: 0, count: 0, percent: 0 },
  ]);
});

Deno.test("admin: lista los cobros únicos con sus datos", async () => {
  const token = await signInNewUser("admins");
  const prefix = `adm-${crypto.randomUUID().slice(0, 8)}`;
  const id = await seedCharge({
    order: `${prefix}-1`,
    concept: "Sello de lacre",
    amount: 25000,
    status: "review",
    review_reason: "double_payment",
  });

  const res = await list(token, { q: prefix });
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.total, 1);
  assertEquals(body.rows.length, 1);
  const row = body.rows[0];
  assertEquals(row.id, id);
  assertEquals(row.source, "lazefore");
  assertEquals(row.external_order_id, `${prefix}-1`);
  assertEquals(row.concept, "Sello de lacre");
  assertEquals(row.amount, 25000);
  assertEquals(row.currency, "COP");
  assertEquals(row.status, "review");
  assertEquals(row.review_reason, "double_payment");
  // Sembrado como los cobros anteriores a LACRE-11: sin Cliente.
  assertEquals(row.client, null);
});
