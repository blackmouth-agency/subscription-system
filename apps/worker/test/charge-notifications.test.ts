// #80: aviso `charge.paid` a Lazefore sobre D1. Porta
// charge-notifications.test.ts (Deno) y charge_notifications.test.sql
// (pgTAP): el aviso queda en el mismo `batch` que paga el cobro y el Cron
// Trigger de cada minuto lo envía firmado, con reintentos. Wompi y Lazefore
// son simulados (test/wompi.ts, test/lazefore.ts). Otras pruebas de este
// archivo dejan avisos: cada una mira solo los de su pedido.
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApiKeySql } from "../scripts/api-key-sql.ts";
import worker from "../src/index.ts";
import { atOnce } from "./concurrency.ts";
import { call, mailbox, newIp, signedInAdmin } from "./helpers.ts";
import { hmacHex, useFakeLazefore } from "./lazefore.ts";
import {
  newCharge,
  signedEvent,
  transaction,
  useFakeWompi,
} from "./wompi.ts";

const wompi = useFakeWompi();
const lazefore = useFakeLazefore();

const minute = 60_000;

// El Cron Trigger de cada minuto, como lo dispara Cloudflare a la hora
// `scheduledTime`.
async function dispatch(scheduledTime = Date.now(), vars = {}) {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController({ cron: "* * * * *", scheduledTime }),
    { ...env, ...vars } as never,
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

// La conciliación diaria (Cron Trigger de las 06:00 UTC).
async function reconcileCron() {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController({ cron: "0 6 * * *" }),
    env as never,
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

const sendEvent = async (event: unknown) => {
  const res = await call(mailbox(), "/api/wompi/events", {
    ip: newIp(),
    json: event,
  });
  expect(res.status).toBe(200);
};

// Cobro de Lazefore que Wompi aprobó por el webhook.
async function paidCharge(amount = 1500) {
  const charge = await newCharge(amount);
  const tx = charge.tx();
  await sendEvent(await signedEvent(tx));
  return { ...charge, paid: tx };
}

const notificationsOf = async (chargeId: string) =>
  (
    await env.DB.prepare(`select id, attempts, last_attempt_at,
        next_attempt_at, last_error, delivered_at, failed_at
      from charge_notifications where charge_id = ?1 order by created_at`)
      .bind(chargeId).all<Record<string, string | number | null>>()
  ).results;

describe("aviso de pago a Lazefore", () => {
  it("el pago aprobado llega a Lazefore firmado, una sola vez", async () => {
    const charge = await paidCharge(250_000);

    await dispatch();

    const [delivery] = lazefore.of(charge.orderId);
    expect(delivery.path).toBe("/api/payments/events");
    expect(delivery.contentType).toBe("application/json");
    const [notification] = await notificationsOf(charge.id);
    expect(delivery.body).toEqual({
      id: notification.id,
      type: "charge.paid",
      created_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
      data: {
        charge_id: charge.id,
        source: "lazefore",
        external_order_id: charge.orderId,
        amount: 250_000,
        currency: "COP",
      },
    });

    // t=<segundos>,v1=<HMAC-SHA256 hex de "<t>.<cuerpo>">
    const match = delivery.signature!.match(/^t=(\d+),v1=([0-9a-f]{64})$/);
    expect(match).not.toBeNull();
    expect(Math.abs(Number(match![1]) - Date.now() / 1000)).toBeLessThan(60);
    expect(match![2]).toBe(
      await hmacHex(env.LAZEFORE_EVENTS_SECRET, `${match![1]}.${delivery.raw}`),
    );

    await dispatch(Date.now() + 2 * minute);
    expect(lazefore.of(charge.orderId)).toHaveLength(1);
    const [row] = await notificationsOf(charge.id);
    expect(row).toMatchObject({ attempts: 1, last_error: null });
    expect(row.delivered_at).not.toBeNull();
    expect(row.next_attempt_at).toBeNull();
  });

  it("si Lazefore no lo recibe, se reintenta a su hora hasta que llegue", async () => {
    const charge = await paidCharge();
    const t0 = Date.now();
    lazefore.status = 500;

    await dispatch(t0);
    let [row] = await notificationsOf(charge.id);
    expect(row).toMatchObject({
      attempts: 1,
      last_error: "HTTP 500",
      delivered_at: null,
      failed_at: null,
    });
    // El primer reintento va en un minuto.
    expect(Date.parse(row.next_attempt_at as string) - t0).toBe(minute);

    // Antes de su hora no se reintenta.
    lazefore.status = 200;
    await dispatch(t0 + minute - 1000);
    expect(lazefore.of(charge.orderId)).toHaveLength(1);

    await dispatch(t0 + minute);
    [row] = await notificationsOf(charge.id);
    expect(row).toMatchObject({ attempts: 2, last_error: null });
    expect(row.delivered_at).not.toBeNull();
    const [first, second] = lazefore.of(charge.orderId);
    expect(second.body.id).toBe(first.body.id);
    expect(second.raw).toBe(first.raw);
  });

  it("los reintentos se espacian 1, 2, 4… minutos, hasta una hora", async () => {
    const charge = await paidCharge();
    lazefore.status = 503;
    let time = Date.now();
    const waits = [];
    for (let i = 0; i < 9; i++) {
      await dispatch(time);
      const [row] = await notificationsOf(charge.id);
      const next = Date.parse(row.next_attempt_at as string);
      waits.push((next - time) / minute);
      time = next;
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
    expect(lazefore.of(charge.orderId)).toHaveLength(9);
  });

  for (const status of [404, 409]) {
    it(`si Lazefore lo rechaza (${status}), falla y no se reintenta`, async () => {
      const charge = await paidCharge();
      lazefore.status = status;

      await dispatch();
      const [row] = await notificationsOf(charge.id);
      expect(row).toMatchObject({
        attempts: 1,
        last_error: `HTTP ${status}`,
        delivered_at: null,
        next_attempt_at: null,
      });
      expect(row.failed_at).not.toBeNull();

      // Ni horas después se vuelve a enviar.
      lazefore.status = 200;
      await dispatch(Date.now() + 120 * minute);
      expect(lazefore.of(charge.orderId)).toHaveLength(1);
      expect((await notificationsOf(charge.id))[0].delivered_at).toBeNull();
    });
  }

  it("si Lazefore no responde, el error queda para reintentar", async () => {
    const charge = await paidCharge();
    lazefore.down = true;

    await dispatch();
    const [row] = await notificationsOf(charge.id);
    expect(row).toMatchObject({ attempts: 1, delivered_at: null });
    expect(row.last_error).toMatch(/Network connection lost/);
    expect(row.next_attempt_at).not.toBeNull();

    lazefore.down = false;
    await dispatch(Date.now() + minute);
    expect((await notificationsOf(charge.id))[0].delivered_at).not.toBeNull();
  });

  it("sin la configuración de Lazefore no reclama avisos", async () => {
    const charge = await paidCharge();
    for (const vars of [
      { LAZEFORE_EVENTS_URL: "" },
      { LAZEFORE_EVENTS_SECRET: "" },
    ]) {
      await expect(dispatch(Date.now(), vars)).rejects.toThrow(
        /Falta LAZEFORE_EVENTS_URL o LAZEFORE_EVENTS_SECRET/,
      );
    }
    expect((await notificationsOf(charge.id))[0].attempts).toBe(0);
    expect(lazefore.deliveries).toEqual([]);
  });

  it("un pago deja un solo aviso aunque Wompi repita el evento", async () => {
    const charge = await newCharge();
    const event = await signedEvent(charge.tx());
    await sendEvent(event);
    await sendEvent(event);

    expect(await notificationsOf(charge.id)).toHaveLength(1);
    await dispatch();
    expect(lazefore.of(charge.orderId)).toHaveLength(1);
  });

  it("rechazos, revisión y anulación no avisan; volver a pagar sí", async () => {
    const declined = await newCharge();
    for (const status of ["PENDING", "DECLINED", "ERROR"]) {
      await sendEvent(await signedEvent(declined.tx({ status })));
    }
    const review = await newCharge();
    await sendEvent(await signedEvent(review.tx({ amount_in_cents: 100 })));
    expect(await notificationsOf(declined.id)).toEqual([]);
    expect(await notificationsOf(review.id)).toEqual([]);

    // Pagado, anulado y pagado otra vez con un enlace nuevo: dos avisos,
    // cada uno con su evento.
    const charge = await paidCharge();
    await sendEvent(await signedEvent({ ...charge.paid, status: "VOIDED" }));
    expect(await notificationsOf(charge.id)).toHaveLength(1);
    const linkId = await charge.renew();
    expect(linkId).not.toBe(charge.linkId);
    await sendEvent(await signedEvent(transaction(linkId, charge.amount)));
    expect(await notificationsOf(charge.id)).toHaveLength(2);

    await dispatch();
    const ids = lazefore.of(charge.orderId).map((d) => d.body.id);
    expect(new Set(ids).size).toBe(2);
    expect(lazefore.of(declined.orderId)).toEqual([]);
    expect(lazefore.of(review.orderId)).toEqual([]);
  });

  it("un doble pago avisa solo el primero", async () => {
    const charge = await paidCharge();
    await sendEvent(await signedEvent(charge.tx()));
    const status = await env.DB.prepare(
      "select status, review_reason from charges where id = ?1",
    ).bind(charge.id).first();
    expect(status).toEqual({
      status: "review",
      review_reason: "double_payment",
    });
    expect(await notificationsOf(charge.id)).toHaveLength(1);
  });

  it("un pago recuperado por la conciliación también avisa", async () => {
    const charge = await newCharge();
    wompi.transactions.push(charge.tx());
    await reconcileCron();

    await dispatch();
    const [delivery] = lazefore.of(charge.orderId);
    expect(delivery.body).toMatchObject({
      type: "charge.paid",
      data: { charge_id: charge.id, amount: charge.amount },
    });
  });

  it("dos despachos a la vez envían cada aviso una sola vez", async () => {
    const charges = await Promise.all([paidCharge(), paidCharge()]);
    const time = Date.now();

    await atOnce([() => dispatch(time), () => dispatch(time)]);

    for (const charge of charges) {
      expect(lazefore.of(charge.orderId)).toHaveLength(1);
      expect(await notificationsOf(charge.id)).toMatchObject([
        { attempts: 1, last_error: null },
      ]);
    }
  });

  it("dos aprobaciones a la vez dejan un solo aviso", async () => {
    const same = await newCharge();
    const event = await signedEvent(same.tx());
    await atOnce([() => sendEvent(event), () => sendEvent(event)]);
    expect(await notificationsOf(same.id)).toHaveLength(1);

    const twice = await newCharge();
    const a = await signedEvent(twice.tx());
    const b = await signedEvent(twice.tx());
    await atOnce([() => sendEvent(a), () => sendEvent(b)]);
    expect(await notificationsOf(twice.id)).toHaveLength(1);
  });

  it("si el aviso no se puede guardar, tampoco el pago; el reintento sí", async () => {
    const charge = await newCharge();
    const event = await signedEvent(charge.tx());

    await failing(
      `before insert on charge_notifications
        when new.charge_id = '${charge.id}'`,
      async () => {
        const res = await call(mailbox(), "/api/wompi/events", {
          ip: newIp(),
          json: event,
        });
        expect(res.status).toBe(500);
      },
    );
    const before = await env.DB.prepare(`select c.status,
        (select count(*) from wompi_events where charge_id = c.id) events
      from charges c where c.id = ?1`).bind(charge.id).first();
    expect(before).toEqual({ status: "pending", events: 0 });

    await sendEvent(event);
    expect(await notificationsOf(charge.id)).toHaveLength(1);
    expect(
      (await env.DB.prepare("select status from charges where id = ?1")
        .bind(charge.id).first())!.status,
    ).toBe("paid");
  });

  it("si no se pudo anotar la entrega, se reenvía a su hora con el mismo id", async () => {
    const charge = await paidCharge();
    const [{ id }] = await notificationsOf(charge.id);
    const t0 = Date.now();

    await failing(
      `before update of delivered_at on charge_notifications
        when new.id = '${id}' and new.delivered_at is not null`,
      () => dispatch(t0),
    );
    expect(lazefore.of(charge.orderId)).toHaveLength(1);
    expect((await notificationsOf(charge.id))[0].delivered_at).toBeNull();

    await dispatch(t0 + minute);
    const [first, second] = lazefore.of(charge.orderId);
    expect(second.body.id).toBe(first.body.id);
    expect((await notificationsOf(charge.id))[0].delivered_at).not.toBeNull();
  });
});

describe("avisos de pago para el admin", () => {
  it("el admin ve los fallidos con su error; nadie más", async () => {
    const charge = await paidCharge();
    lazefore.status = 409;
    await dispatch();
    const pending = await paidCharge();
    const [notification] = await notificationsOf(charge.id);

    const mail = mailbox();
    const ip = newIp();
    const admin = await signedInAdmin(mail, ip);
    const list = (query: string, init = {}) =>
      call(mail, `/api/charge-notifications${query}`, { ip, ...init });

    const res = await list("?status=failed", { cookie: admin.cookie });
    expect(res.status).toBe(200);
    const { rows } = await res.json<{ rows: Record<string, unknown>[] }>();
    expect(rows.find((r) => r.id === notification.id)).toEqual({
      id: notification.id,
      charge_id: charge.id,
      external_order_id: charge.orderId,
      amount: charge.amount,
      status: "failed",
      attempts: 1,
      last_error: "HTTP 409",
      created_at: expect.any(String),
      last_attempt_at: expect.any(String),
      next_attempt_at: null,
      delivered_at: null,
      failed_at: expect.any(String),
    });
    expect(rows.every((r) => r.status === "failed")).toBe(true);
    expect(rows.some((r) => r.charge_id === pending.id)).toBe(false);

    const all = await (await list("", { cookie: admin.cookie }))
      .json<{ rows: { charge_id: string; status: string }[] }>();
    expect(all.rows.find((r) => r.charge_id === pending.id)!.status)
      .toBe("pending");

    expect((await list("?status=otro", { cookie: admin.cookie })).status)
      .toBe(400);
    expect((await list("")).status).toBe(401);
    await env.DB.prepare("delete from admins where user_id = ?1")
      .bind(admin.userId).run();
    expect((await list("", { cookie: admin.cookie })).status).toBe(403);
    const { key, sql } = await createApiKeySql({ name: "Lazefore" });
    await env.DB.exec(sql);
    expect((await list("", { headers: { "x-api-key": key } })).status)
      .toBe(403);
  });
});

// Falla inducida solo desde la prueba (patrón de spikes/d1-local): mientras
// corre `during`, un trigger `<when>` aborta la sentencia. Se retira
// siempre, aunque falle una aserción.
async function failing(when: string, during: () => Promise<unknown>) {
  const name = `fail_${crypto.randomUUID().replaceAll("-", "")}`;
  await env.DB.prepare(`create trigger ${name} ${when}
    begin select raise(abort, 'fallo inducido'); end`).run();
  try {
    await during();
  } finally {
    await env.DB.prepare(`drop trigger if exists ${name}`).run();
  }
}
