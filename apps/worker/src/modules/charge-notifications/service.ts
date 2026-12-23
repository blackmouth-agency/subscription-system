import { createFactory } from "hono/factory";
import type { Env } from "../../shared/roles.ts";
import type { ListNotifications } from "./schemas.ts";

const factory = createFactory<
  Env & { Variables: { result: { rows: Record<string, unknown>[] } } }
>();

const status = `case when n.delivered_at is not null then 'delivered'
  when n.failed_at is not null then 'failed' else 'pending' end`;

// Los avisos de pago a Lazefore, del más reciente al más antiguo (máx.
// 100), para que el admin vea los fallidos y los que siguen sin llegar.
// Resolver un fallido queda fuera: se hace a mano con Lazefore.
const list = factory.createMiddleware(async (c, next) => {
  const query = c.req.valid("query" as never) as ListNotifications;
  const { results } = await c.env.DB
    .prepare(`select n.id, n.charge_id, c.external_order_id, c.amount,
        ${status} status, n.attempts, n.last_error, n.created_at,
        n.last_attempt_at, n.next_attempt_at, n.delivered_at, n.failed_at
      from charge_notifications n join charges c on c.id = n.charge_id
      where ?1 is null or ${status} = ?1
      order by n.created_at desc, n.rowid desc limit 100`)
    .bind(query.status ?? null)
    .all();
  c.set("result", { rows: results });
  await next();
});

export const service = { factory, list };
