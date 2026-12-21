// Webhook genérico de Wompi (LACRE-6). La API corre en este proceso; la base
// es la local. Los eventos se firman con un secreto de prueba.
import { assert, assertEquals } from "@std/assert";
import postgres from "postgres";
import app from "../api/index.ts";
import { wompiChecksum } from "../_shared/wompi-signature.ts";

const secret = "test_events_simulado";
const serviceRoleKey = Deno.env.get("SERVICE_ROLE_KEY")!;
Deno.env.set("SUPABASE_URL", Deno.env.get("API_URL")!);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", serviceRoleKey);
Deno.env.set("WOMPI_EVENTS_SECRET", secret);

async function withSql<T>(fn: (sql: postgres.Sql) => Promise<T>) {
  const sql = postgres(Deno.env.get("DB_URL")!, { onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

type Transaction = {
  id: string;
  status: string;
  amount_in_cents: number;
  currency: string;
  payment_link_id: string | null;
  reference: string;
  payment_method_type: string;
};

// Un evento como los del sandbox, firmado con `key`.
async function signedEvent(tx: Transaction, key = secret) {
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
  event.signature.checksum = await wompiChecksum(event, key);
  return event;
}

function send(event: unknown) {
  return app.request("/api/wompi/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(event),
  });
}

async function sendStatus(event: unknown) {
  const res = await send(event);
  await res.body?.cancel();
  return res.status;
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
): Transaction => {
  const id = `${Math.floor(Math.random() * 1e6)}-${Date.now()}-${
    crypto.randomUUID().slice(0, 5)
  }`;
  return {
    id,
    status: "APPROVED",
    amount_in_cents: charge.amount * 100,
    currency: "COP",
    payment_link_id: charge.linkId,
    reference: `${charge.linkId}_${Date.now()}_x`,
    payment_method_type: "CARD",
    ...overrides,
  };
};

const chargeOf = (id: string) =>
  withSql(async (sql) => {
    const [row] = await sql`select status, review_reason, paid_attempt_id
      from public.charges where id = ${id}`;
    return row;
  });

const attemptsOf = (chargeId: string) =>
  withSql((sql) =>
    sql`select id, wompi_transaction_id, status, gateway_fee, charge_link_id
      from public.charge_attempts where charge_id = ${chargeId}
      order by created_at`
  );

const eventsOf = (transactionId: string) =>
  withSql((sql) =>
    sql`select status, charge_id, payload from public.wompi_events
      where transaction_id = ${transactionId} order by received_at`
  );

Deno.test("una firma inválida se rechaza sin registrar nada", async () => {
  const charge = await newCharge();
  const tx = transaction(charge);

  const wrongKey = await signedEvent(tx, "otro_secreto");
  assertEquals(await sendStatus(wrongKey), 401);

  // Firmado y luego alterado: el importe no coincide con la firma.
  const tampered = await signedEvent(tx);
  tampered.data.transaction = { ...tx, amount_in_cents: 100 };
  assertEquals(await sendStatus(tampered), 401);

  assertEquals((await eventsOf(tx.id)).length, 0);
  assertEquals((await attemptsOf(charge.id)).length, 0);
  assertEquals((await chargeOf(charge.id)).status, "pending");
});

Deno.test("un cuerpo malformado responde 400", async () => {
  const charge = await newCharge();
  const event = await signedEvent(transaction(charge));
  for (
    const bad of [
      {},
      { ...event, data: {} },
      { ...event, event: "nequi_token.updated" },
      { ...event, signature: undefined },
    ]
  ) {
    assertEquals(await sendStatus(bad), 400);
  }
  const res = await app.request("/api/wompi/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{no es json",
  });
  assertEquals(res.status, 400);
  await res.body?.cancel();
});

Deno.test("si no se puede guardar el evento no responde 200", async () => {
  const charge = await newCharge();
  const tx = transaction(charge);
  const event = await signedEvent(tx);

  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "llave-invalida");
  try {
    assertEquals(await sendStatus(event), 500);
  } finally {
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", serviceRoleKey);
  }
  Deno.env.delete("WOMPI_EVENTS_SECRET");
  try {
    assertEquals(await sendStatus(event), 500);
  } finally {
    Deno.env.set("WOMPI_EVENTS_SECRET", secret);
  }
  assertEquals((await eventsOf(tx.id)).length, 0);
  assertEquals((await chargeOf(charge.id)).status, "pending");

  // El reintento de Wompi sí queda guardado y aplicado.
  assertEquals(await sendStatus(event), 200);
  assertEquals((await eventsOf(tx.id)).length, 1);
  assertEquals((await chargeOf(charge.id)).status, "paid");
});

Deno.test("un enlace desconocido guarda el evento sin tocar ningún cobro", async () => {
  const charge = await newCharge();
  for (
    const tx of [
      transaction(charge, { payment_link_id: "test_desconocido" }),
      transaction(charge, { payment_link_id: null }),
    ]
  ) {
    const res = await send(await signedEvent(tx));
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { received: true, duplicate: false });
    const [event] = await eventsOf(tx.id);
    assertEquals(event.status, "APPROVED");
    assertEquals(event.charge_id, null);
    assertEquals(event.payload.data.transaction.id, tx.id);
  }
  assertEquals((await attemptsOf(charge.id)).length, 0);
  assertEquals((await chargeOf(charge.id)).status, "pending");
});

Deno.test("el mismo evento repetido, incluso a la vez, se guarda una vez", async () => {
  const charge = await newCharge();
  const tx = transaction(charge, { status: "PENDING" });
  const event = await signedEvent(tx);

  const statuses = await Promise.all(
    Array.from({ length: 5 }, () => sendStatus(event)),
  );
  assertEquals(statuses, [200, 200, 200, 200, 200]);
  assertEquals(await sendStatus(event), 200);
  assertEquals((await eventsOf(tx.id)).length, 1);
  assertEquals((await attemptsOf(charge.id)).length, 1);

  // Un estado posterior de la misma transacción: otro evento, mismo intento.
  const approved = { ...tx, status: "APPROVED" };
  assertEquals(await sendStatus(await signedEvent(approved)), 200);
  assertEquals(
    (await eventsOf(tx.id)).map((e) => e.status),
    ["PENDING", "APPROVED"],
  );
  const attempts = await attemptsOf(charge.id);
  assertEquals(attempts.length, 1);
  assertEquals(attempts[0].status, "APPROVED");
  assertEquals((await chargeOf(charge.id)).status, "paid");

  // El PENDING que llega tarde no hace retroceder nada.
  const late = await send(await signedEvent(tx));
  assertEquals(await late.json(), { received: true, duplicate: true });
  assertEquals((await attemptsOf(charge.id))[0].status, "APPROVED");
});

Deno.test("un rechazo deja el cobro pending; la aprobación lo paga una vez", async () => {
  const charge = await newCharge();
  const declined = transaction(charge, { status: "DECLINED" });
  assertEquals(await sendStatus(await signedEvent(declined)), 200);
  assertEquals((await chargeOf(charge.id)).status, "pending");
  assertEquals((await attemptsOf(charge.id))[0].status, "DECLINED");

  const approved = transaction(charge);
  const event = await signedEvent(approved);
  assertEquals(await sendStatus(event), 200);
  assertEquals(await sendStatus(event), 200);

  const attempts = await attemptsOf(charge.id);
  assertEquals(attempts.map((a) => a.status), ["DECLINED", "APPROVED"]);
  // El costo de pasarela queda nulo.
  assert(attempts.every((a) => a.gateway_fee === null));
  const paid = await chargeOf(charge.id);
  assertEquals(paid.status, "paid");
  assertEquals(paid.review_reason, null);
  assertEquals(paid.paid_attempt_id, attempts[1].id);

  // El enlace pagado ya no se presenta como vigente.
  const [link] = await withSql((sql) =>
    sql`select status, wompi_deactivated_at from public.charge_links
      where charge_id = ${charge.id}`
  );
  assertEquals(link.status, "inactive");
  assert(link.wompi_deactivated_at !== null);
});

Deno.test("importe o moneda distintos dejan el cobro en review", async () => {
  const cases: [Partial<Transaction>, string][] = [
    [{ amount_in_cents: 100000 }, "amount_mismatch"],
    [{ currency: "USD" }, "currency_mismatch"],
  ];
  for (const [overrides, reason] of cases) {
    const charge = await newCharge();
    const tx = transaction(charge, overrides);
    assertEquals(await sendStatus(await signedEvent(tx)), 200);
    const row = await chargeOf(charge.id);
    assertEquals(row.status, "review");
    assertEquals(row.review_reason, reason);
    assertEquals(row.paid_attempt_id, null);
    assertEquals((await attemptsOf(charge.id)).length, 1);
  }
});

Deno.test("dos aprobaciones distintas, aun a la vez, dejan review por doble pago", async () => {
  const charge = await newCharge();
  const [a, b] = [transaction(charge), transaction(charge)];
  const statuses = await Promise.all([
    signedEvent(a).then(sendStatus),
    signedEvent(b).then(sendStatus),
  ]);
  assertEquals(statuses, [200, 200]);

  const attempts = await attemptsOf(charge.id);
  assertEquals(attempts.length, 2);
  assert(attempts.every((x) => x.status === "APPROVED"));
  const row = await chargeOf(charge.id);
  assertEquals(row.status, "review");
  assertEquals(row.review_reason, "double_payment");
});

Deno.test("VOIDED de la transacción que pagó devuelve el cobro a pending", async () => {
  const charge = await newCharge();
  const tx = transaction(charge);
  assertEquals(await sendStatus(await signedEvent(tx)), 200);
  assertEquals((await chargeOf(charge.id)).status, "paid");

  const voided = { ...tx, status: "VOIDED" };
  assertEquals(await sendStatus(await signedEvent(voided)), 200);
  const row = await chargeOf(charge.id);
  assertEquals(row.status, "pending");
  assertEquals(row.paid_attempt_id, null);
  const attempts = await attemptsOf(charge.id);
  assertEquals(attempts.length, 1);
  assertEquals(attempts[0].status, "VOIDED");

  // Un VOIDED de otra transacción no toca el cobro pagado.
  const other = await newCharge();
  const payer = transaction(other);
  const stranger = transaction(other, { status: "DECLINED" });
  await sendStatus(await signedEvent(stranger));
  await sendStatus(await signedEvent(payer));
  await sendStatus(await signedEvent({ ...stranger, status: "VOIDED" }));
  assertEquals((await chargeOf(other.id)).status, "paid");
});
