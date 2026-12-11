-- Quién es Manager: crea y consulta cobros únicos (LACRE-1) y nada más. No es
-- admin. Igual que admins: el rol vive aquí y no en el JWT, y solo se asigna
-- por SQL; nadie escribe por la API.
create table public.managers (
  user_id uuid primary key references auth.users (id) on delete cascade
);

alter table public.managers enable row level security;

create policy "Los managers ven su propia fila"
  on public.managers for select to authenticated
  using (user_id = (select auth.uid()));

grant select on public.managers to authenticated;

-- Sin security definer: la RLS de managers ya deja ver solo la propia fila.
create function public.is_manager()
returns boolean
language sql
stable
as $$
  select exists (select 1 from public.managers where user_id = (select auth.uid()))
$$;

revoke execute on function public.is_manager() from public;
grant execute on function public.is_manager() to authenticated;
