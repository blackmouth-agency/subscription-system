-- Cobros únicos (#77): los crea Lazefore con su clave de API o un admin con
-- su sesión; el admin los lista y ve su detalle. Enlaces e intentos de
-- Wompi llegan con #78. Los `check` repiten las reglas de zod
-- (modules/charges/schemas.ts) como red de seguridad.

-- Claves de API (hoy solo Lazefore). Se dan de alta y se revocan solo por
-- SQL (scripts/create-api-key.ts); se guarda el SHA-256, nunca la clave.
create table api_keys (
  id text primary key,
  name text not null check (name <> '' and name = trim(name)),
  role text not null check (role in ('lazefore')),
  key_hash text not null unique,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  revoked_at text
);

-- Peticiones por clave y minuto (60/min). Una fila por minuto con uso; el
-- Worker borra las de minutos anteriores al contar.
create table api_key_usage (
  api_key_id text not null references api_keys (id),
  minute integer not null,
  count integer not null,
  primary key (api_key_id, minute)
);

-- El Cliente de un cobro se busca por correo sin mayúsculas. Sin unique:
-- puede haber correos repetidos entre los Clientes que creó el admin.
create index clients_email_lower_idx on clients (lower(email));

-- Orígenes (esquema, host y puerto) a los que Wompi puede devolver al
-- cliente, por `source`. Solo por SQL, como los roles: nadie usa Economía
-- para redirigir a otro sitio.
create table charge_redirect_origins (
  source text not null check (source in ('lazefore')),
  origin text not null,
  primary key (source, origin)
);

-- Un cobro por pedido. `search_text`: pedido y concepto en minúsculas y sin
-- acentos (SQLite no tiene unaccent), lo calcula el Worker al crear.
-- `created_by_*`: el admin o la clave de API que lo creó.
create table charges (
  id text primary key,
  source text not null check (source in ('lazefore')),
  external_order_id text not null check (external_order_id <> ''
    and external_order_id = trim(external_order_id)
    and length(external_order_id) <= 100),
  concept text not null check (concept <> '' and concept = trim(concept)
    and length(concept) <= 200),
  amount integer not null check (amount >= 1500),
  currency text not null default 'COP' check (currency = 'COP'),
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'review')),
  review_reason text check (review_reason in ('amount_mismatch',
    'currency_mismatch', 'double_payment')),
  client_id text not null references clients (id),
  redirect_url text,
  search_text text not null,
  created_by_user text,
  created_by_api_key text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  check (status = 'review' or review_reason is null),
  unique (source, external_order_id)
);

create index charges_created_at_idx on charges (created_at desc, id);
create index charges_client_idx on charges (client_id);

-- Cada Idempotency-Key con los datos con que llegó: repetirla con los mismos
-- devuelve el cobro original; con otros, 409. Nadie la lee por la API.
create table charge_requests (
  idempotency_key text primary key,
  charge_id text not null references charges (id),
  source text not null,
  external_order_id text not null,
  concept text not null,
  amount integer not null,
  currency text not null,
  client_name text not null,
  client_email text not null,
  client_type text not null,
  redirect_url text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ'))
);

create index charge_requests_charge_idx on charge_requests (charge_id);
