-- Suscripciones (#76): Cliente + Producto con el precio contratado y, si hay
-- Socio, su comisión fija por mensualidad, la duración y el receptor. Solo
-- los admins las ven, crean y editan (`requireRole("admin")`); ninguna ruta
-- borra. Los `check` repiten las reglas de Postgres como red de seguridad;
-- que el socio esté activo lo revisa el servicio en la misma sentencia.
-- Fechas `YYYY-MM-DD` de Bogotá (las calcula el Worker); marcas de tiempo
-- ISO 8601 en UTC.

create table subscriptions (
  id text primary key,
  client_id text not null references clients (id),
  product_id text not null references products (id),
  price integer not null check (price > 0),
  partner_id text references partners (id),
  commission integer not null default 0
    check (commission >= 0 and commission <= price),
  commission_type text not null default 'indefinite'
    check (commission_type in ('indefinite', 'months', 'once')),
  commission_months integer check (
    (commission_type = 'months' and coalesce(commission_months > 0, 0))
    or (commission_type <> 'months' and commission_months is null)
  ),
  receiver text not null default 'agency'
    check (receiver in ('agency', 'partner')),
  cycle_date text not null check (date(cycle_date) = cycle_date),
  status text not null default 'pending'
    check (status in ('pending', 'active', 'suspended', 'cancelled')),
  -- Día (Bogotá) en que una suspendida volvió a active; no se cobra el hueco.
  resumed_on text check (resumed_on is null or date(resumed_on) = resumed_on),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  check (partner_id is not null or (commission = 0 and receiver = 'agency'))
);

create index subscriptions_client_idx on subscriptions (client_id);

-- Historial: una fila por campo que cambia. Solo lo escribe el servicio, en
-- el mismo `batch` que el cambio. Los valores van como texto; `partner_id`
-- se guarda como nombre del socio. Sin FK al usuario: el historial no
-- depende de la cuenta.
create table subscription_history (
  id text primary key,
  subscription_id text not null references subscriptions (id),
  field text not null check (field in (
    'price', 'commission', 'receiver', 'status',
    'partner_id', 'commission_type', 'commission_months'
  )),
  old_value text not null,
  new_value text not null,
  changed_by text,
  changed_by_email text not null default '',
  changed_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ'))
);

create index subscription_history_subscription_idx
  on subscription_history (subscription_id, changed_at desc);

-- Mensualidades: una por suscripción y periodo. Las crea el Cron Trigger
-- diario (`src/modules/subscriptions/installments.ts`) y solo las cambia la
-- activación de la suscripción.
create table installments (
  id text primary key,
  subscription_id text not null references subscriptions (id),
  due_date text not null check (date(due_date) = due_date),
  -- Copia del precio al generarla: un cambio posterior no la altera.
  amount integer not null check (amount > 0),
  -- to_activate: la suscripción sigue pending, aún no se debe nada.
  status text not null check (status in ('to_activate', 'pending')),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  unique (subscription_id, due_date)
);

-- Configuración global: una sola fila. Solo se cambia por SQL.
create table settings (
  id integer primary key check (id = 1),
  -- Días después de due_date en que una mensualidad sigue pendiente.
  grace_days integer not null default 3 check (grace_days >= 0)
);

insert into settings (id) values (1);
