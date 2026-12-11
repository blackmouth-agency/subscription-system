-- Cobros únicos (LACRE-1): un pedido externo, sin cliente ni suscripción.
-- Base de LACRE-4: los crea y consulta un Manager y los admins los leen.
-- LACRE-5 agrega la idempotencia, los enlaces de Wompi y los intentos.
create table public.charges (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('lacre')),
  external_order_id text not null
    check (external_order_id = trim(external_order_id)
      and external_order_id <> '' and length(external_order_id) <= 100),
  concept text not null
    check (concept = trim(concept) and concept <> '' and length(concept) <= 200),
  amount integer not null check (amount > 0),
  currency text not null default 'COP' check (currency = 'COP'),
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'review')),
  -- Sin FK: borrar la cuenta no borra el cobro.
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  -- Cada pedido tiene como máximo un cobro.
  unique (source, external_order_id)
);

alter table public.charges enable row level security;

create policy "Los managers ven los cobros únicos"
  on public.charges for select to authenticated
  using ((select public.is_manager()));

create policy "Los managers crean cobros únicos"
  on public.charges for insert to authenticated
  with check ((select public.is_manager()));

create policy "Los admins ven los cobros únicos"
  on public.charges for select to authenticated
  using ((select public.is_admin()));

-- Solo los datos del pedido: el estado nace pending y created_by es quien lo
-- crea. Sin update ni delete: el estado lo cambian las RPC de Wompi.
grant select on public.charges to authenticated;
grant insert (source, external_order_id, concept, amount, currency)
  on public.charges to authenticated;
