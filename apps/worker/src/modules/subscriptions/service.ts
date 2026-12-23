import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { write } from "../../shared/crud.ts";
import { bogotaDate } from "../../shared/dates.ts";
import type { Env, User } from "../../shared/roles.ts";

type Row = Record<string, unknown>;
type Body = Record<string, unknown>;

export const factory = createFactory<
  Env & {
    Variables: { rows: Row[]; row: Row; history: Row[]; installments: Row[] };
  }
>();

// Suscripción con los nombres de cliente, producto y socio, como la
// devolvía Supabase (`client: { name }`, `partner: { name } | null`).
const select = `select s.*, c.name as client_name, p.name as product_name,
    pa.name as partner_name
  from subscriptions s
    join clients c on c.id = s.client_id
    join products p on p.id = s.product_id
    left join partners pa on pa.id = s.partner_id`;

const toJson = ({ client_name, product_name, partner_name, ...s }: Row) => ({
  ...s,
  client: { name: client_name },
  product: { name: product_name },
  partner: s.partner_id ? { name: partner_name } : null,
});

// Más recientes primero.
const list = factory.createMiddleware(async (c, next) => {
  const { client_id } = c.req.valid("query" as never) as {
    client_id?: string;
  };
  const { results } = await c.env.DB.prepare(
    `${select} where ?1 is null or s.client_id = ?1
     order by s.created_at desc, s.rowid desc`,
  )
    .bind(client_id ?? null)
    .all<Row>();
  c.set("rows", results.map(toJson));
  await next();
});

// Por qué no se pudo escribir la suscripción: socio inactivo (409, como el
// trigger de Postgres, que corría antes de las FK) o cliente, producto o
// socio inexistentes (404).
async function rejection(db: D1Database, body: Body) {
  const [partner, client, product] = await db.batch<Row>([
    db
      .prepare("select is_active from partners where id = ?")
      .bind(body.partner_id ?? null),
    db
      .prepare("select 1 from clients where id = ?")
      .bind(body.client_id ?? null),
    db
      .prepare("select 1 from products where id = ?")
      .bind(body.product_id ?? null),
  ]);
  const [found] = partner.results;
  if (found && !found.is_active) {
    return new HTTPException(409, { message: "El socio está inactivo" });
  }
  if (body.client_id && !client.results.length) {
    return new HTTPException(404, { message: "Cliente no encontrado" });
  }
  if (body.product_id && !product.results.length) {
    return new HTTPException(404, { message: "Producto no encontrado" });
  }
  if (body.partner_id && !found) {
    return new HTTPException(404, { message: "Socio no encontrado" });
  }
  // Nada lo explica: otro cambio a la vez; que el portal reintente.
  return new HTTPException(409, { message: "Inténtalo de nuevo." });
}

// Socio activo (o sin socio) en la misma sentencia que escribe: desactivarlo
// a la vez no deja pasar la suscripción.
const partnerActive = (p: string) => `(${p} is null
  or exists (select 1 from partners where id = ${p} and is_active = 1))`;

// Historial de un cambio: una sentencia por campo que inserta solo si el
// valor cambia. Va en el `batch` antes del `update` (lee el valor anterior)
// y con su misma condición (`where`, con `?8` = `param`): si el cambio no se
// aplica, tampoco queda historial. El socio se guarda por nombre. También lo
// usa el pago que activa la suscripción (`modules/payments`).
export function history(
  db: D1Database,
  id: string,
  changes: Body,
  by: { user: User; at: string },
  where: string,
  param: unknown,
) {
  return Object.entries(changes).map(([field, value]) => {
    // El socio va por nombre. Lo demás, como texto armado aquí (`?9`): D1
    // pasa los números de JS como reales y `cast` daría «5000.0».
    const partner = field === "partner_id";
    const name = (ref: string) =>
      `coalesce((select name from partners where id = ${ref}), '')`;
    const oldValue = partner
      ? name(`s.${field}`)
      : `coalesce(cast(s.${field} as text), '')`;
    return db
      .prepare(
        `insert into subscription_history (id, subscription_id, field,
           old_value, new_value, changed_by, changed_by_email, changed_at)
         select ?1, s.id, ?2, ${oldValue}, ${partner ? name("?9") : "?9"},
           ?4, ?5, ?6
         from subscriptions s
         where s.id = ?7 and s.${field} is not ?3 and ${where}`,
      )
      .bind(
        crypto.randomUUID(),
        field,
        value,
        by.user.id,
        by.user.email,
        by.at,
        id,
        param,
        partner ? value : String(value ?? ""),
      );
  });
}

// Sin `cycle_date`, el día de cobro es hoy en Bogotá.
const create = factory.createMiddleware(async (c, next) => {
  const body = c.req.valid("json" as never) as Body;
  const db = c.env.DB;
  const id = crypto.randomUUID();
  const fields: Body = { id, cycle_date: bogotaDate(), ...body };
  const columns = Object.keys(fields);
  const [inserted, read] = await write(
    db.batch<Row>([
      db
        .prepare(
          `insert into subscriptions (${columns.join(", ")})
           select ${columns.map((_, i) => `?${i + 4}`).join(", ")}
           where exists (select 1 from clients where id = ?1)
             and exists (select 1 from products where id = ?2)
             and ${partnerActive("?3")}`,
        )
        .bind(
          body.client_id,
          body.product_id,
          body.partner_id ?? null,
          ...Object.values(fields),
        ),
      db.prepare(`${select} where s.id = ?`).bind(id),
    ]),
  );
  if (!inserted.meta.changes) throw await rejection(db, body);
  c.set("row", toJson(read.results[0]));
  await next();
});

const notFound = () =>
  new HTTPException(404, { message: "Suscripción no encontrada" });

async function exists(db: D1Database, id: string) {
  return !!(await db
    .prepare("select 1 from subscriptions where id = ?")
    .bind(id)
    .first());
}

// Cambios parciales de socio, comisión, duración y receptor.
const update = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as { id: string };
  const body = c.req.valid("json" as never) as Body;
  const db = c.env.DB;
  // Rutas solo de admin: siempre hay sesión (no clave de API).
  const by = { user: c.var.user as User, at: new Date().toISOString() };
  const partner = body.partner_id ?? null;
  const columns = Object.keys(body);
  const sets = columns.map((column, i) => `${column} = ?${i + 4}`);
  const results = await write(
    db.batch<Row>([
      ...history(db, id, body, by, partnerActive("?8"), partner),
      db
        .prepare(
          `update subscriptions
           set ${sets.join(", ")}, updated_at = ?2
           where id = ?1 and ${partnerActive("?3")}`,
        )
        .bind(id, by.at, partner, ...Object.values(body)),
      db.prepare(`${select} where s.id = ?`).bind(id),
    ]),
  );
  const [updated, read] = results.slice(-2);
  if (!updated.meta.changes) {
    throw (await exists(db, id)) ? await rejection(db, body) : notFound();
  }
  c.set("row", toJson(read.results[0]));
  await next();
});

// Estado destino -> estados desde los que se puede llegar. `cancelled` es
// final.
const allowedFrom: Record<string, string[]> = {
  active: ["pending", "suspended"],
  suspended: ["active"],
  cancelled: ["pending", "active", "suspended"],
};

// La sentencia filtra por estado de origen: una transición inválida o un
// cambio concurrente no actualizan nada (409); si no existe, 404.
const changeStatus = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as { id: string };
  const { status } = c.req.valid("json" as never) as { status: string };
  const db = c.env.DB;
  // Rutas solo de admin: siempre hay sesión (no clave de API).
  const by = { user: c.var.user as User, at: new Date().toISOString() };
  const from = JSON.stringify(allowedFrom[status]);
  const allowed = (p: string) =>
    `status in (select value from json_each(${p}))`;
  // Al activar, las to_activate pasan a pending (antes del cambio de
  // estado, con su misma condición) y, si venía de suspended, se guarda el
  // día de hoy en Bogotá en resumed_on.
  const activate =
    status === "active"
      ? [
          db
            .prepare(
              `update installments set status = 'pending'
               where subscription_id = ?1 and status = 'to_activate'
                 and exists (select 1 from subscriptions
                   where id = ?1 and ${allowed("?2")})`,
            )
            .bind(id, from),
        ]
      : [];
  const results = await db.batch<Row>([
    ...history(db, id, { status }, by, allowed("?8"), from),
    ...activate,
    db
      .prepare(
        `update subscriptions
         set status = ?2, updated_at = ?3,
           resumed_on = case when ?2 = 'active' and status = 'suspended'
             then ?5 else resumed_on end
         where id = ?1 and ${allowed("?4")}`,
      )
      .bind(id, status, by.at, from, bogotaDate()),
    db.prepare(`${select} where s.id = ?`).bind(id),
  ]);
  const [updated, read] = results.slice(-2);
  if (!updated.meta.changes) {
    if (!read.results.length) throw notFound();
    throw new HTTPException(409, {
      message: "Transición de estado no permitida",
    });
  }
  c.set("row", toJson(read.results[0]));
  await next();
});

// Historial de cambios, el más reciente primero.
const listHistory = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as { id: string };
  const db = c.env.DB;
  if (!(await exists(db, id))) throw notFound();
  const { results } = await db
    .prepare(
      `select * from subscription_history where subscription_id = ?
       order by changed_at desc, rowid desc`,
    )
    .bind(id)
    .all<Row>();
  c.set("history", results);
  await next();
});

// Estado visible de una mensualidad (`i`) de una suscripción (`s`), con
// `?1` = hoy en Bogotá: `overdue` no se guarda (pending con due_date +
// gracia < hoy) y la no pagada de una cancelada es `voided`. Si faltara la
// fila de `settings`, la gracia es 3 días.
export const displayStatus = `case
    when i.status = 'paid' then 'paid'
    when s.status = 'cancelled' then 'voided'
    when i.status = 'pending' and date(i.due_date, '+' || coalesce(
      (select grace_days from settings), 3) || ' days') < ?1 then 'overdue'
    else i.status
  end`;

// Mensualidades de una suscripción con su estado visible, por fecha.
const listInstallments = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as { id: string };
  const db = c.env.DB;
  if (!(await exists(db, id))) throw notFound();
  const { results } = await db
    .prepare(
      `select i.*, ${displayStatus} as display_status
       from installments i join subscriptions s on s.id = i.subscription_id
       where i.subscription_id = ?2
       order by i.due_date`,
    )
    .bind(bogotaDate(), id)
    .all<Row>();
  c.set("installments", results);
  await next();
});

export const service = {
  factory,
  list,
  create,
  update,
  changeStatus,
  listHistory,
  listInstallments,
};
