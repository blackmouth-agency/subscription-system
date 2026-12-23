import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import type { Env } from "../../shared/roles.ts";
import { currentLinkSql, ensureLink } from "./links.ts";
import type { CreateCharge, ListCharges } from "./schemas.ts";

type Client = { name: string; email: string; type: string };

export type Charge = {
  id: string;
  source: string;
  external_order_id: string;
  concept: string;
  amount: number;
  currency: string;
  status: string;
  review_reason: string | null;
  created_at: string;
  // Enlace de pago vigente de Wompi; null si no hay o el cobro no está
  // pending.
  link: { id: string; url: string; expires_at: string } | null;
  client: Client;
};

type ChargeRequest = {
  charge_id: string;
  source: string;
  external_order_id: string;
  concept: string;
  amount: number;
  currency: string;
  client_name: string;
  client_email: string;
  client_type: string;
  redirect_url: string | null;
};

const factory = createFactory<
  Env & { Variables: { charge: Charge; created: boolean; result: unknown } }
>();

const notFound = () =>
  new HTTPException(404, { message: "Cobro no encontrado" });

// Minúsculas y sin acentos: la búsqueda del listado (SQLite no tiene
// unaccent).
export const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// Con `apiKeyId`, solo si lo creó esa clave de API (si no, 404).
async function readCharge(db: D1Database, id: string, apiKeyId?: string) {
  const row = await db
    .prepare(`select c.id, c.source, c.external_order_id, c.concept,
        c.amount, c.currency, c.status, c.review_reason, c.created_at,
        cl.name as client_name, cl.email as client_email,
        cl.type as client_type, ${currentLinkSql} as link
      from charges c join clients cl on cl.id = c.client_id
      where c.id = ?1 and (?2 is null or c.created_by_api_key = ?2)`)
    .bind(id, apiKeyId ?? null)
    .first<Record<string, string | number | null>>();
  if (!row) throw notFound();
  const { client_name, client_email, client_type, link, ...charge } = row;
  return {
    ...charge,
    link: link ? JSON.parse(String(link)) : null,
    client: { name: client_name, email: client_email, type: client_type },
  } as Charge;
}

// ¿La solicitud guardada para la Idempotency-Key es esta misma?
const sameRequest = (req: ChargeRequest, body: CreateCharge) =>
  req.source === body.source &&
  req.external_order_id === body.external_order_id &&
  req.concept === body.concept &&
  req.amount === body.amount &&
  req.currency === body.currency &&
  req.client_name === body.client.name &&
  req.client_email.toLowerCase() === body.client.email.toLowerCase() &&
  req.client_type === body.client.type &&
  req.redirect_url === (body.redirect_url ?? null);

// Crea el cobro del pedido o devuelve el que ya tiene (ADR 0001). Todo va
// en un `batch` (una transacción de D1) de sentencias condicionales, así
// que un reintento, dos solicitudes a la vez o un fallo a mitad no dejan
// dos cobros, dos Clientes ni un cobro sin su clave:
// 1. El Cliente, si el correo no existe y el pedido no tiene cobro.
// 2. El cobro, si la clave es nueva y el pedido no tiene cobro (`unique`
//    lo respalda).
// 3. La clave, si el cobro del pedido tiene este concepto, importe y
//    moneda.
// Luego se lee la clave: si no está, el pedido tiene un cobro con otros
// datos; si está con otros datos, la clave ya se usó. Al final deja el
// cobro con su enlace de Wompi vigente (links.ts).
const create = factory.createMiddleware(async (c, next) => {
  const { "idempotency-key": key } = c.req.valid("header" as never) as {
    "idempotency-key": string;
  };
  const body = c.req.valid("json" as never) as CreateCharge;
  const db = c.env.DB;
  if (body.redirect_url && !(await allowedRedirect(db, body))) {
    throw new HTTPException(400, { message: "Datos inválidos." });
  }
  const { client } = body;
  const id = crypto.randomUUID();
  const order = [body.source, body.external_order_id] as const;
  const [, inserted] = await db.batch([
    db.prepare(`insert into clients (id, name, email, type)
      select ?1, ?2, ?3, ?4
      where not exists (select 1 from clients where lower(email) = lower(?3))
        and not exists (select 1 from charges
          where source = ?5 and external_order_id = ?6)
        and not exists (select 1 from charge_requests
          where idempotency_key = ?7)`)
      .bind(crypto.randomUUID(), client.name, client.email, client.type,
        ...order, key),
    db.prepare(`insert into charges (id, source, external_order_id, concept,
        amount, currency, client_id, redirect_url, search_text,
        created_by_user, created_by_api_key)
      select ?1, ?2, ?3, ?4, ?5, ?6,
        (select id from clients where lower(email) = lower(?7)
          order by created_at, id limit 1),
        ?8, ?9, ?10, ?11
      where not exists (select 1 from charge_requests
          where idempotency_key = ?12)
        and not exists (select 1 from charges
          where source = ?2 and external_order_id = ?3)`)
      .bind(id, ...order, body.concept, body.amount, body.currency,
        client.email, body.redirect_url ?? null,
        fold(`${body.external_order_id} ${body.concept}`),
        c.var.user?.id ?? null, c.var.apiKey?.id ?? null, key),
    db.prepare(`insert into charge_requests (idempotency_key, charge_id,
        source, external_order_id, concept, amount, currency, client_name,
        client_email, client_type, redirect_url)
      select ?1, id, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 from charges
      where source = ?2 and external_order_id = ?3 and concept = ?4
        and amount = ?5 and currency = ?6
      on conflict (idempotency_key) do nothing`)
      .bind(key, ...order, body.concept, body.amount, body.currency,
        client.name, client.email, client.type, body.redirect_url ?? null),
  ]);
  const req = await db
    .prepare("select * from charge_requests where idempotency_key = ?1")
    .bind(key)
    .first<ChargeRequest>();
  if (!req) {
    throw new HTTPException(409, {
      message: "El pedido ya tiene un cobro con otros datos",
    });
  }
  if (!sameRequest(req, body)) {
    throw new HTTPException(409, {
      message: "La clave de idempotencia ya se usó con otros datos",
    });
  }
  const charge = await readCharge(db, req.charge_id);
  await ensureLink(c.env, charge);
  c.set("charge", await readCharge(db, req.charge_id));
  c.set("created", inserted.meta.changes > 0);
  await next();
});

// Origen de la URL de retorno permitido para el `source` (solo por SQL).
async function allowedRedirect(db: D1Database, body: CreateCharge) {
  const origin = body.redirect_url!.match(/^[a-z]+:\/\/[^/?#]+/)![0];
  const row = await db
    .prepare(`select 1 from charge_redirect_origins
      where source = ?1 and origin = ?2`)
    .bind(body.source, origin)
    .first();
  return row !== null;
}

// Detalle: una clave de API consulta los cobros que creó; el admin, todos.
const read = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as { id: string };
  c.set("charge", await readCharge(c.env.DB, id, c.var.apiKey?.id));
  await next();
});

const statuses = ["paid", "pending", "review"] as const;

// Portal admin: una página del listado, más reciente primero, con el total
// y los totales de todo el filtro por estado (monto, cantidad y porcentaje
// del monto). `any` dice si existe algún cobro, con o sin filtros. Las
// fechas del filtro son días de Bogotá (UTC-5, sin horario de verano).
const list = factory.createMiddleware(async (c, next) => {
  const q = c.req.valid("query" as never) as ListCharges;
  const db = c.env.DB;
  const filter = `from charges c
    where (?1 is null or c.status = ?1)
      and (?2 is null or c.source = ?2)
      and (?3 is null or date(c.created_at, '-5 hours') >= ?3)
      and (?4 is null or date(c.created_at, '-5 hours') <= ?4)
      and (?5 is null or instr(c.search_text, ?5) > 0)`;
  const params = [q.status ?? null, q.source ?? null, q.from ?? null,
    q.to ?? null, q.q ? fold(q.q) : null];
  const [any, sums, rows] = await db.batch<Record<string, unknown>>([
    db.prepare("select exists (select 1 from charges) as any"),
    db.prepare(`select c.status, sum(c.amount) as amount, count(*) as count
      ${filter} group by c.status`).bind(...params),
    db.prepare(`select c.id, c.source, c.external_order_id, c.concept,
        c.amount, c.currency, c.status, c.review_reason, c.created_at,
        cl.id as client_id, cl.name as client_name,
        cl.email as client_email, cl.type as client_type
      ${filter.replace("from charges c",
        "from charges c join clients cl on cl.id = c.client_id")}
      order by c.created_at desc, c.id limit ?6 offset ?7`)
      .bind(...params, q.size, (q.page - 1) * q.size),
  ]);
  const byStatus = new Map(sums.results.map((s) => [s.status, s]));
  const amountOf = (status: string) =>
    Number(byStatus.get(status)?.amount ?? 0);
  const all = statuses.reduce((sum, s) => sum + amountOf(s), 0);
  c.set("result", {
    any: any.results[0].any === 1,
    total: sums.results.reduce((n, s) => n + Number(s.count), 0),
    totals: statuses.map((status) => ({
      status,
      amount: amountOf(status),
      count: Number(byStatus.get(status)?.count ?? 0),
      percent: all ? Math.round((100 * amountOf(status)) / all) : 0,
    })),
    rows: rows.results.map(
      ({ client_id, client_name, client_email, client_type, ...row }) => ({
        ...row,
        client: {
          id: client_id,
          name: client_name,
          email: client_email,
          type: client_type,
        },
      }),
    ),
  });
  await next();
});

// Enlaces e intentos de un cobro para el modal del portal admin, del más
// antiguo al más reciente (los intentos, por la hora de Wompi). Un enlace
// está vigente (current) si sigue activo y no ha vencido; retirado
// (inactive) si con él se aprobó un pago o se retiró antes de vencer; si no,
// vencido (expired). Los que Wompi no llegó a crear no tienen url y no se
// muestran.
const activity = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as { id: string };
  const db = c.env.DB;
  const now = "strftime('%Y-%m-%dT%H:%M:%fZ')";
  const [found, links, attempts] = await db.batch<Record<string, unknown>>([
    db.prepare("select 1 from charges where id = ?1").bind(id),
    db.prepare(`select l.id, l.url,
        case
          when l.status = 'active' and l.expires_at > ${now} then 'current'
          when exists (select 1 from charge_attempts a
            where a.charge_link_id = l.id and a.status = 'APPROVED')
            then 'inactive'
          when l.expires_at <= ${now} then 'expired'
          else 'inactive'
        end as state,
        l.expires_at, l.created_at
      from charge_links l
      where l.charge_id = ?1 and l.status in ('active', 'inactive')
      order by l.created_at, l.id`).bind(id),
    db.prepare(`select id, wompi_transaction_id, charge_link_id as link_id,
        status, amount_in_cents / 100 as amount, currency,
        payment_method_type,
        coalesce(wompi_created_at, created_at) as created_at
      from charge_attempts where charge_id = ?1
      order by coalesce(wompi_created_at, created_at), id`).bind(id),
  ]);
  if (found.results.length === 0) throw notFound();
  c.set("result", { links: links.results, attempts: attempts.results });
  await next();
});

export const service = { factory, create, read, list, activity };
