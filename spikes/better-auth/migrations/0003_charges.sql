-- Lo mínimo de Cobros únicos para probar quién puede verlos y crearlos
-- (#69). Importes en COP enteros. Un cobro por pedido de cada origen.
create table charges (
  id text primary key,
  source text not null check (source in ('lazefore', 'services')),
  external_order_id text not null,
  concept text not null check (concept <> ''),
  amount integer not null check (amount > 0),
  currency text not null default 'COP',
  status text not null default 'pending' check (status in ('pending')),
  created_by text not null references "user" ("id"),
  created_at text not null default (datetime('now')),
  unique (source, external_order_id)
);
