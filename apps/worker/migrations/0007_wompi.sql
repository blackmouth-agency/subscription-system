-- Wompi (#79): enlaces de pago de los cobros únicos, intentos (uno por
-- transacción), eventos del webhook y de la conciliación. Solo los escribe
-- el Worker (src/modules/wompi/); los admins los leen. Fechas ISO en UTC con
-- milisegundos (`strftime('%Y-%m-%dT%H:%M:%fZ')`), comparables como texto.

-- Enlaces de un cobro. Nunca se borran: quedan como historial.
-- creating: reservado mientras se crea en Wompi; active: vigente hasta
-- expires_at; inactive: reemplazado o pagado (wompi_deactivated_at dice si
-- ya se desactivó en Wompi); failed: Wompi no lo creó.
create table charge_links (
  id text primary key,
  charge_id text not null references charges (id),
  wompi_link_id text unique,
  url text,
  amount integer not null check (amount >= 1500),
  currency text not null check (currency = 'COP'),
  expires_at text not null,
  status text not null default 'creating'
    check (status in ('creating', 'active', 'inactive', 'failed')),
  wompi_deactivated_at text,
  redirect_url text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  check (
    (status in ('active', 'inactive')
      and wompi_link_id is not null and url is not null)
    or (status in ('creating', 'failed')
      and wompi_link_id is null and url is null)
  ),
  check (wompi_deactivated_at is null or status = 'inactive')
);

create index charge_links_charge_idx on charge_links (charge_id);

-- Solo un enlace en curso o vigente por cobro.
create unique index charge_links_current_idx on charge_links (charge_id)
  where status in ('creating', 'active');

-- Intentos de pago: uno por transacción de Wompi. El costo de pasarela
-- queda nulo (Wompi no lo informa). `wompi_created_at`: hora de la
-- transacción en Wompi; la conciliación registra en paralelo, así que el
-- orden de registro no es el real.
create table charge_attempts (
  id text primary key,
  charge_id text not null references charges (id),
  charge_link_id text references charge_links (id),
  wompi_transaction_id text not null unique,
  status text not null
    check (status in ('PENDING', 'APPROVED', 'DECLINED', 'VOIDED', 'ERROR')),
  amount_in_cents integer not null check (amount_in_cents >= 0),
  currency text not null,
  payment_method_type text,
  reference text,
  gateway_fee integer check (gateway_fee >= 0),
  wompi_created_at text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ'))
);

create index charge_attempts_charge_idx on charge_attempts (charge_id);
create index charge_attempts_link_idx on charge_attempts (charge_link_id);

-- El intento que pagó el cobro. Un cobro pending no tiene ninguno; en
-- review por doble pago conserva el primero.
alter table charges add column paid_attempt_id text
  references charge_attempts (id)
  check (paid_attempt_id is null or status <> 'pending');

-- Eventos de Wompi tal como llegaron (webhook) o como los trajo la
-- conciliación. `charge_id`: destino resuelto, null si el enlace no es de
-- un cobro conocido. Repetir un evento no hace nada.
create table wompi_events (
  id text primary key,
  event text not null,
  transaction_id text not null,
  status text not null,
  payment_link_id text,
  charge_id text references charges (id),
  payload text not null,
  origin text not null check (origin in ('webhook', 'reconciliation')),
  received_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  unique (transaction_id, status)
);

create index wompi_events_charge_idx on wompi_events (charge_id);
