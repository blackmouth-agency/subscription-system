import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { bogotaDate } from "../../shared/dates.ts";
import type { Env } from "../../shared/roles.ts";
import { fold, foldSql } from "../../shared/search.ts";
import { displayStatus } from "../subscriptions/service.ts";
import { reminderMessage, type Unpaid, whatsAppPhone } from "./reminder.ts";
import type { Filters } from "./schemas.ts";

type Row = Record<string, unknown>;
type Collection = {
  id: string;
  subscription_id: string;
  client_id: string;
  client_name: string;
  product_id: string;
  product_name: string;
  due_date: string;
  amount: number;
  status: string;
  paid_at: string | null;
};

const factory = createFactory<Env & { Variables: { result: unknown } }>();

// Cobros (antes la vista `collections`): cada mensualidad con su estado
// visible, con `?1` = hoy en Bogotá. to_activate se muestra pending y las
// de una cancelada sin pagar no son cobros. `search` es el nombre del
// cliente plegado para buscar sin acentos.
const collections = `select i.id, i.subscription_id, s.client_id,
    c.name as client_name, s.product_id, p.name as product_name, i.due_date,
    i.amount,
    case i.status when 'to_activate' then 'pending'
      else ${displayStatus} end as status,
    pay.paid_at, ${foldSql("c.name")} as search
  from installments i
    join subscriptions s on s.id = i.subscription_id
    join clients c on c.id = s.client_id
    join products p on p.id = s.product_id
    left join payments pay on pay.id = i.payment_id
  where i.status = 'paid' or s.status <> 'cancelled'`;

// Cobros que cumplen los filtros (`f`), con `?1` hoy y `?2`…`?7` los
// filtros (nulos si no se piden).
const filtered = `with collections as (${collections}),
  f as (select * from collections
    where (?2 is null or client_id = ?2)
      and (?3 is null or product_id = ?3)
      and (?4 is null or status = ?4)
      and (?5 is null or instr(search, ?5) > 0)
      and (?6 is null or due_date >= ?6)
      and (?7 is null or due_date <= ?7))`;

const columns = `id, subscription_id, client_id, client_name, product_id,
  product_name, due_date, amount, status, paid_at`;

const params = (q: Partial<Filters>) => [
  bogotaDate(),
  q.client_id ?? null,
  q.product_id ?? null,
  q.status ?? null,
  q.q ? fold(q.q) : null,
  q.from ?? null,
  q.to ?? null,
];

const statuses = ["paid", "pending", "overdue"];

// Cobrado · Pendiente · Vencido: monto, cantidad y porcentaje del monto
// (redondeado), siempre los tres y en ese orden.
async function summarize(db: D1Database, args: unknown[]) {
  const { results } = await db
    .prepare(
      `${filtered} select status, sum(amount) as amount, count(*) as count
       from f group by status`,
    )
    .bind(...args)
    .all<{ status: string; amount: number; count: number }>();
  const all = results.reduce((sum, r) => sum + r.amount, 0);
  return statuses.map((status) => {
    const { amount = 0, count = 0 } =
      results.find((r) => r.status === status) ?? {};
    const percent = all ? Math.round((100 * amount) / all) : 0;
    return { status, amount, count, percent };
  });
}

// ¿Hay algún cobro, con o sin filtros?
async function any(db: D1Database) {
  const row = await db
    .prepare(`select exists (${collections}) as any`)
    .bind(bogotaDate())
    .first<{ any: number }>();
  return row!.any === 1;
}

// Una página de la lista, más reciente primero, con el total y los
// totales de todo el filtro.
const list = factory.createMiddleware(async (c, next) => {
  const q = c.req.valid("query" as never) as Filters;
  const db = c.env.DB;
  const args = params(q);
  const [page, count] = await db.batch<Row>([
    db
      .prepare(
        `${filtered} select ${columns} from f
         order by due_date desc, id limit ?8 offset ?9`,
      )
      .bind(...args, q.size, (q.page - 1) * q.size),
    db.prepare(`${filtered} select count(*) as n from f`).bind(...args),
  ]);
  c.set("result", {
    any: await any(db),
    total: count.results[0].n,
    totals: await summarize(db, args),
    rows: page.results as Collection[],
  });
  await next();
});

// Los 12 meses del mapa (`YYYY-MM`), del más antiguo al mes en curso de
// Bogotá.
function lastMonths(today: string) {
  const [year, month] = today.split("-").map(Number);
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(year, month - 12 + i, 1));
    return d.toISOString().slice(0, 7);
  });
}

// Mapa: una fila por suscripción (por nombre del cliente) con sus cobros
// de los últimos 12 meses, mes en curso incluido; páginas por suscripción.
// Totales de las mensualidades de esos meses.
const map = factory.createMiddleware(async (c, next) => {
  const q = c.req.valid("query" as never) as Filters;
  const db = c.env.DB;
  const months = lastMonths(bogotaDate());
  const args = params({
    ...q,
    from: `${months[0]}-01`,
    to: `${months[11]}-31`,
  });
  const subs = `${filtered}, subs as (
      select subscription_id, client_id, client_name, product_name
      from f group by subscription_id)`;
  const [page, count] = await db.batch<Row>([
    db
      .prepare(
        `${subs}, page as (select * from subs
           order by client_name collate nocase, subscription_id
           limit ?8 offset ?9)
         select page.*, f.id, substr(f.due_date, 1, 7) as month, f.status
         from page join f using (subscription_id)
         order by page.client_name collate nocase, page.subscription_id,
           f.due_date`,
      )
      .bind(...args, q.size, (q.page - 1) * q.size),
    db.prepare(`${subs} select count(*) as n from subs`).bind(...args),
  ]);
  const rows = new Map<string, Row & { months: Row }>();
  for (const r of page.results) {
    const { id, month, status, ...sub } = r;
    const row =
      rows.get(sub.subscription_id as string) ?? { ...sub, months: {} };
    row.months[month as string] = { id, status };
    rows.set(sub.subscription_id as string, row);
  }
  c.set("result", {
    any: await any(db),
    months,
    total: count.results[0].n,
    totals: await summarize(db, args),
    rows: [...rows.values()],
  });
  await next();
});

// Suscripciones con deuda y sus mensualidades por pagar, de la más antigua
// a la más nueva: el orden en que las cubre un pago.
const payable = factory.createMiddleware(async (c, next) => {
  const { results } = await c.env.DB
    .prepare(
      `${filtered} select subscription_id, client_name, product_name, id,
         due_date, amount, status
       from f where status <> 'paid'
       order by client_name collate nocase, product_name collate nocase,
         subscription_id, due_date`,
    )
    .bind(...params({}))
    .all<Collection>();
  const debts = new Map<string, Row & { installments: Row[] }>();
  for (const { subscription_id, client_name, product_name, ...i } of results) {
    const debt = debts.get(subscription_id) ?? {
      subscription_id,
      client_name,
      product_name,
      installments: [],
    };
    const { id, due_date, amount, status } = i;
    debt.installments.push({ id, due_date, amount, status });
    debts.set(subscription_id, debt);
  }
  c.set("result", [...debts.values()]);
  await next();
});

// Clientes y productos que tienen cobros: las opciones de los filtros.
const options = factory.createMiddleware(async (c, next) => {
  const db = c.env.DB;
  const today = bogotaDate();
  const [clients, products] = await db.batch<Row>([
    db
      .prepare(
        `select distinct client_id as id, client_name as name
         from (${collections}) order by name collate nocase, id`,
      )
      .bind(today),
    db
      .prepare(
        `select distinct product_id as id, product_name as name
         from (${collections}) order by name collate nocase, id`,
      )
      .bind(today),
  ]);
  c.set("result", {
    clients: clients.results,
    products: products.results,
  });
  await next();
});

// Aviso por WhatsApp de una suscripción: su deuda (no pagadas, con el
// estado visible) y el teléfono del cliente. Solo lee.
const reminder = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as { id: string };
  const db = c.env.DB;
  const [subs, installments] = await db.batch<Row>([
    db
      .prepare(
        `select s.status, c.name, c.contact_name, c.phone,
           p.name as product_name
         from subscriptions s
           join clients c on c.id = s.client_id
           join products p on p.id = s.product_id
         where s.id = ?`,
      )
      .bind(id),
    db
      .prepare(
        `select i.due_date, i.amount, ${displayStatus} as display_status
         from installments i join subscriptions s on s.id = i.subscription_id
         where i.subscription_id = ?2 and i.status <> 'paid'
         order by i.due_date`,
      )
      .bind(bogotaDate(), id),
  ]);
  const sub = subs.results[0] as Record<string, string> | undefined;
  if (!sub) {
    throw new HTTPException(404, { message: "Suscripción no encontrada" });
  }
  if (sub.status === "cancelled") {
    throw new HTTPException(409, { message: "La suscripción está cancelada" });
  }
  const unpaid = installments.results as Unpaid[];
  if (unpaid.length === 0) {
    throw new HTTPException(409, {
      message: "No hay mensualidades por pagar",
    });
  }
  const phone = whatsAppPhone(sub.phone);
  if (!phone) {
    throw new HTTPException(422, {
      message: "El cliente no tiene un teléfono válido para WhatsApp",
    });
  }
  const message = reminderMessage(
    sub.contact_name.trim() || sub.name,
    sub.product_name,
    unpaid,
  );
  c.set("result", {
    phone,
    message,
    url: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
  });
  await next();
});

export const service = { factory, list, map, payable, options, reminder };
