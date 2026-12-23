-- Catálogo: Productos, Clientes y Socios. Solo los admins los ven, crean y
-- editan (`requireRole("admin")`); ninguna ruta borra. Los `check` repiten
-- las reglas de zod (schemas.ts) como red de seguridad. Booleanos 0/1;
-- fechas ISO 8601 en UTC; `updated_at` lo pone el servicio al editar.

create table products (
  id text primary key,
  name text not null check (name <> '' and name = trim(name)),
  description text not null default '',
  price integer not null check (price > 0),
  is_active integer not null default 1 check (is_active in (0, 1)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ'))
);

-- `type`: comercial (empresa) o natural (persona). Los que crea el admin son
-- comerciales; los naturales llegan con los cobros únicos (#77).
create table clients (
  id text primary key,
  name text not null check (name <> '' and name = trim(name)),
  contact_name text not null default '',
  email text not null default '',
  phone text not null default '',
  type text not null default 'commercial'
    check (type in ('commercial', 'natural')),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ'))
);

-- Socios comerciales. Sin borrar: un socio se desactiva con `is_active`.
create table partners (
  id text primary key,
  name text not null check (name <> '' and name = trim(name)),
  contact_name text not null default '',
  email text not null default '',
  phone text not null default '',
  receiving_account text not null default '',
  is_active integer not null default 1 check (is_active in (0, 1)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ'))
);
