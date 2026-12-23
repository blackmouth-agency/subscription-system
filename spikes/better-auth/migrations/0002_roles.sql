-- Roles de Economía (#69). Igual que en Supabase, se asignan solo por SQL
-- (`wrangler d1 execute`); ninguna ruta los escribe. Sin RLS en D1: el
-- middleware de Hono los consulta en cada petición.
create table admins (
  user_id text primary key references "user" ("id") on delete cascade
);

create table managers (
  user_id text primary key references "user" ("id") on delete cascade
);
