-- Prototipo D1 (#60, #61): lo mínimo de Economía para confirmar un Cobro
-- único con Socio desde el webhook de Wompi. Importes en COP enteros.
-- D1 no tiene plpgsql ni `select … for update`: la confirmación es un
-- `batch` (una transacción) de sentencias condicionales y las restricciones
-- `unique` impiden duplicar el Pago y el Reparto.

create table partners (
  id text primary key,
  name text not null check (name <> '')
);

-- Acuerdo del Socio para los Cobros únicos: Comisión por porcentaje.
create table agreements (
  id text primary key,
  partner_id text not null references partners (id),
  commission_percent integer not null
    check (commission_percent between 0 and 100)
);

create table charges (
  id text primary key,
  source text not null check (source in ('lazefore', 'services')),
  external_order_id text not null,
  concept text not null,
  amount integer not null check (amount > 0),
  currency text not null default 'COP',
  status text not null default 'pending'
    check (status in ('pending', 'paid')),
  agreement_id text references agreements (id),
  paid_payment_id text,
  created_at text not null default (datetime('now')),
  unique (source, external_order_id),
  check ((status = 'paid') = (paid_payment_id is not null))
);

create table charge_links (
  id text primary key,
  charge_id text not null references charges (id),
  wompi_link_id text not null unique
);

-- Eventos de Wompi tal como llegaron; repetir uno no hace nada.
create table wompi_events (
  id text primary key,
  event text not null,
  transaction_id text not null,
  status text not null,
  payment_link_id text,
  charge_id text references charges (id),
  payload text not null,
  received_at text not null default (datetime('now')),
  unique (transaction_id, status)
);

-- Pago de un Cobro único: uno por cobro y uno por transacción. En un Cobro
-- único el Receptor es siempre la agencia.
create table payments (
  id text primary key,
  charge_id text not null unique references charges (id),
  wompi_transaction_id text not null unique,
  amount integer not null check (amount > 0),
  currency text not null,
  receiver text not null check (receiver = 'agency'),
  partner_id text references partners (id),
  paid_at text not null default (datetime('now'))
);

-- Reparto del Pago, congelado al confirmarlo. No mueve dinero.
create table payment_splits (
  payment_id text primary key references payments (id),
  partner_id text references partners (id),
  commission_percent integer not null,
  commission_amount integer not null check (commission_amount >= 0),
  agency_amount integer not null check (agency_amount >= 0),
  total_amount integer not null,
  check (commission_amount + agency_amount = total_amount)
);
