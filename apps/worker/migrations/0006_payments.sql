-- Pagos manuales (#78): un pago cubre las mensualidades más antiguas,
-- completas, y congela su Reparto (comisión del socio + agencia). Solo los
-- escribe el servicio (`src/modules/payments/service.ts`), en un `batch`;
-- los admins los leen. Fechas `YYYY-MM-DD` de Bogotá.

create table payments (
  id text primary key,
  subscription_id text not null references subscriptions (id),
  amount integer not null check (amount > 0),
  paid_at text not null check (date(paid_at) = paid_at),
  method text not null check (method in ('transfer', 'cash', 'other')),
  reference text not null default '',
  -- Copia de la suscripción al pagar: no cambian aunque ella cambie.
  receiver text not null check (receiver in ('agency', 'partner')),
  partner_id text references partners (id),
  -- Repetir la clave devuelve el pago original en vez de crear otro.
  idempotency_key text not null unique,
  -- Sin FK: el pago no depende de la cuenta.
  created_by text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ'))
);

create index payments_subscription_idx on payments (subscription_id);

-- SQLite no cambia un `check`: se reconstruye `installments` con `paid`, el
-- pago y el Reparto. Nadie la referencia todavía.
-- No se repite tras el corte: reconstruir una tabla con datos rompe la regla
-- de que cada migración funcione con el código anterior. Después, un
-- `check` nuevo va en una tabla o columna nueva.
create table installments_new (
  id text primary key,
  subscription_id text not null references subscriptions (id),
  due_date text not null check (date(due_date) = due_date),
  -- Copia del precio al generarla: un cambio posterior no la altera.
  amount integer not null check (amount > 0),
  -- to_activate: la suscripción sigue pending, aún no se debe nada.
  status text not null check (status in ('to_activate', 'pending', 'paid')),
  payment_id text references payments (id),
  commission_amount integer check (commission_amount >= 0),
  agency_amount integer check (agency_amount >= 0),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  unique (subscription_id, due_date),
  -- paid lleva pago y Reparto completo; las demás no llevan nada.
  check (
    (status = 'paid' and payment_id is not null
      and commission_amount is not null and agency_amount is not null
      and commission_amount + agency_amount = amount)
    or (status <> 'paid' and payment_id is null
      and commission_amount is null and agency_amount is null)
  )
);

insert into installments_new
  (id, subscription_id, due_date, amount, status, created_at)
select id, subscription_id, due_date, amount, status, created_at
from installments;

drop table installments;
alter table installments_new rename to installments;

create index installments_due_date_idx on installments (due_date);
create index installments_payment_idx on installments (payment_id);
