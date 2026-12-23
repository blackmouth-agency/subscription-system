// #76: Suscripciones con Socio, comisión y receptor, su historial y sus
// Mensualidades, por HTTP y solo admins. Porta la intención de api.test.ts
// (Deno) y de subscriptions/subscription_history/installments.test.sql
// (pgTAP). Cada prueba crea sus propios datos.
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { call, mailbox, newIp, signedInAdmin } from "./helpers.ts";

type Row = Record<string, unknown>;

// Día en Bogotá (`YYYY-MM-DD`).
const bogotaDate = (ms = Date.now()) =>
  new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

// Admin con sesión y un atajo para llamar a la API con su cookie.
async function asAdmin() {
  const mail = mailbox();
  const ip = newIp();
  const admin = await signedInAdmin(mail, ip);
  const api = (path: string, init: { method?: string; json?: unknown } = {}) =>
    call(mail, `/api${path}`, { ip, cookie: admin.cookie, ...init });
  const create = async (resource: string, json: unknown) =>
    (await (await api(`/${resource}`, { json })).json<Row>()).id as string;
  return { ...admin, api, create };
}

// Cliente y producto nuevos.
async function catalog(admin: Awaited<ReturnType<typeof asAdmin>>) {
  const client = await admin.create("clients", { name: "A" });
  const product = await admin.create("products", { name: "P", price: 50000 });
  return { client_id: client, product_id: product };
}

describe("crear y listar", () => {
  it("un admin crea suscripciones y las filtra por cliente", async () => {
    const admin = await asAdmin();
    const { api } = admin;
    const base = await catalog(admin);
    const other = await admin.create("clients", { name: "B" });

    const created = await api("/subscriptions", {
      json: { ...base, price: 45000 },
    });
    expect(created.status).toBe(201);
    const row = await created.json<Row>();
    expect(row).toMatchObject({
      ...base,
      price: 45000,
      status: "pending",
      commission: 0,
      receiver: "agency",
      partner_id: null,
      commission_type: "indefinite",
      commission_months: null,
      cycle_date: bogotaDate(),
      client: { name: "A" },
      product: { name: "P" },
      partner: null,
    });
    await api("/subscriptions", {
      json: { ...base, client_id: other, price: 1000 },
    });

    const list = await api(`/subscriptions?client_id=${base.client_id}`);
    expect((await list.json<Row[]>()).map((s) => s.id)).toEqual([row.id]);
    const all = await (await api("/subscriptions")).json<Row[]>();
    expect(all.length).toBeGreaterThanOrEqual(2);
  });
});

describe("validación", () => {
  it("datos inválidos 400 y cliente o producto inexistentes 404", async () => {
    const admin = await asAdmin();
    const { api } = admin;
    const valid = { ...(await catalog(admin)), price: 1000 };

    for (const json of [
      { ...valid, price: 0 },
      { ...valid, price: 10.5 },
      { ...valid, client_id: "no-uuid" },
      { ...valid, cycle_date: "ayer" },
      { ...valid, cycle_date: "2026-02-30" },
      { ...valid, commission_months: 2 },
      { ...valid, commission: 500 },
      { ...valid, receiver: "partner" },
    ]) {
      const res = await api("/subscriptions", { json });
      expect(res.status, JSON.stringify(json)).toBe(400);
    }
    expect((await api("/subscriptions?client_id=x")).status).toBe(400);

    for (const [json, message] of [
      [{ ...valid, client_id: crypto.randomUUID() }, "Cliente no encontrado"],
      [{ ...valid, product_id: crypto.randomUUID() }, "Producto no encontrado"],
      [
        { ...valid, partner_id: crypto.randomUUID(), commission: 1 },
        "Socio no encontrado",
      ],
    ] as const) {
      const res = await api("/subscriptions", { json });
      expect(res.status, message).toBe(404);
      expect(await res.json()).toEqual({ message });
    }
  });
});

describe("socio, comisión y receptor", () => {
  it("asigna socio, edita y vuelve a venta directa", async () => {
    const admin = await asAdmin();
    const { api } = admin;
    const base = { ...(await catalog(admin)), price: 50000 };
    const partner = await admin.create("partners", { name: "S" });
    const inactive = await admin.create("partners", {
      name: "I",
      is_active: false,
    });
    const terms = {
      partner_id: partner,
      commission: 5000,
      commission_type: "months",
      commission_months: 3,
      receiver: "partner",
    };
    const patch = (id: string, json: unknown) =>
      api(`/subscriptions/${id}`, { method: "PATCH", json });

    const created = await api("/subscriptions", {
      json: { ...base, ...terms },
    });
    expect(created.status).toBe(201);
    const row = await created.json<Row>();
    expect(row).toMatchObject({ ...terms, partner: { name: "S" } });
    const id = row.id as string;

    // Cambiar a `once` borra la cantidad de mensualidades.
    const once = await patch(id, { commission_type: "once" });
    expect(once.status).toBe(200);
    expect(await once.json()).toMatchObject({
      commission_type: "once",
      commission_months: null,
      price: 50000,
      partner: { name: "S" },
    });

    const direct = await patch(id, {
      partner_id: null,
      commission: 0,
      receiver: "agency",
    });
    expect(direct.status).toBe(200);
    expect(await direct.json()).toMatchObject({ partner: null });

    const calls: [string, unknown, number, string?][] = [
      [
        "",
        { ...base, ...terms, partner_id: inactive },
        409,
        "El socio está inactivo",
      ],
      [id, { partner_id: inactive }, 409, "El socio está inactivo"],
      [id, { partner_id: crypto.randomUUID() }, 404, "Socio no encontrado"],
      [
        crypto.randomUUID(),
        { commission: 1 },
        404,
        "Suscripción no encontrada",
      ],
      [id, { commission: 60000 }, 400],
      [id, { receiver: "partner" }, 400],
      [id, { commission_months: 2 }, 400],
      [id, { commission: -1 }, 400],
      [id, { price: 1 }, 400],
      [id, {}, 400],
      ["no-uuid", { commission: 1 }, 400],
    ];
    for (const [target, json, status, message] of calls) {
      const res = target
        ? await patch(target, json)
        : await api("/subscriptions", { json });
      expect(res.status, JSON.stringify(json)).toBe(status);
      if (message) expect(await res.json()).toEqual({ message });
    }
  });
});

describe("estado", () => {
  it("cambia solo por transiciones válidas", async () => {
    const admin = await asAdmin();
    const { api } = admin;
    const base = { ...(await catalog(admin)), price: 50000 };
    const create = () => admin.create("subscriptions", base);
    const change = (id: string, json: unknown) =>
      api(`/subscriptions/${id}/status`, { json });

    const id = await create();
    const steps: [string, number, string?][] = [
      ["suspended", 409, "Transición de estado no permitida"],
      ["active", 200],
      ["active", 409, "Transición de estado no permitida"],
      ["suspended", 200],
      ["active", 200],
      ["cancelled", 200],
      ["active", 409, "Transición de estado no permitida"],
      ["cancelled", 409, "Transición de estado no permitida"],
    ];
    for (const [status, code, message] of steps) {
      const res = await change(id, { status });
      expect(res.status, status).toBe(code);
      const body = await res.json<Row>();
      if (message) expect(body).toEqual({ message });
      else expect(body).toMatchObject({ id, status, client: { name: "A" } });
    }

    // Una pendiente se cancela directo.
    expect((await change(await create(), { status: "cancelled" })).status).toBe(
      200,
    );

    const missing = await change(crypto.randomUUID(), { status: "active" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      message: "Suscripción no encontrada",
    });
    expect((await change(id, { status: "pending" })).status).toBe(400);
    expect((await change(id, {})).status).toBe(400);
    expect((await change("no-uuid", { status: "active" })).status).toBe(400);
  });
});

describe("historial", () => {
  type Entry = {
    field: string;
    old_value: string;
    new_value: string;
    changed_by: string;
    changed_by_email: string;
    changed_at: string;
  };

  it("una fila por campo que cambia, la más reciente primero", async () => {
    const admin = await asAdmin();
    const { api } = admin;
    const id = await admin.create("subscriptions", {
      ...(await catalog(admin)),
      price: 50000,
    });
    // Dos socios con el mismo nombre: cambiar de uno a otro cuenta.
    const partner = await admin.create("partners", { name: "Socio" });
    const twin = await admin.create("partners", { name: "Socio" });
    const inactive = await admin.create("partners", {
      name: "I",
      is_active: false,
    });
    const patch = (json: unknown) =>
      api(`/subscriptions/${id}`, { method: "PATCH", json });
    const history = async () =>
      await (await api(`/subscriptions/${id}/history`)).json<Entry[]>();
    const fields = (rows: Entry[]) =>
      rows.map((r) => [r.field, r.old_value, r.new_value]);

    expect(await history()).toEqual([]);
    // Sin cambios reales no hay filas.
    await patch({ commission: 0, receiver: "agency" });
    expect(await history()).toEqual([]);

    await api(`/subscriptions/${id}/status`, { json: { status: "active" } });
    const [status] = await history();
    expect(status).toMatchObject({
      field: "status",
      old_value: "pending",
      new_value: "active",
      changed_by: admin.userId,
      changed_by_email: admin.email,
    });

    await patch({
      partner_id: partner,
      commission: 5000,
      commission_type: "months",
      commission_months: 3,
      receiver: "partner",
    });
    const terms = (await history()).slice(0, 5);
    expect(fields(terms).sort()).toEqual([
      ["commission", "0", "5000"],
      ["commission_months", "", "3"],
      ["commission_type", "indefinite", "months"],
      ["partner_id", "", "Socio"],
      ["receiver", "agency", "partner"],
    ]);
    expect(new Set(terms.map((r) => r.changed_at)).size).toBe(1);

    // Pasar a única registra el tipo y borra la cantidad.
    await patch({ commission_type: "once" });
    expect(fields((await history()).slice(0, 2)).sort()).toEqual([
      ["commission_months", "3", ""],
      ["commission_type", "months", "once"],
    ]);

    await patch({ partner_id: twin });
    expect(fields((await history()).slice(0, 1))).toEqual([
      ["partner_id", "Socio", "Socio"],
    ]);

    // Lo rechazado no deja historial.
    const before = (await history()).length;
    await patch({ partner_id: inactive });
    await patch({ commission: 60000 });
    await api(`/subscriptions/${id}/status`, { json: { status: "active" } });
    expect((await history()).length).toBe(before);

    await api(`/subscriptions/${id}/status`, { json: { status: "cancelled" } });
    expect(fields((await history()).slice(0, 1))).toEqual([
      ["status", "active", "cancelled"],
    ]);
  });

  it("suscripción inexistente 404 e id inválido 400", async () => {
    const { api } = await asAdmin();
    const missing = await api(`/subscriptions/${crypto.randomUUID()}/history`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      message: "Suscripción no encontrada",
    });
    expect((await api("/subscriptions/no-uuid/history")).status).toBe(400);
  });
});

describe("mensualidades de una suscripción", () => {
  type Installment = {
    due_date: string;
    amount: number;
    status: string;
    display_status: string;
  };

  const daysAgo = (n: number) => bogotaDate(Date.now() - n * 86_400_000);

  // Sin API de escritura: las mensualidades se siembran por SQL.
  async function seed(subscription: string, rows: [number, string][]) {
    await env.DB.batch(
      rows.map(([days, status]) =>
        env.DB.prepare(
          `insert into installments (id, subscription_id, due_date, amount,
           status) values (?, ?, ?, 50000, ?)`,
        ).bind(crypto.randomUUID(), subscription, daysAgo(days), status),
      ),
    );
  }

  it("lista con el estado visible: vencida tras la gracia, anulada si se canceló", async () => {
    const admin = await asAdmin();
    const { api } = admin;
    const base = { ...(await catalog(admin)), price: 50000 };
    const list = async (id: string) =>
      await (
        await api(`/subscriptions/${id}/installments`)
      ).json<Installment[]>();
    const rows: [number, string][] = [
      [0, "to_activate"],
      [30, "pending"],
      [3, "pending"],
      [4, "pending"],
    ];

    const id = await admin.create("subscriptions", base);
    expect(await list(id)).toEqual([]);
    await seed(id, rows);
    const cancelled = await admin.create("subscriptions", base);
    await seed(cancelled, rows);
    await api(`/subscriptions/${cancelled}/status`, {
      json: { status: "cancelled" },
    });

    const listed = await list(id);
    expect(listed.map((i) => [i.due_date, i.display_status])).toEqual([
      [daysAgo(30), "overdue"],
      [daysAgo(4), "overdue"],
      [daysAgo(3), "pending"],
      [daysAgo(0), "to_activate"],
    ]);
    expect(listed[0]).toMatchObject({
      subscription_id: id,
      amount: 50000,
      status: "pending",
    });
    expect((await list(cancelled)).map((i) => i.display_status)).toEqual([
      "voided",
      "voided",
      "voided",
      "voided",
    ]);
  });

  it("la gracia sale de la configuración", async () => {
    const admin = await asAdmin();
    const id = await admin.create("subscriptions", {
      ...(await catalog(admin)),
      price: 50000,
    });
    await seed(id, [[4, "pending"]]);
    const status = async () =>
      (
        await (
          await admin.api(`/subscriptions/${id}/installments`)
        ).json<Installment[]>()
      )[0].display_status;

    await env.DB.exec("update settings set grace_days = 5");
    try {
      expect(await status()).toBe("pending");
    } finally {
      await env.DB.exec("update settings set grace_days = 3");
    }
    expect(await status()).toBe("overdue");
  });

  it("suscripción inexistente 404 e id inválido 400", async () => {
    const { api } = await asAdmin();
    const missing = await api(
      `/subscriptions/${crypto.randomUUID()}/installments`,
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      message: "Suscripción no encontrada",
    });
    expect((await api("/subscriptions/no-uuid/installments")).status).toBe(400);
  });
});

describe("generación diaria (Cron Trigger)", () => {
  // Corre el cron de las 00:00 de Bogotá (05:00 UTC) del día `today`.
  async function generate(today: string) {
    const ctx = createExecutionContext();
    await worker.scheduled(
      createScheduledController({
        cron: "0 5 * * *",
        scheduledTime: Date.parse(`${today}T05:00:00Z`),
      }),
      // El secreto de Better Auth viene de vitest.config.ts, no de `Env`.
      env as never,
      ctx,
    );
    await waitOnExecutionContext(ctx);
  }

  async function setup() {
    const admin = await asAdmin();
    const base = await catalog(admin);
    const subscription = async (cycle_date: string, status?: string) => {
      const id = await admin.create("subscriptions", {
        ...base,
        price: 50000,
        cycle_date,
      });
      if (status) await setStatus(id, status);
      return id;
    };
    const setStatus = async (id: string, status: string) => {
      const res = await admin.api(`/subscriptions/${id}/status`, {
        json: { status },
      });
      expect(res.status, status).toBe(200);
      return res.json<Row>();
    };
    const dues = async (id: string) =>
      (
        await (
          await admin.api(`/subscriptions/${id}/installments`)
        ).json<Row[]>()
      )
        .map((i) => `${i.due_date}:${i.status}`)
        .join(",");
    return { subscription, setStatus, dues, api: admin.api };
  }

  it("la primera nace en cycle_date y recupera los atrasados sin duplicar", async () => {
    const { subscription, dues } = await setup();
    const id = await subscription("2026-03-10");
    const future = await subscription("2026-06-10");

    await generate("2026-03-09");
    expect(await dues(id)).toBe("");
    await generate("2026-03-10");
    expect(await dues(id)).toBe("2026-03-10:to_activate");
    expect(await dues(future)).toBe("");

    await generate("2026-05-20");
    await generate("2026-05-20");
    expect(await dues(id)).toBe(
      "2026-03-10:to_activate,2026-04-10:to_activate,2026-05-10:to_activate",
    );
  });

  it("active genera pending; suspended y cancelled no generan", async () => {
    const { subscription, setStatus, dues } = await setup();
    const active = await subscription("2026-05-01", "active");
    const suspended = await subscription("2026-05-01", "active");
    await setStatus(suspended, "suspended");
    const cancelled = await subscription("2026-05-01", "cancelled");

    await generate("2026-05-20");
    expect(await dues(active)).toBe("2026-05-01:pending");
    expect((await dues(suspended)) + (await dues(cancelled))).toBe("");
  });

  it("activar pasa las to_activate a pending, sin resumed_on", async () => {
    const { subscription, setStatus, dues, api } = await setup();
    const activate = (id: string) =>
      api(`/subscriptions/${id}/status`, { json: { status: "active" } });
    const id = await subscription("2026-03-10");
    await generate("2026-04-10");

    const row = await setStatus(id, "active");
    expect(row.resumed_on).toBeNull();
    expect(await dues(id)).toBe("2026-03-10:pending,2026-04-10:pending");

    // Una transición rechazada no activa nada.
    const cancelled = await subscription("2026-03-10");
    await generate("2026-03-10");
    await setStatus(cancelled, "cancelled");
    expect((await activate(cancelled)).status).toBe(409);
    expect(await dues(cancelled)).toBe("2026-03-10:to_activate");
  });

  it("suspender y reactivar: conserva la deuda y no cobra el hueco", async () => {
    const { subscription, setStatus, dues } = await setup();
    const id = await subscription("2026-01-10", "active");
    await generate("2026-03-10");
    await setStatus(id, "suspended");
    await generate("2026-08-05");
    const debt = "2026-01-10:pending,2026-02-10:pending,2026-03-10:pending";
    expect(await dues(id)).toBe(debt);

    const row = await setStatus(id, "active");
    expect(row.resumed_on).toBe(bogotaDate());
    // Un resumed_on conocido para no depender del reloj.
    await env.DB.prepare(
      "update subscriptions set resumed_on = '2026-08-15' where id = ?",
    )
      .bind(id)
      .run();
    await generate("2026-09-10");
    expect(await dues(id)).toBe(`${debt},2026-09-10:pending`);
  });

  it("copia el precio: cambiarlo después no altera la ya generada", async () => {
    const { subscription } = await setup();
    const id = await subscription("2026-05-01", "active");
    await generate("2026-05-20");
    // El precio no se edita por la API: se cambia por SQL.
    await env.DB.prepare("update subscriptions set price = 60000 where id = ?")
      .bind(id)
      .run();
    await generate("2026-06-01");
    const amounts = await env.DB.prepare(
      "select amount from installments where subscription_id = ? " +
        "order by due_date",
    )
      .bind(id)
      .raw();
    expect(amounts.flat()).toEqual([50000, 60000]);
  });

  it("fin de mes: 31 ene. → 28 feb. → 28 mar.; bisiesto 29 feb.", async () => {
    const { subscription, dues } = await setup();
    const common = await subscription("2027-01-31", "active");
    const leap = await subscription("2028-01-31", "active");

    await generate("2027-03-31");
    expect(await dues(common)).toBe(
      "2027-01-31:pending,2027-02-28:pending,2027-03-28:pending",
    );
    await generate("2028-03-31");
    expect((await dues(leap)).replaceAll(":pending", "")).toBe(
      "2028-01-31,2028-02-29,2028-03-29",
    );
  });

  it("dos corridas a la vez no duplican", async () => {
    const { subscription, dues } = await setup();
    const id = await subscription("2026-01-15", "active");
    await Promise.all([generate("2026-03-20"), generate("2026-03-20")]);
    expect(await dues(id)).toBe(
      "2026-01-15:pending,2026-02-15:pending,2026-03-15:pending",
    );
  });

  it("un fallo a mitad no deja nada y la siguiente corrida recupera", async () => {
    const { subscription, dues } = await setup();
    const first = await subscription("2026-02-01", "active");
    const second = await subscription("2026-02-01", "active");
    // Solo en esta prueba: un trigger que aborta las de `second`.
    const trigger = `fail_${second.replaceAll("-", "")}`;
    await env.DB.exec(
      `create trigger ${trigger} before insert on installments ` +
        `when new.subscription_id = '${second}' ` +
        "begin select raise(abort, 'falla a mitad'); end",
    );
    try {
      await expect(generate("2026-03-01")).rejects.toThrow();
      expect((await dues(first)) + (await dues(second))).toBe("");
    } finally {
      await env.DB.exec(`drop trigger if exists ${trigger}`);
    }
    await generate("2026-03-01");
    const both = "2026-02-01:pending,2026-03-01:pending";
    expect([await dues(first), await dues(second)]).toEqual([both, both]);
  });
});

describe("solo admins", () => {
  const id = crypto.randomUUID();
  const requests = [
    { method: "GET", path: "/api/subscriptions" },
    {
      method: "POST",
      path: "/api/subscriptions",
      json: { client_id: id, product_id: id, price: 1000 },
    },
    {
      method: "PATCH",
      path: `/api/subscriptions/${id}`,
      json: { commission: 0 },
    },
    {
      method: "POST",
      path: `/api/subscriptions/${id}/status`,
      json: { status: "active" },
    },
    { method: "GET", path: `/api/subscriptions/${id}/history` },
    { method: "GET", path: `/api/subscriptions/${id}/installments` },
  ];

  it("sin sesión 401", async () => {
    for (const { path, ...init } of requests) {
      const res = await call(mailbox(), path, { ip: newIp(), ...init });
      expect(res.status, `${init.method} ${path}`).toBe(401);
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
      expect(res.status, `${init.method} ${path}`).toBe(403);
      expect(await res.json()).toEqual({ message: "No tienes acceso." });
    }
  });
});
