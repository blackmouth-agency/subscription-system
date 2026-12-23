import { addMonth } from "../../shared/dates.ts";

type Due = {
  id: string;
  cycle_date: string;
  resumed_on: string | null;
  last_due: string | null;
};

// Crea las mensualidades vencidas hasta `today` (Bogotá) de las
// suscripciones pending (to_activate) y active (pending), con el precio de
// hoy. Salta suspended y cancelled y los periodos anteriores a resumed_on.
// Idempotente: `unique (subscription_id, due_date)` con `on conflict do
// nothing`, y cada insert revalida el estado. Un solo `batch`: si algo
// falla no queda nada y la corrida del día siguiente recupera.
export async function generateInstallments(db: D1Database, today: string) {
  const { results } = await db
    .prepare(
      `select s.id, s.cycle_date, s.resumed_on,
       (select max(i.due_date) from installments i
        where i.subscription_id = s.id) as last_due
     from subscriptions s where s.status in ('pending', 'active')`,
    )
    .all<Due>();
  const insert = db.prepare(
    `insert into installments (id, subscription_id, due_date, amount, status)
     select ?1, s.id, ?3, s.price,
       case s.status when 'active' then 'pending' else 'to_activate' end
     from subscriptions s
     where s.id = ?2 and s.status in ('pending', 'active')
     on conflict do nothing`,
  );
  const statements = results.flatMap((s) => {
    let d = s.last_due ? addMonth(s.last_due) : s.cycle_date;
    while (s.resumed_on && d < s.resumed_on) d = addMonth(d);
    const dues: D1PreparedStatement[] = [];
    for (; d <= today; d = addMonth(d)) {
      dues.push(insert.bind(crypto.randomUUID(), s.id, d));
    }
    return dues;
  });
  if (statements.length > 0) await db.batch(statements);
}
