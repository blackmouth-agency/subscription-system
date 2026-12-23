// #78: Pago manual de Mensualidades con su Reparto, por HTTP y solo admins.
// Porta la intención de payments.test.sql (pgTAP) y de api.test.ts (Deno):
// mismas reglas y mensajes 409 que `register_payment`. Cada flujo de dinero
// con reintento, concurrencia y fallo a mitad (ADR 0001). Cada prueba crea
// sus propios datos.
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { atOnce } from "./concurrency.ts";
import { call, mailbox, newIp, signedInAdmin } from "./helpers.ts";

type Row = Record<string, unknown>;

const bogotaDate = (ms = Date.now()) =>
  new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

// Mensualidades hasta `today` (Bogotá), con el Cron Trigger diario.
async function generate(today: string) {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController({
      cron: "0 5 * * *",
      scheduledTime: Date.parse(`${today}T05:00:00Z`),
    }),
    env as never,
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

// Admin con sesión, cliente y producto nuevos. `subscription` crea una
// suscripción (precio 10000 salvo otro) y sus mensualidades hasta
// `until`; `pay` registra un pago con una clave nueva salvo otra.
async function setup() {
  const mail = mailbox();
  const ip = newIp();
  const admin = await signedInAdmin(mail, ip);
  const api = (
    path: string,
    init: { method?: string; json?: unknown; headers?: HeadersInit } = {},
  ) => call(mail, `/api${path}`, { ip, cookie: admin.cookie, ...init });
  const create = async (resource: string, json: unknown) =>
    (await (await api(`/${resource}`, { json })).json<Row>()).id as string;
  const client_id = await create("clients", { name: "Acme" });
  const product_id = await create("products", { name: "P", price: 10000 });
  const partner = await create("partners", { name: "Socio" });

  const subscription = async (
    { until = "2026-03-10", status = "", ...fields }: Row & {
      until?: string;
      status?: string;
    } = {},
  ) => {
    const id = await create("subscriptions", {
      client_id,
      product_id,
      price: 10000,
      cycle_date: "2026-01-10",
      ...fields,
    });
    if (status) await setStatus(id, status);
    await generate(until);
    return id;
  };
  const setStatus = async (id: string, status: string) => {
    const res = await api(`/subscriptions/${id}/status`, { json: { status } });
    expect(res.status, status).toBe(200);
  };
  const pay = (
    id: string,
    json: Row,
    key: string | null = crypto.randomUUID(),
  ) =>
    api(`/subscriptions/${id}/payments`, {
      json: { paid_at: "2026-03-10", method: "transfer", ...json },
      headers: key ? { "idempotency-key": key } : {},
    });
  // `due_date:status:commission:agency` de cada mensualidad, por fecha.
  const dues = async (id: string) =>
    (
      await env.DB.prepare(
        `select due_date, status, commission_amount, agency_amount
         from installments where subscription_id = ? order by due_date`,
      )
        .bind(id)
        .raw()
    )
      .map((r) => r.map((v) => v ?? "").join(":"))
      .join(",");
  const subscriptionRow = async (id: string) =>
    (await (await api(`/subscriptions?client_id=${client_id}`)).json<Row[]>())
      .find((s) => s.id === id)!;
  return {
    ...admin,
    api,
    partner,
    subscription,
    setStatus,
    pay,
    dues,
    subscriptionRow,
  };
}

describe("pago manual", () => {
  it("paga las más antiguas y el primer pago activa la suscripción", async () => {
    const { subscription, pay, dues, subscriptionRow, api, email } =
      await setup();
    const id = await subscription();

    const res = await pay(id, { amount: 20000, reference: "ref-1" });
    expect(res.status).toBe(201);
    const payment = await res.json<Row & { installments: Row[] }>();
    expect(payment).toMatchObject({
      subscription_id: id,
      amount: 20000,
      paid_at: "2026-03-10",
      method: "transfer",
      reference: "ref-1",
      receiver: "agency",
      partner_id: null,
    });
    expect(payment.installments.map((i) => [i.due_date, i.status])).toEqual([
      ["2026-01-10", "paid"],
      ["2026-02-10", "paid"],
    ]);
    // La tercera ya no espera activación: queda pending.
    expect(await dues(id)).toBe(
      "2026-01-10:paid:0:10000,2026-02-10:paid:0:10000," +
        "2026-03-10:pending::",
    );
    expect((await subscriptionRow(id)).status).toBe("active");
    // Estado visible: pagadas y la tercera, vencida tras la gracia.
    const list = await (
      await api(`/subscriptions/${id}/installments`)
    ).json<Row[]>();
    expect(list.map((i) => i.display_status)).toEqual([
      "paid",
      "paid",
      "overdue",
    ]);
    expect(list[0]).toMatchObject({
      payment_id: payment.id,
      commission_amount: 0,
      agency_amount: 10000,
    });
    const history = await (
      await api(`/subscriptions/${id}/history`)
    ).json<Row[]>();
    expect(history).toMatchObject([
      {
        field: "status",
        old_value: "pending",
        new_value: "active",
        changed_by_email: email,
      },
    ]);
  });

  it("repetir la clave devuelve el original sin pagar otra vez", async () => {
    const { subscription, pay, dues } = await setup();
    const id = await subscription();
    const other = await subscription();
    const key = crypto.randomUUID();

    const first = await (await pay(id, { amount: 10000 }, key)).json<Row>();
    const again = await pay(id, { amount: 10000 }, key);
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(first);
    expect(await dues(id)).toBe(
      "2026-01-10:paid:0:10000,2026-02-10:pending::,2026-03-10:pending::",
    );

    // La clave no sirve para otra suscripción.
    const reused = await pay(other, { amount: 10000 }, key);
    expect(reused.status).toBe(409);
    expect(await reused.json()).toEqual({
      message: "La clave de idempotencia ya se usó",
    });
    expect(await dues(other)).not.toContain("paid");
  });

  it("solo mensualidades completas, nunca dos veces la misma", async () => {
    const { subscription, pay, dues } = await setup();
    const id = await subscription();
    const expect409 = async (amount: number, message: string) => {
      const res = await pay(id, { amount });
      expect(res.status, String(amount)).toBe(409);
      expect(await res.json()).toEqual({ message });
    };
    const incomplete = "El importe no corresponde a mensualidades completas";

    await expect409(15000, incomplete);
    await expect409(40000, incomplete);
    expect(await dues(id)).not.toContain("paid");
    expect((await pay(id, { amount: 30000 })).status).toBe(201);
    await expect409(10000, "No hay mensualidades por pagar");
  });

  it("cancelada rechaza; suspendida acepta y sigue suspendida", async () => {
    const { subscription, setStatus, pay, dues, subscriptionRow, api } =
      await setup();
    const cancelled = await subscription({ status: "cancelled" });
    const suspended = await subscription({ status: "active" });
    await setStatus(suspended, "suspended");

    const res = await pay(cancelled, { amount: 10000 });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      message: "La suscripción está cancelada",
    });

    // Suspendida tras generar: sus mensualidades se siguen debiendo.
    expect((await pay(suspended, { amount: 10000 })).status).toBe(201);
    expect((await subscriptionRow(suspended)).status).toBe("suspended");
    expect(await dues(suspended)).toMatch(/^2026-01-10:paid/);

    // Cancelada después de pagar: lo pagado sigue pagado; lo demás, anulado.
    await setStatus(suspended, "cancelled");
    const list = await (
      await api(`/subscriptions/${suspended}/installments`)
    ).json<Row[]>();
    expect(list.map((i) => i.display_status)).toEqual([
      "paid",
      "voided",
      "voided",
    ]);

    const missing = await pay(crypto.randomUUID(), { amount: 10000 });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      message: "Suscripción no encontrada",
    });
  });

  it("datos inválidos: 400", async () => {
    const { subscription, pay } = await setup();
    const id = await subscription();
    const valid = { amount: 10000 };
    const cases: [string, Row, string | null][] = [
      [id, valid, null],
      [id, valid, "no-uuid"],
      ["no-uuid", valid, crypto.randomUUID()],
      [id, { amount: 0 }, crypto.randomUUID()],
      [id, { amount: 1.5 }, crypto.randomUUID()],
      [id, { ...valid, method: "card" }, crypto.randomUUID()],
      [id, { ...valid, paid_at: "2999-01-01" }, crypto.randomUUID()],
      [id, { ...valid, paid_at: "2026-02-30" }, crypto.randomUUID()],
      [id, { ...valid, reference: "x".repeat(201) }, crypto.randomUUID()],
    ];
    for (const [path, json, key] of cases) {
      const res = await pay(path, json, key);
      expect(res.status, JSON.stringify([path, json, key])).toBe(400);
    }
    // Hoy (Bogotá) sí vale.
    const today = await pay(id, { ...valid, paid_at: bogotaDate() });
    expect(today.status).toBe(201);
  });

  it("Reparto según el Acuerdo: months, once e indefinite", async () => {
    const { subscription, partner, pay, dues, api } = await setup();
    const agreement = (commission_type: string, extra: Row = {}) => ({
      partner_id: partner,
      commission: 3000,
      commission_type,
      ...extra,
    });

    // months con N = 2 y un pago de 3 meses; receptor y socio copiados.
    const months = await subscription(
      agreement("months", { commission_months: 2, receiver: "partner" }),
    );
    const res = await pay(months, { amount: 30000 });
    expect(await res.json()).toMatchObject({
      receiver: "partner",
      partner_id: partner,
    });
    const split =
      "2026-01-10:paid:3000:7000,2026-02-10:paid:3000:7000," +
      "2026-03-10:paid:0:10000";
    expect(await dues(months)).toBe(split);
    // Un cambio posterior del Acuerdo no altera lo pagado.
    await api(`/subscriptions/${months}`, {
      method: "PATCH",
      json: { commission: 5000 },
    });
    expect(await dues(months)).toBe(split);

    // once: solo la primera, también entre pagos distintos.
    const once = await subscription(agreement("once"));
    await pay(once, { amount: 10000 });
    await pay(once, { amount: 10000 });
    expect(await dues(once)).toBe(
      "2026-01-10:paid:3000:7000,2026-02-10:paid:0:10000," +
        "2026-03-10:pending::",
    );

    // months cuenta las ya pagadas con comisión en pagos anteriores.
    const later = await subscription(
      agreement("months", { commission_months: 2 }),
    );
    await pay(later, { amount: 10000 });
    await pay(later, { amount: 20000 });
    expect(await dues(later)).toBe(split);

    // indefinite: la comisión no supera la mensualidad (sembrada en SQL:
    // por HTTP el precio nunca queda bajo la comisión).
    const indefinite = await subscription(agreement("indefinite"));
    await env.DB.prepare(
      `update installments set amount = 2000
       where subscription_id = ? and due_date = '2026-01-10'`,
    )
      .bind(indefinite)
      .run();
    await pay(indefinite, { amount: 12000 });
    expect(await dues(indefinite)).toBe(
      "2026-01-10:paid:2000:0,2026-02-10:paid:3000:7000," +
        "2026-03-10:pending::",
    );
  });
});

describe("reintento, concurrencia y fallo a mitad", () => {
  const paymentsOf = async (id: string) =>
    (
      await env.DB.prepare(
        "select count(*) as n from payments where subscription_id = ?",
      )
        .bind(id)
        .first<{ n: number }>()
    )!.n;

  it("la misma clave a la vez: un solo pago, ambas 201", async () => {
    const { subscription, pay, dues } = await setup();
    const id = await subscription();
    const key = crypto.randomUUID();
    const [a, b] = await atOnce([
      () => pay(id, { amount: 10000 }, key),
      () => pay(id, { amount: 10000 }, key),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await a.json<Row>()).id).toBe((await b.json<Row>()).id);
    expect(await paymentsOf(id)).toBe(1);
    expect(await dues(id)).toMatch(/^2026-01-10:paid:0:10000,2026-02-10:pend/);
  });

  // Suscripciones ya activas: el primer pago no cambia su estado y la
  // carrera es solo por las mensualidades.
  it("dos pagos a la vez cubren meses distintos y una sola comisión once", async () => {
    const { subscription, partner, pay, dues } = await setup();
    const id = await subscription({
      status: "active",
      partner_id: partner,
      commission: 3000,
      commission_type: "once",
    });
    const [a, b] = await atOnce([
      () => pay(id, { amount: 10000 }),
      () => pay(id, { amount: 10000 }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await paymentsOf(id)).toBe(2);
    expect(await dues(id)).toBe(
      "2026-01-10:paid:3000:7000,2026-02-10:paid:0:10000," +
        "2026-03-10:pending::",
    );
  });

  it("dos pagos a la vez por la última mensualidad: uno 201, otro 409", async () => {
    const { subscription, pay, dues } = await setup();
    const id = await subscription({ status: "active", until: "2026-01-10" });
    const [a, b] = await atOnce([
      () => pay(id, { amount: 10000 }),
      () => pay(id, { amount: 10000 }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const rejected = a.status === 409 ? a : b;
    expect(await rejected.json()).toEqual({
      message: "No hay mensualidades por pagar",
    });
    expect(await paymentsOf(id)).toBe(1);
    expect(await dues(id)).toBe("2026-01-10:paid:0:10000");
  });

  it("un fallo a mitad no deja nada y el reintento paga una vez", async () => {
    const { subscription, pay, dues, subscriptionRow, api } = await setup();
    const id = await subscription();
    const [, second] = (
      await env.DB.prepare(
        "select id from installments where subscription_id = ? " +
          "order by due_date",
      )
        .bind(id)
        .raw()
    ).flat() as string[];
    // Solo en esta prueba: un trigger que aborta el pago de la segunda.
    const trigger = `fail_${second.replaceAll("-", "")}`;
    await env.DB.exec(
      `create trigger ${trigger} before update on installments ` +
        `when new.id = '${second}' and new.status = 'paid' ` +
        "begin select raise(abort, 'falla a mitad'); end",
    );
    const key = crypto.randomUUID();
    try {
      const failed = await pay(id, { amount: 20000 }, key);
      expect(failed.status).toBe(500);
      expect(await paymentsOf(id)).toBe(0);
      expect(await dues(id)).not.toContain("paid");
      expect((await subscriptionRow(id)).status).toBe("pending");
      const history = await api(`/subscriptions/${id}/history`);
      expect(await history.json()).toEqual([]);
    } finally {
      await env.DB.exec(`drop trigger if exists ${trigger}`);
    }
    expect((await pay(id, { amount: 20000 }, key)).status).toBe(201);
    expect((await pay(id, { amount: 20000 }, key)).status).toBe(201);
    expect(await paymentsOf(id)).toBe(1);
    expect(await dues(id)).toBe(
      "2026-01-10:paid:0:10000,2026-02-10:paid:0:10000," +
        "2026-03-10:pending::",
    );
    expect((await subscriptionRow(id)).status).toBe("active");
  });

  it("pago y cambio del Acuerdo a la vez: Reparto y socio de uno solo", async () => {
    const { subscription, partner, pay, dues, api } = await setup();
    for (let run = 0; run < 3; run++) {
      const id = await subscription({
        status: "active",
        partner_id: partner,
        commission: 3000,
        receiver: "partner",
      });
      const [paid] = await atOnce([
        () => pay(id, { amount: 10000 }),
        () =>
          api(`/subscriptions/${id}`, {
            method: "PATCH",
            json: { partner_id: null, commission: 0, receiver: "agency" },
          }),
      ]);
      const payment = await paid.json<Row>();
      const first = (await dues(id)).split(",")[0];
      // Antes del cambio: socio y comisión; después: agencia y sin comisión.
      expect([payment.partner_id, payment.receiver, first]).toEqual(
        payment.partner_id
          ? [partner, "partner", "2026-01-10:paid:3000:7000"]
          : [null, "agency", "2026-01-10:paid:0:10000"],
      );
    }
  });

  // Sin depender del azar de `atOnce`: el Acuerdo cambia justo antes del
  // primer `batch` que inserta el pago, después de la lectura. La guarda
  // `version` lo rechaza y el reintento usa el Acuerdo nuevo.
  it("Acuerdo cambiado entre la lectura y el batch: Reparto del nuevo", async () => {
    const { subscription, partner, pay, dues } = await setup();
    const id = await subscription({
      status: "active",
      partner_id: partner,
      commission: 3000,
      receiver: "partner",
    });
    const proto = Object.getPrototypeOf(env.DB);
    const batch = proto.batch;
    let changed = false;
    proto.batch = async function (
      this: D1Database,
      statements: (D1PreparedStatement & { statement?: string })[],
    ) {
      const inserts = statements[0]?.statement?.includes(
        "insert into payments",
      );
      if (inserts && !changed) {
        changed = true;
        await env.DB.prepare(
          `update subscriptions
           set partner_id = null, commission = 0, receiver = 'agency'
           where id = ?`,
        )
          .bind(id)
          .run();
      }
      return batch.call(this, statements);
    };
    try {
      const res = await pay(id, { amount: 10000 });
      expect(res.status).toBe(201);
      expect(changed).toBe(true);
      const payment = await res.json<Row>();
      expect([payment.partner_id, payment.receiver]).toEqual([
        null,
        "agency",
      ]);
      expect((await dues(id)).split(",")[0]).toBe("2026-01-10:paid:0:10000");
    } finally {
      proto.batch = batch;
    }
  });
});

