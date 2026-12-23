// Estado persistido que se verifica tras cada corrida del ensayo (#68).
// Sin dependencias: lo usan las pruebas (workerd) y scripts/ensayo.ts
// (Node, vía `wrangler d1 execute --remote`). Una sola sentencia por
// constante: `d1 execute --command` devuelve el resultado de cada una.

// Cada fila es un fallo: `kind` en inglés, `ref` el cobro, el pago, la
// transacción o el trigger afectado.
export const STATE_CHECK_SQL = `
select 'duplicate_payment' as kind, charge_id as ref
  from payments group by charge_id having count(*) > 1
union all
select 'missing_split', p.charge_id || ' ' || p.id
  from payments p left join payment_splits s on s.payment_id = p.id
  where s.payment_id is null
union all
select 'charge_mismatch', c.id
  from charges c
  where (c.status = 'paid') <> exists (
      select 1 from payments p
      where p.charge_id = c.id and p.id = c.paid_payment_id)
    or (c.status = 'pending')
      and exists (select 1 from payments p where p.charge_id = c.id)
union all
select 'duplicate_event', transaction_id || ' ' || status
  from wompi_events group by transaction_id, status having count(*) > 1
union all
select 'live_trigger', name
  from sqlite_master where type = 'trigger' and name like 'fail_split_%'
`;

// Conteos globales y máximos por Cobro y por transacción.
export const STATE_COUNTS_SQL = `
select
  (select count(*) from charges) as charges,
  (select count(*) from charges where status = 'paid') as paid_charges,
  (select count(*) from payments) as payments,
  (select count(*) from payment_splits) as splits,
  (select count(*) from wompi_events) as events,
  (select coalesce(max(n), 0) from (select count(*) as n from payments
    group by charge_id)) as max_payments_per_charge,
  (select coalesce(max(n), 0) from (select count(*) as n from wompi_events
    group by transaction_id, status)) as max_events_per_transaction
`;
