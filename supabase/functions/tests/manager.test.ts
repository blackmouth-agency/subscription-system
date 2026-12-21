import { assertEquals } from "@std/assert";
import { createClient } from "@supabase/supabase-js";

const apiUrl = Deno.env.get("API_URL")!;
const publishableKey = Deno.env.get("PUBLISHABLE_KEY")!;
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(apiUrl, Deno.env.get("SECRET_KEY")!, noSession);

// Una cuenta nueva con el rol Manager, como Lazefore-Manager, con sesión iniciada.
async function signInNewManager() {
  const email = `manager-${crypto.randomUUID()}@test.local`;
  const password = "clave-de-prueba-123";
  const { data: created } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  // La API no puede dar el rol: se inserta con la conexión directa.
  const { default: postgres } = await import("postgres");
  const sql = postgres(Deno.env.get("DB_URL")!);
  await sql`insert into public.managers (user_id) values (${created.user!.id})`;
  await sql.end();
  const client = createClient(apiUrl, publishableKey, noSession);
  const { data } = await client.auth.signInWithPassword({ email, password });
  return {
    client,
    userId: created.user!.id,
    token: data.session!.access_token,
  };
}

Deno.test("un manager inicia sesión, crea un cobro único y lo consulta", async () => {
  const { client, userId } = await signInNewManager();
  const orderId = `pedido-${crypto.randomUUID()}`;

  // Desde LACRE-5 el cobro se crea con create_charge() (la API la llama con
  // la Idempotency-Key); insertar directo ya no se permite.
  const direct = await client.from("charges").insert({
    source: "lazefore",
    external_order_id: orderId,
    concept: "Sello personalizado",
    amount: 85000,
  });
  assertEquals(direct.error?.code, "42501");

  const created = await client.rpc("create_charge", {
    p_source: "lazefore",
    p_external_order_id: orderId,
    p_concept: "Sello personalizado",
    p_amount: 85000,
    p_currency: "COP",
    p_idempotency_key: crypto.randomUUID(),
    p_client_name: "Ana Pérez",
    p_client_email: `cliente-${crypto.randomUUID()}@test.local`,
    p_client_type: "natural",
  });
  assertEquals(created.error, null);
  const [{ charge_id }] = created.data;

  const read = await client.from("charges").select("id, status, created_by")
    .eq("external_order_id", orderId);
  assertEquals(read.data, [{
    id: charge_id,
    status: "pending",
    created_by: userId,
  }]);

  assertEquals((await client.rpc("is_manager")).data, true);
  assertEquals((await client.rpc("is_admin")).data, false);
});

Deno.test("un manager no se da roles ni ve datos del negocio", async () => {
  const { client, userId } = await signInNewManager();

  const admins = await client.from("admins").insert({ user_id: userId });
  assertEquals(admins.error?.code, "42501");
  const managers = await client.from("managers").insert({ user_id: userId });
  assertEquals(managers.error?.code, "42501");

  for (
    const table of [
      "clients",
      "subscriptions",
      "installments",
      "partners",
      "payments",
    ]
  ) {
    const { data } = await client.from(table).select("*");
    assertEquals(data, [], table);
  }
});

Deno.test("la API de administración responde 403 a un manager", async () => {
  const { token } = await signInNewManager();
  for (
    const path of [
      "clients",
      "subscriptions",
      "partners",
      "products",
      "installments/payable",
    ]
  ) {
    const res = await fetch(`${Deno.env.get("FUNCTIONS_URL")!}/api/${path}`, {
      headers: { apikey: publishableKey, authorization: `Bearer ${token}` },
    });
    assertEquals(res.status, 403, path);
    assertEquals((await res.json()).message, "Sin acceso");
  }
});
