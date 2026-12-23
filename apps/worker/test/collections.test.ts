// #78: cobranza de Mensualidades (lista, mapa, por pagar, opciones) y aviso
// por WhatsApp, por HTTP y solo admins. Porta la intención de api.test.ts
// (Deno): mismos filtros, totales y mensajes. Cada prueba crea sus datos.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, mailbox, newIp, signedInAdmin } from "./helpers.ts";

type Row = Record<string, unknown>;
type Out = {
  any: boolean;
  total: number;
  totals: { status: string; amount: number; count: number; percent: number }[];
  rows: Row[];
};

const bogotaDate = (ms = Date.now()) =>
  new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

// Admin con sesión y atajos para crear y pagar.
async function asAdmin() {
  const mail = mailbox();
  const ip = newIp();
  const admin = await signedInAdmin(mail, ip);
  const api = (
    path: string,
    init: { method?: string; json?: unknown; headers?: HeadersInit } = {},
  ) => call(mail, `/api${path}`, { ip, cookie: admin.cookie, ...init });
  const get = async <T = Row>(path: string) =>
    (await api(path)).json<T>();
  const create = async (resource: string, json: unknown) =>
    (await (await api(`/${resource}`, { json })).json<Row>()).id as string;
  const subscription = (client_id: string, product_id: string, price = 50000) =>
    create("subscriptions", { client_id, product_id, price });
  const pay = async (id: string, amount: number) => {
    const res = await api(`/subscriptions/${id}/payments`, {
      json: { amount, paid_at: bogotaDate(), method: "cash" },
      headers: { "idempotency-key": crypto.randomUUID() },
    });
    expect(res.status).toBe(201);
  };
  return { ...admin, api, get, create, subscription, pay };
}

// Mensualidades sembradas en SQL: el Cron Trigger solo las crea hasta hoy y
// las pruebas necesitan fechas fijas (también futuras).
async function seed(
  ...rows: [subscription: string, due: string, amount: number, status: string][]
) {
  await env.DB.batch(
    rows.map(([subscription, due, amount, status]) =>
      env.DB.prepare(
        `insert into installments (id, subscription_id, due_date, amount,
           status) values (?, ?, ?, ?, ?)`,
      ).bind(crypto.randomUUID(), subscription, due, amount, status),
    ),
  );
}

describe("lista", () => {
  it("filtros, búsqueda, páginas y totales", async () => {
    const { create, subscription, pay, get } = await asAdmin();
    const client = await create("clients", { name: "A" });
    const other = await create("clients", { name: "Éb" });
    const p1 = await create("products", { name: "P1", price: 50000 });
    const p2 = await create("products", { name: "P2", price: 20000 });
    const s1 = await subscription(client, p1);
    const s2 = await subscription(client, p2, 20000);
    const s3 = await subscription(other, p1);
    await seed(
      [s1, "2026-01-10", 50000, "to_activate"],
      [s1, "2026-02-10", 50000, "to_activate"],
      [s2, "2099-01-10", 20000, "pending"],
      [s3, "2026-01-10", 50000, "pending"],
    );
    await pay(s1, 50000);
    const list = (qs: string) => get<Out>(`/installments?${qs}`);
    const mine = `client_id=${client}`;

    const all = await list(mine);
    expect(all.any).toBe(true);
    expect(all.total).toBe(3);
    // Más reciente primero.
    expect(all.rows.map((r) => [r.due_date, r.status])).toEqual([
      ["2099-01-10", "pending"],
      ["2026-02-10", "overdue"],
      ["2026-01-10", "paid"],
    ]);
    // Solo lo que usa el portal.
    expect(all.rows[2]).toEqual({
      id: all.rows[2].id,
      subscription_id: s1,
      client_id: client,
      client_name: "A",
      product_id: p1,
      product_name: "P1",
      due_date: "2026-01-10",
      amount: 50000,
      status: "paid",
      paid_at: bogotaDate(),
    });
    expect(all.rows[0].paid_at).toBeNull();
    expect(all.totals).toEqual([
      { status: "paid", amount: 50000, count: 1, percent: 42 },
      { status: "pending", amount: 20000, count: 1, percent: 17 },
      { status: "overdue", amount: 50000, count: 1, percent: 42 },
    ]);

    expect((await list(`${mine}&product_id=${p2}`)).rows).toHaveLength(1);
    expect((await list(`${mine}&status=overdue`)).rows).toHaveLength(1);
    expect((await list(`${mine}&status=pending`)).rows).toHaveLength(1);
    // Periodo inclusivo en ambos extremos.
    const period = await list(`${mine}&from=2026-01-10&to=2026-02-10`);
    expect(period.rows).toHaveLength(2);
    // Los totales siguen al filtro, no a la página.
    const overdue = await list(`${mine}&status=overdue`);
    expect(overdue.totals[2]).toEqual({
      status: "overdue",
      amount: 50000,
      count: 1,
      percent: 100,
    });
    expect(overdue.totals[0]).toEqual({
      status: "paid",
      amount: 0,
      count: 0,
      percent: 0,
    });
    const paged = await list(`${mine}&size=2&page=2`);
    expect(paged.rows).toHaveLength(1);
    expect(paged.total).toBe(3);
    expect(paged.totals).toEqual(all.totals);
    expect((await list(`${mine}&size=2&page=9`)).rows).toEqual([]);
    // La búsqueda ignora mayúsculas y acentos.
    expect((await list(`client_id=${other}&q=EB`)).rows).toHaveLength(1);
    expect((await list(`client_id=${other}&q=zz`)).rows).toHaveLength(0);
    expect((await list(`${mine}&q=%20a%20`)).rows).toHaveLength(3);
    expect((await list(`client_id=${other}`)).rows[0].status).toBe("overdue");
    const none = await list(`client_id=${crypto.randomUUID()}`);
    expect(none.rows).toEqual([]);
    expect(none.any).toBe(true);
    expect(none.totals.map((t) => t.percent)).toEqual([0, 0, 0]);
  });
});

describe("canceladas", () => {
  it("lo pagado sigue en cobros; lo no pagado sale de todo", async () => {
    const { api, create, subscription, pay, get } = await asAdmin();
    const client = await create("clients", { name: "Cancelada" });
    const product = await create("products", { name: "X", price: 1000 });
    const id = await subscription(client, product, 1000);
    await seed([id, "2026-01-10", 1000, "pending"]);
    await seed([id, "2026-02-10", 1000, "pending"]);
    await pay(id, 1000);
    await api(`/subscriptions/${id}/status`, { json: { status: "cancelled" } });

    const list = await get<Out>(`/installments?client_id=${client}`);
    expect(list.rows.map((r) => [r.due_date, r.status])).toEqual([
      ["2026-01-10", "paid"],
    ]);
    const payable = await get<Row[]>("/installments/payable");
    expect(payable.some((p) => p.subscription_id === id)).toBe(false);
  });
});

describe("mapa, por pagar y opciones", () => {
  it("mapa de 12 meses, deuda por suscripción y opciones de filtro", async () => {
    const { create, subscription, pay, get } = await asAdmin();
    const client = await create("clients", { name: "Ñu" });
    const product = await create("products", { name: "Mapa", price: 30000 });
    const id = await subscription(client, product, 30000);
    const today = bogotaDate();
    const old = bogotaDate(Date.now() - 40 * 86_400_000);
    const ancient = bogotaDate(Date.now() - 400 * 86_400_000);
    await seed(
      [id, ancient, 30000, "pending"],
      [id, old, 30000, "pending"],
      [id, today, 30000, "pending"],
    );

    type Debt = { subscription_id: string; installments: Row[] };
    const payable = async () =>
      (await get<Debt[]>("/installments/payable")).find(
        (p) => p.subscription_id === id,
      )!;
    const debt = await payable();
    expect(debt).toMatchObject({ client_name: "Ñu", product_name: "Mapa" });
    // De la más antigua a la más nueva: el orden en que se pagan.
    expect(
      debt.installments.map((i) => [i.due_date, i.amount, i.status]),
    ).toEqual([
      [ancient, 30000, "overdue"],
      [old, 30000, "overdue"],
      [today, 30000, "pending"],
    ]);
    expect(Object.keys(debt.installments[0]).sort()).toEqual(
      ["amount", "due_date", "id", "status"],
    );

    type Map = Out & { months: string[]; rows: (Row & { months: Row })[] };
    const map = await get<Map>(`/installments/map?client_id=${client}`);
    expect(map.months).toHaveLength(12);
    expect(map.months[11]).toBe(today.slice(0, 7));
    expect(map.months[0] < map.months[1]).toBe(true);
    expect(map.total).toBe(1);
    expect(map.rows[0]).toMatchObject({
      subscription_id: id,
      client_id: client,
      client_name: "Ñu",
      product_name: "Mapa",
    });
    // Solo los últimos 12 meses: la de hace 400 días no entra.
    expect(map.rows[0].months).toEqual({
      [old.slice(0, 7)]: { id: debt.installments[1].id, status: "overdue" },
      [today.slice(0, 7)]: { id: debt.installments[2].id, status: "pending" },
    });
    expect(map.totals.reduce((n, t) => n + t.count, 0)).toBe(2);
    const searched = await get<Map>(
      `/installments/map?client_id=${client}&q=NU`,
    );
    expect(searched.total).toBe(1);
    expect(
      (await get<Map>(`/installments/map?client_id=${client}&q=zz`)).rows,
    ).toEqual([]);

    const options = await get<{ clients: Row[]; products: Row[] }>(
      "/installments/options",
    );
    expect(options.clients).toContainEqual({ id: client, name: "Ñu" });
    expect(options.products).toContainEqual({ id: product, name: "Mapa" });

    // Pagar la más antigua la saca de las mensualidades por pagar.
    await pay(id, 30000);
    expect((await payable()).installments.map((i) => i.due_date)).toEqual([
      old,
      today,
    ]);
  });

  it("el mapa pagina por suscripción, por nombre del cliente", async () => {
    const { create, subscription, get } = await asAdmin();
    const product = await create("products", { name: "M", price: 1000 });
    const tag = crypto.randomUUID().slice(0, 8);
    const today = bogotaDate();
    const ids: string[] = [];
    for (const name of [`b ${tag}`, `A ${tag}`, `c ${tag}`]) {
      const id = await subscription(await create("clients", { name }), product);
      await seed([id, today, 1000, "pending"]);
      ids.push(id);
    }
    const page = (n: number) =>
      get<Out>(`/installments/map?q=${tag}&size=2&page=${n}`);
    const first = await page(1);
    expect(first.total).toBe(3);
    expect(first.rows.map((r) => r.client_name)).toEqual([
      `A ${tag}`,
      `b ${tag}`,
    ]);
    expect((await page(2)).rows.map((r) => r.subscription_id)).toEqual([
      ids[2],
    ]);
  });
});

describe("aviso por WhatsApp", () => {
  it("arma el mensaje y el enlace wa.me con toda la deuda", async () => {
    const { api, create, subscription, pay } = await asAdmin();
    const client = await create("clients", {
      name: "Acme",
      contact_name: "Ana",
      phone: "300 123 4567",
    });
    const product = await create("products", { name: "Hosting", price: 45000 });
    const sub = () => subscription(client, product, 45000);
    const remind = (id: string) => api(`/subscriptions/${id}/reminder`);
    const ok = async (id: string) => {
      const res = await remind(id);
      expect(res.status).toBe(200);
      return res.json<{ phone: string; message: string; url: string }>();
    };
    const error = async (id: string, status: number, message: string) => {
      const res = await remind(id);
      expect(res.status, message).toBe(status);
      expect(await res.json()).toEqual({ message });
    };
    const today = bogotaDate();
    const [y, m, d] = today.split("-").map(Number);
    const month = "ene feb mar abr may jun jul ago sep oct nov dic".split(" ");
    const todayText = `${d} ${month[m - 1]} ${y}`;

    const id = await sub();
    const pendingId = await sub();
    const longId = await sub();
    const emptyId = await sub();
    const cancelledId = await sub();
    await seed(
      [id, "2026-01-10", 45000, "to_activate"],
      [id, "2026-02-10", 45000, "to_activate"],
      [id, today, 45000, "to_activate"],
      [pendingId, "2026-03-05", 45000, "to_activate"],
      [cancelledId, "2026-01-10", 45000, "pending"],
      ...Array.from({ length: 14 }, (_, i) => [
        longId,
        `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}` +
          "-10",
        45000,
        "to_activate",
      ] as [string, string, number, string]),
    );
    await api(`/subscriptions/${cancelledId}/status`, {
      json: { status: "cancelled" },
    });

    // Pagar la primera activa la suscripción: la pagada no entra al aviso.
    await pay(id, 45000);
    const reminder = await ok(id);
    expect(reminder.phone).toBe("573001234567");
    expect(reminder.message).toBe(
      [
        "Hola Ana, te escribimos de BlackMouth.",
        "Tienes pendiente el pago de Hosting:",
        "• Vence 10 feb 2026: $45.000 (vencida)",
        `• Vence ${todayText}: $45.000`,
        "Total: $90.000.",
        "Si ya pagaste, por favor ignora este mensaje. ¡Gracias!",
      ].join("\n"),
    );
    expect(reminder.url).toBe(
      `https://wa.me/573001234567?text=${encodeURIComponent(reminder.message)}`,
    );

    // Una pendiente (sin activar) también se avisa: «por activar» es deuda.
    expect((await ok(pendingId)).message).toContain(
      "• Vence 5 mar 2026: $45.000\n",
    );

    // Más de 12: las 12 más antiguas, «y N más» y el total completo.
    const lines = (await ok(longId)).message.split("\n");
    expect(lines.filter((l) => l.startsWith("• Vence"))).toHaveLength(12);
    expect(lines[2]).toBe("• Vence 10 ene 2025: $45.000");
    expect(lines[14]).toBe("• y 2 más");
    expect(lines[15]).toBe("Total: $630.000.");

    // Teléfonos: celular colombiano, con 57, con + (extranjero) e inválidos.
    for (const [phone, expected] of [
      ["+57 300 123 4567", "573001234567"],
      ["573001234567", "573001234567"],
      ["+1 (415) 555-0100", "14155550100"],
      ["", null],
      ["601 2345", null],
      ["12345678901", null],
    ] as const) {
      await api(`/clients/${client}`, { method: "PATCH", json: { phone } });
      if (expected) {
        expect((await ok(id)).phone, phone).toBe(expected);
      } else {
        await error(
          id,
          422,
          "El cliente no tiene un teléfono válido para WhatsApp",
        );
      }
    }

    // Sin contacto, saluda por el nombre del cliente.
    await api(`/clients/${client}`, {
      method: "PATCH",
      json: { contact_name: "", phone: "3001234567" },
    });
    expect((await ok(id)).message).toMatch(/^Hola Acme, te escribimos/);

    await error(cancelledId, 409, "La suscripción está cancelada");
    await error(emptyId, 409, "No hay mensualidades por pagar");
    await error(crypto.randomUUID(), 404, "Suscripción no encontrada");
    expect((await remind("no-uuid")).status).toBe(400);
  });
});

describe("validación", () => {
  it("filtros inválidos 400", async () => {
    const { api } = await asAdmin();
    for (const qs of [
      "from=2026-02-01&to=2026-01-01",
      "from=2026-02-30",
      "client_id=x",
      "product_id=x",
      "status=x",
      "status=voided",
      "page=0",
      "size=0",
      "size=101",
      `q=${"x".repeat(101)}`,
    ]) {
      expect((await api(`/installments?${qs}`)).status, qs).toBe(400);
    }
    expect((await api("/installments/map?status=x")).status).toBe(400);
  });
});

describe("solo admins", () => {
  const id = crypto.randomUUID();
  const requests = [
    { path: "/api/installments" },
    { path: "/api/installments/map" },
    { path: "/api/installments/payable" },
    { path: "/api/installments/options" },
    { path: `/api/subscriptions/${id}/reminder` },
    {
      path: `/api/subscriptions/${id}/payments`,
      json: { amount: 1000, paid_at: "2026-01-01", method: "cash" },
      headers: { "idempotency-key": crypto.randomUUID() },
    },
  ];

  it("sin sesión 401", async () => {
    for (const { path, ...init } of requests) {
      const res = await call(mailbox(), path, { ip: newIp(), ...init });
      expect(res.status, path).toBe(401);
    }
  });

  it("con sesión sin el rol 403", async () => {
    const mail = mailbox();
    const ip = newIp();
    const { userId, cookie } = await signedInAdmin(mail, ip);
    await env.DB.prepare("delete from admins where user_id = ?1")
      .bind(userId)
      .run();
    for (const { path, ...init } of requests) {
      const res = await call(mail, path, { ip, cookie, ...init });
      expect(res.status, path).toBe(403);
      expect(await res.json()).toEqual({ message: "No tienes acceso." });
    }
  });
});
