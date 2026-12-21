// Conciliación de Wompi (LACRE-7). La API corre en este proceso contra un
// Wompi simulado que responde GET /transactions; la base es la local.
import { assert, assertEquals } from "@std/assert";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import app from "../api/index.ts";
import { defaultRange } from "../api/modules/wompi/service.ts";

const apiUrl = Deno.env.get("API_URL")!;
const publishableKey = Deno.env.get("PUBLISHABLE_KEY")!;
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(apiUrl, Deno.env.get("SECRET_KEY")!, noSession);
const cronSecret = "secreto_de_la_tarea_simulado";

Deno.env.set("SUPABASE_URL", apiUrl);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", Deno.env.get("SERVICE_ROLE_KEY")!);
Deno.env.set("WOMPI_PRIVATE_KEY", "prv_test_simulado");
Deno.env.set("WOMPI_RECONCILE_SECRET", cronSecret);

async function withSql<T>(fn: (sql: postgres.Sql) => Promise<T>) {
  const sql = postgres(Deno.env.get("DB_URL")!, { onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

async function signInNewUser(role?: "managers" | "admins") {
  const email = `reconcile-${crypto.randomUUID()}@test.local`;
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

type Transaction = {
  id: string;
  status: string;
  amount_in_cents: number;
  currency: string;
  payment_link_id: string | null;
  reference: string;
  payment_method_type: string;
  created_at: string;
};

type Request = { url: URL; authorization: string | null };

// Wompi simulado: GET /transactions pagina `transactions` como el sandbox.
async function withWompi(
  transactions: Transaction[],
  fn: (requests: Request[]) => Promise<void>,
  { fail = false } = {},
) {
  const requests: Request[] = [];
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) => {
      const url = new URL(req.url);
      requests.push({ url, authorization: req.headers.get("authorization") });
      if (fail) return Response.json({ error: {} }, { status: 500 });
      const page = Number(url.searchParams.get("page"));
      const size = Number(url.searchParams.get("page_size"));
      return Response.json({
        data: transactions.slice((page - 1) * size, page * size),
        meta: { page, page_size: size, total_results: transactions.length },
      });
    },
  );
  Deno.env.set("WOMPI_API_URL", `http://127.0.0.1:${server.addr.port}`);
  try {
    await fn(requests);
  } finally {
    await server.shutdown();
  }
}

// Cobro pending de $amount con un enlace vigente, como lo deja LACRE-5.
function newCharge(amount = 1500) {
  return withSql(async (sql) => {
    const [charge] = await sql`insert into public.charges (source,
        external_order_id, concept, amount)
      values ('lazefore', ${`pedido-${crypto.randomUUID()}`}, 'Sello', ${amount})
      returning id`;
    const linkId = `test_${crypto.randomUUID().slice(0, 8)}`;
    await sql`insert into public.charge_links (charge_id, wompi_link_id, url,
        amount, currency, expires_at, status)
      values (${charge.id}, ${linkId},
        ${`https://checkout.wompi.co/l/${linkId}`}, ${amount}, 'COP',
        now() + interval '2 hours', 'active')`;
    return { id: charge.id as string, linkId, amount };
  });
}

const transaction = (
  charge: { linkId: string; amount: number },
  overrides: Partial<Transaction> = {},
): Transaction => ({
  id: `${Math.floor(Math.random() * 1e6)}-${Date.now()}-${
    crypto.randomUUID().slice(0, 5)
  }`,
  status: "APPROVED",
  amount_in_cents: charge.amount * 100,
  currency: "COP",
  payment_link_id: charge.linkId,
  reference: `${charge.linkId}_${Date.now()}_x`,
  payment_method_type: "CARD",
  created_at: new Date().toISOString(),
  ...overrides,
});

// El webhook ya registró la transacción (LACRE-6).
const receivedByWebhook = (tx: Transaction) =>
  withSql((sql) =>
    sql`select public.receive_wompi_event(${
      sql.json({ event: "transaction.updated", data: { transaction: tx } })
    })`
  );

const chargeOf = (id: string) =>
  withSql(async (sql) => {
    const [row] = await sql`select status, review_reason, paid_attempt_id
      from public.charges where id = ${id}`;
    return row;
  });

// En el orden en que ocurrieron en Wompi: la conciliación las registra en
// paralelo, así que el orden de registro no sirve.
const attemptsOf = (chargeId: string) =>
  withSql((sql) =>
    sql`select wompi_transaction_id, status, wompi_created_at
      from public.charge_attempts
      where charge_id = ${chargeId} order by wompi_created_at`
  );

const eventsOf = (transactionId: string) =>
  withSql((sql) =>
    sql`select status, origin, charge_id, payload from public.wompi_events
      where transaction_id = ${transactionId} order by received_at`
  );

function reconcileNow(token: string, body: unknown = {}) {
  return app.request("/api/wompi/reconcile", {
    method: "POST",
    headers: {
      apikey: publishableKey,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function reconcileScheduled(secret?: string) {
  return app.request("/api/wompi/reconcile/scheduled", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret ? { "x-reconcile-secret": secret } : {}),
    },
    body: "{}",
  });
}

async function statusOf(res: Response | Promise<Response>) {
  const r = await res;
  await r.body?.cancel();
  return r.status;
}

// Un admin para todas las pruebas, creado en la primera que lo pide.
let adminSession: Promise<string> | undefined;
const adminToken = () => adminSession ??= signInNewUser("admins");

Deno.test("solo el admin puede conciliar ahora", async () => {
  const charge = await newCharge();
  const tx = transaction(charge);
  await withWompi([tx], async (requests) => {
    const manager = await signInNewUser("managers");
    const user = await signInNewUser();
    assertEquals(await statusOf(reconcileNow(manager)), 403);
    assertEquals(await statusOf(reconcileNow(user)), 403);
    assertEquals(requests.length, 0);
  });
  assertEquals((await eventsOf(tx.id)).length, 0);
  assertEquals((await chargeOf(charge.id)).status, "pending");
});

Deno.test("conciliar ahora consulta el rango en Wompi y recupera un evento perdido", async () => {
  const charge = await newCharge();
  // Un minuto antes en Wompi: el rechazo precede a la aprobación.
  const declined = transaction(charge, {
    status: "DECLINED",
    created_at: new Date(Date.now() - 60_000).toISOString(),
  });
  const approved = transaction(charge);
  await withWompi([declined, approved], async (requests) => {
    const res = await reconcileNow(await adminToken());
    assertEquals(res.status, 200);
    const range = defaultRange();
    assertEquals(await res.json(), {
      ...range,
      checked: 2,
      recovered: 2,
      duplicates: 0,
      pending: 0,
      ignored: 0,
    });
    assertEquals(requests.length, 1);
    const { url, authorization } = requests[0];
    assertEquals(url.pathname, "/transactions");
    assertEquals(url.searchParams.get("from_date"), range.from_date);
    assertEquals(url.searchParams.get("until_date"), range.until_date);
    assertEquals(url.searchParams.get("page"), "1");
    assertEquals(url.searchParams.get("page_size"), "200");
    assertEquals(authorization, "Bearer prv_test_simulado");
  });

  // El mismo estado que habría dejado el webhook.
  const row = await chargeOf(charge.id);
  assertEquals(row.status, "paid");
  assertEquals(row.review_reason, null);
  assertEquals(
    (await attemptsOf(charge.id)).map((a) => [
      a.status,
      a.wompi_created_at.toISOString(),
    ]),
    [["DECLINED", declined.created_at], ["APPROVED", approved.created_at]],
  );
  const [event] = await eventsOf(approved.id);
  assertEquals(event.origin, "reconciliation");
  assertEquals(event.charge_id, charge.id);
  assertEquals(event.payload.data.transaction.id, approved.id);
});

Deno.test("una fecha de Wompi mal formada no impide registrar el intento", async () => {
  const charge = await newCharge();
  const tx = transaction(charge, { created_at: "no-es-fecha" });
  await receivedByWebhook(tx);
  const [attempt] = await attemptsOf(charge.id);
  assertEquals(attempt.status, "APPROVED");
  assertEquals(attempt.wompi_created_at, null);
  assertEquals((await chargeOf(charge.id)).status, "paid");
});

Deno.test("una transacción aún no final no se aplica", async () => {
  const charge = await newCharge();
  const tx = transaction(charge, { status: "PENDING" });
  await withWompi([tx], async () => {
    const res = await reconcileNow(await adminToken());
    const body = await res.json();
    assertEquals([body.checked, body.pending, body.recovered], [1, 1, 0]);
  });
  assertEquals((await eventsOf(tx.id)).length, 0);
  assertEquals((await attemptsOf(charge.id)).length, 0);
  assertEquals((await chargeOf(charge.id)).status, "pending");

  // Cuando ya es final, la siguiente conciliación sí la aplica.
  await withWompi([{ ...tx, status: "APPROVED" }], async () => {
    assertEquals(
      (await (await reconcileNow(await adminToken())).json())
        .recovered,
      1,
    );
  });
  assertEquals((await chargeOf(charge.id)).status, "paid");
});

Deno.test("una transacción ya registrada por el webhook no se duplica", async () => {
  const charge = await newCharge();
  const tx = transaction(charge);
  await receivedByWebhook(tx);
  assertEquals((await chargeOf(charge.id)).status, "paid");

  await withWompi([tx], async () => {
    for (let i = 0; i < 2; i++) {
      const body = await (await reconcileNow(await adminToken())).json();
      assertEquals([body.duplicates, body.recovered], [1, 0]);
    }
  });
  const events = await eventsOf(tx.id);
  assertEquals(events.map((e) => e.origin), ["webhook"]);
  assertEquals((await attemptsOf(charge.id)).length, 1);
  const row = await chargeOf(charge.id);
  assertEquals(row.status, "paid");
  assertEquals(row.review_reason, null);
});

Deno.test("la tarea diaria y la manual solapadas no duplican nada", async () => {
  const charges = await Promise.all([newCharge(), newCharge(), newCharge()]);
  const txs = charges.map((c) => transaction(c));
  await withWompi(txs, async () => {
    const token = await adminToken();
    const results = await Promise.all([
      reconcileNow(token),
      reconcileScheduled(cronSecret),
      reconcileNow(token),
      reconcileScheduled(cronSecret),
    ]);
    assert(results.every((r) => r.status === 200));
    const bodies = await Promise.all(results.map((r) => r.json()));
    // Entre todas, cada transacción se recupera una sola vez.
    assertEquals(bodies.reduce((n, b) => n + b.recovered, 0), 3);
    assertEquals(bodies.reduce((n, b) => n + b.duplicates, 0), 9);
  });
  for (const [i, charge] of charges.entries()) {
    assertEquals((await eventsOf(txs[i].id)).length, 1);
    assertEquals((await attemptsOf(charge.id)).length, 1);
    const row = await chargeOf(charge.id);
    assertEquals(row.status, "paid");
    assertEquals(row.review_reason, null);
  }
});

Deno.test("la tarea diaria se autoriza con el secreto compartido", async () => {
  const charge = await newCharge();
  const tx = transaction(charge);
  await withWompi([tx], async (requests) => {
    assertEquals(await statusOf(reconcileScheduled()), 400);
    assertEquals(await statusOf(reconcileScheduled("otro_secreto")), 401);
    Deno.env.delete("WOMPI_RECONCILE_SECRET");
    try {
      assertEquals(await statusOf(reconcileScheduled(cronSecret)), 500);
    } finally {
      Deno.env.set("WOMPI_RECONCILE_SECRET", cronSecret);
    }
    assertEquals(requests.length, 0);

    const res = await reconcileScheduled(cronSecret);
    assertEquals(res.status, 200);
    assertEquals((await res.json()).recovered, 1);
  });
  assertEquals((await chargeOf(charge.id)).status, "paid");
});

Deno.test("recorre todas las páginas de Wompi", async () => {
  const charge = await newCharge();
  const declined = Array.from(
    { length: 230 },
    () => transaction(charge, { status: "DECLINED" }),
  );
  const approved = transaction(charge);
  await withWompi([...declined, approved], async (requests) => {
    const body = await (await reconcileNow(await adminToken())).json();
    assertEquals([body.checked, body.recovered], [231, 231]);
    assertEquals(
      requests.map((r) => r.url.searchParams.get("page")),
      ["1", "2"],
    );
  });
  assertEquals((await attemptsOf(charge.id)).length, 231);
  assertEquals((await chargeOf(charge.id)).status, "paid");
});

Deno.test("sin destino conocido no se guarda ni toca ningún cobro", async () => {
  const charge = await newCharge();
  const txs = [
    transaction(charge, { payment_link_id: "test_desconocido" }),
    transaction(charge, { payment_link_id: null }),
  ];
  await withWompi(txs, async () => {
    const body = await (await reconcileNow(await adminToken())).json();
    assertEquals([body.checked, body.ignored, body.recovered], [2, 2, 0]);
  });
  for (const tx of txs) assertEquals((await eventsOf(tx.id)).length, 0);
  assertEquals((await chargeOf(charge.id)).status, "pending");
});

Deno.test("un rango explícito se respeta y uno inválido responde 400", async () => {
  await withWompi([], async (requests) => {
    const token = await adminToken();
    const res = await reconcileNow(token, {
      from_date: "2026-12-01",
      until_date: "2026-12-05",
    });
    assertEquals(res.status, 200);
    assertEquals((await res.json()).checked, 0);
    assertEquals(requests[0].url.searchParams.get("from_date"), "2026-12-01");
    assertEquals(requests[0].url.searchParams.get("until_date"), "2026-12-05");

    for (
      const bad of [
        { from_date: "2026-12-05", until_date: "2026-12-01" },
        { from_date: "2026-10-01", until_date: "2026-12-01" },
        { from_date: "2026-12-01" },
        { from_date: "ayer", until_date: "hoy" },
      ]
    ) {
      assertEquals(await statusOf(reconcileNow(token, bad)), 400);
    }
    assertEquals(requests.length, 1);
  });
});

Deno.test("si Wompi falla responde 502 sin cambiar nada", async () => {
  const charge = await newCharge();
  await withWompi([transaction(charge)], async () => {
    const res = await reconcileNow(await adminToken());
    assertEquals(res.status, 502);
    assertEquals(await res.json(), {
      message: "No se pudo consultar Wompi. Intenta de nuevo.",
    });
  }, { fail: true });
  assertEquals((await chargeOf(charge.id)).status, "pending");
});
