-- Rol de administrador. Se asigna solo por SQL (scripts/create-admin.ts o
-- `wrangler d1 execute`); ninguna ruta lo escribe. Sin RLS en D1:
-- `requireRole` lo consulta en cada petición.
create table admins (
  user_id text primary key references "user" ("id") on delete cascade
);
