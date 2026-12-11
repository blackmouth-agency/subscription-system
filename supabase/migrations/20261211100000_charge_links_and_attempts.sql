-- LACRE-5: cobros únicos con idempotencia, enlaces de Wompi e intentos.
-- Desde aquí el cobro se crea solo con create_charge() (API con
-- Idempotency-Key), que además deja listo su enlace de pago.

-- Wompi no cobra menos de $1.500.
alter table public.charges
  add constraint charges_amount_min_check check (amount >= 1500);

-- Ya no se inserta directo: la API llama a create_charge().
drop policy "Los managers crean cobros únicos" on public.charges;
revoke insert on public.charges from authenticated;

-- Cada Idempotency-Key con los datos con que llegó: repetir la clave con los
-- mismos datos devuelve el cobro original; con otros, 409. Solo la usa
-- create_charge(); nadie la lee por la API.
create table public.charge_requests (
  idempotency_key uuid primary key,
  charge_id uuid not null references public.charges (id),
  source text not null,
  external_order_id text not null,
  concept text not null,
  amount integer not null,
  currency text not null,
  created_by uuid,
  created_at timestamptz not null default now()
);

create index charge_requests_charge_idx on public.charge_requests (charge_id);

alter table public.charge_requests enable row level security;

-- Enlaces de Wompi de un cobro. Nunca se borran: quedan como historial.
-- creating: reservado mientras se crea en Wompi; active: vigente hasta
-- expires_at; inactive: reemplazado (wompi_deactivated_at dice si ya se
-- desactivó en Wompi); failed: Wompi no lo creó.
create table public.charge_links (
  id uuid primary key default gen_random_uuid(),
  charge_id uuid not null references public.charges (id),
  wompi_link_id text unique,
  url text,
  amount integer not null check (amount >= 1500),
  currency text not null check (currency = 'COP'),
  expires_at timestamptz not null,
  status text not null default 'creating'
    check (status in ('creating', 'active', 'inactive', 'failed')),
  wompi_deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  check (
    (status in ('active', 'inactive')
      and wompi_link_id is not null and url is not null)
    or (status in ('creating', 'failed')
      and wompi_link_id is null and url is null)
  ),
  check (wompi_deactivated_at is null or status = 'inactive')
);

create index charge_links_charge_idx on public.charge_links (charge_id);

-- Solo un enlace en curso o vigente por cobro.
create unique index charge_links_current_idx on public.charge_links (charge_id)
  where status in ('creating', 'active');

alter table public.charge_links enable row level security;

create policy "Los managers ven los enlaces de los cobros únicos"
  on public.charge_links for select to authenticated
  using ((select public.is_manager()));

create policy "Los admins ven los enlaces de los cobros únicos"
  on public.charge_links for select to authenticated
  using ((select public.is_admin()));

grant select on public.charge_links to authenticated;

-- Intentos de pago: uno por transacción de Wompi. Los escribe el webhook
-- (LACRE-6); el costo de pasarela queda nulo hasta decidirlo.
create table public.charge_attempts (
  id uuid primary key default gen_random_uuid(),
  charge_id uuid not null references public.charges (id),
  charge_link_id uuid references public.charge_links (id),
  wompi_transaction_id text not null unique,
  status text not null
    check (status in ('PENDING', 'APPROVED', 'DECLINED', 'VOIDED', 'ERROR')),
  amount_in_cents bigint not null check (amount_in_cents >= 0),
  currency text not null,
  payment_method_type text,
  reference text,
  gateway_fee integer check (gateway_fee >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index charge_attempts_charge_idx on public.charge_attempts (charge_id);

alter table public.charge_attempts enable row level security;

create policy "Los managers ven los intentos de los cobros únicos"
  on public.charge_attempts for select to authenticated
  using ((select public.is_manager()));

create policy "Los admins ven los intentos de los cobros únicos"
  on public.charge_attempts for select to authenticated
  using ((select public.is_admin()));

grant select on public.charge_attempts to authenticated;

-- Crea el cobro de un pedido o devuelve el que ya tiene. Errores: 42501 sin
-- acceso; P0001 conflicto (la API lo traduce a 409); 23514 datos inválidos.
create function public.create_charge(
  p_source text,
  p_external_order_id text,
  p_concept text,
  p_amount integer,
  p_currency text,
  p_idempotency_key uuid
) returns table (charge_id uuid, created boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  req public.charge_requests;
  ch public.charges;
  is_new boolean := false;
begin
  if not (select public.is_manager()) then
    raise exception 'Sin acceso' using errcode = '42501';
  end if;

  select * into req from public.charge_requests
    where idempotency_key = p_idempotency_key;
  if found then
    if (req.source, req.external_order_id, req.concept, req.amount,
        req.currency) is distinct from (p_source, p_external_order_id,
        p_concept, p_amount, p_currency) then
      raise exception 'La clave de idempotencia ya se usó con otros datos';
    end if;
    return query select req.charge_id, false;
    return;
  end if;

  -- Si otra solicitud crea el mismo pedido a la vez, esta espera su commit
  -- y no inserta nada.
  insert into public.charges (source, external_order_id, concept, amount,
    currency, created_by)
  values (p_source, p_external_order_id, p_concept, p_amount, p_currency,
    auth.uid())
  on conflict (source, external_order_id) do nothing
  returning * into ch;
  is_new := found;

  if not is_new then
    select * into ch from public.charges
      where source = p_source and external_order_id = p_external_order_id
      for update;
    if (ch.concept, ch.amount, ch.currency)
        is distinct from (p_concept, p_amount, p_currency) then
      raise exception 'El pedido ya tiene un cobro con otros datos';
    end if;
  end if;

  insert into public.charge_requests (idempotency_key, charge_id, source,
    external_order_id, concept, amount, currency, created_by)
  values (p_idempotency_key, ch.id, p_source, p_external_order_id, p_concept,
    p_amount, p_currency, auth.uid())
  on conflict (idempotency_key) do nothing;

  if not found then
    -- La misma clave llegó a la vez con otra solicitud que ya la guardó.
    select * into req from public.charge_requests
      where idempotency_key = p_idempotency_key;
    if (req.source, req.external_order_id, req.concept, req.amount,
        req.currency) is distinct from (p_source, p_external_order_id,
        p_concept, p_amount, p_currency) then
      raise exception 'La clave de idempotencia ya se usó con otros datos';
    end if;
    return query select req.charge_id, false;
    return;
  end if;

  return query select ch.id, is_new;
end $$;

revoke execute on function
  public.create_charge(text, text, text, integer, text, uuid) from public, anon;
grant execute on function
  public.create_charge(text, text, text, integer, text, uuid) to authenticated;

-- Decide, con el cobro bloqueado, qué hacer con sus enlaces:
-- - retira los vigentes que ya vencieron y los «creating» abandonados;
-- - si el cobro sigue pending y no tiene enlace en curso ni vigente, reserva
--   uno nuevo que vence en dos horas (`create`);
-- - `busy` si otra solicitud está creando el enlace en este momento;
-- - `deactivate`: enlaces retirados que falta desactivar en Wompi.
create function public.prepare_charge_link(p_charge_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  ch public.charges;
  link public.charge_links;
  busy boolean := false;
begin
  if not (select public.is_manager()) then
    raise exception 'Sin acceso' using errcode = '42501';
  end if;

  select * into ch from public.charges where id = p_charge_id for update;
  if not found then
    raise exception 'Cobro no encontrado' using errcode = 'P0002';
  end if;

  update public.charge_links set status = 'inactive'
    where charge_id = ch.id and status = 'active' and expires_at <= now();
  update public.charge_links set status = 'failed'
    where charge_id = ch.id and status = 'creating'
      and created_at < now() - interval '2 minutes';

  if ch.status = 'pending' then
    select * into link from public.charge_links
      where charge_id = ch.id and status in ('creating', 'active');
    if not found then
      insert into public.charge_links (charge_id, amount, currency, expires_at)
      values (ch.id, ch.amount, ch.currency,
        date_trunc('second', now()) + interval '2 hours')
      returning * into link;
      return jsonb_build_object(
        'create', to_jsonb(link),
        'busy', false,
        'deactivate', public.charge_links_to_deactivate(ch.id)
      );
    end if;
    busy := link.status = 'creating';
  end if;

  return jsonb_build_object(
    'create', null,
    'busy', busy,
    'deactivate', public.charge_links_to_deactivate(ch.id)
  );
end $$;

create function public.charge_links_to_deactivate(p_charge_id uuid)
returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'wompi_link_id', wompi_link_id) order by created_at), '[]')
  from public.charge_links
  where charge_id = p_charge_id and status = 'inactive'
    and wompi_deactivated_at is null
$$;

revoke execute on function public.prepare_charge_link(uuid) from public, anon;
grant execute on function public.prepare_charge_link(uuid) to authenticated;
revoke execute on function public.charge_links_to_deactivate(uuid)
  from public, anon, authenticated;

-- Registra lo que respondió Wompi para un enlace reservado: con id, queda
-- vigente; sin id, fallido. Si la reserva ya se dio por abandonada, el enlace
-- que Wompi sí creó queda retirado para desactivarlo.
create function public.finish_charge_link(
  p_link_id uuid,
  p_wompi_link_id text,
  p_url text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  link public.charge_links;
begin
  if not (select public.is_manager()) then
    raise exception 'Sin acceso' using errcode = '42501';
  end if;

  select * into link from public.charge_links where id = p_link_id for update;
  if not found then
    raise exception 'Enlace no encontrado' using errcode = 'P0002';
  end if;

  if p_wompi_link_id is null then
    if link.status = 'creating' then
      update public.charge_links set status = 'failed' where id = link.id;
    end if;
    return;
  end if;

  if link.status in ('creating', 'failed') then
    update public.charge_links
      set status = case when link.status = 'creating'
            then 'active' else 'inactive' end,
          wompi_link_id = p_wompi_link_id, url = p_url
      where id = link.id;
  end if;
end $$;

revoke execute on function public.finish_charge_link(uuid, text, text)
  from public, anon;
grant execute on function public.finish_charge_link(uuid, text, text)
  to authenticated;

-- Marca enlaces retirados como desactivados en Wompi.
create function public.confirm_charge_links_deactivated(p_link_ids uuid[])
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (select public.is_manager()) then
    raise exception 'Sin acceso' using errcode = '42501';
  end if;
  update public.charge_links set wompi_deactivated_at = now()
    where id = any (p_link_ids) and status = 'inactive'
      and wompi_deactivated_at is null;
end $$;

revoke execute on function public.confirm_charge_links_deactivated(uuid[])
  from public, anon;
grant execute on function public.confirm_charge_links_deactivated(uuid[])
  to authenticated;

-- El cobro con su enlace vigente: null si no hay uno sin vencer o si el cobro
-- ya no está pending. Con la RLS
-- de quien consulta: null si no existe o no lo puede ver.
create function public.get_charge(p_charge_id uuid)
returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id,
    'source', c.source,
    'external_order_id', c.external_order_id,
    'concept', c.concept,
    'amount', c.amount,
    'currency', c.currency,
    'status', c.status,
    'created_at', c.created_at,
    'link', (
      select jsonb_build_object('id', l.id, 'url', l.url,
        'expires_at', l.expires_at)
      from public.charge_links l
      where l.charge_id = c.id and l.status = 'active' and l.expires_at > now()
        and c.status = 'pending'
    )
  )
  from public.charges c
  where c.id = p_charge_id
$$;

revoke execute on function public.get_charge(uuid) from public, anon;
grant execute on function public.get_charge(uuid) to authenticated;
