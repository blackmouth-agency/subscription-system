-- LACRE-11: cada cobro único queda ligado a un Cliente. Quien lo pide envía
-- nombre, correo y tipo; el Cliente se busca por correo, sin distinguir
-- mayúsculas, y se crea si no existe (sin Usuario). Los cobros anteriores
-- quedan sin Cliente.
--
-- Migración solo aditiva: la API anterior sigue funcionando con ella. El
-- Cliente es opcional hasta que la API lo exija en un despliegue posterior.

-- Tipo del Cliente: comercial (empresa) o natural (persona). Los que ya
-- existen son los de las suscripciones: comerciales.
alter table public.clients
  add column type text not null default 'commercial'
    check (type in ('commercial', 'natural'));

-- Búsqueda por correo sin mayúsculas. Sin unique: puede haber correos
-- repetidos entre los Clientes que creó el admin.
create index clients_email_lower_idx on public.clients (lower(email));

-- Nulo en los cobros sin Cliente (los anteriores a LACRE-11).
alter table public.charges
  add column client_id uuid references public.clients (id);

create index charges_client_idx on public.charges (client_id);

-- Los datos del Cliente con que llegó cada Idempotency-Key (nulos en las
-- que llegaron sin Cliente).
alter table public.charge_requests
  add column client_name text,
  add column client_email text,
  add column client_type text;

-- Busca el Cliente por correo (el más antiguo si hay varios) o lo crea. Si
-- ya existe no le cambia nada. El candado por correo evita que dos cobros
-- simultáneos lo dupliquen. Solo la llama create_charge().
create function public.find_or_create_charge_client(
  p_name text,
  p_email text,
  p_type text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  found_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('clients:' || lower(p_email)));
  select id into found_id from public.clients
    where lower(email) = lower(p_email)
    order by created_at, id
    limit 1;
  if found_id is null then
    insert into public.clients (name, email, type)
    values (p_name, p_email, p_type)
    returning id into found_id;
  end if;
  return found_id;
end $$;

revoke execute on function
  public.find_or_create_charge_client(text, text, text)
  from public, anon, authenticated;

-- create_charge con el Cliente: los tres datos o ninguno. La de seis
-- parámetros no cambia, para que la API anterior siga funcionando si se
-- revierte el despliegue.
--
-- La API ya valida el Cliente con zod (400 con el detalle); esta función lo
-- valida otra vez porque se puede llamar por PostgREST sin pasar por la API.
-- Las reglas de las dos deben coincidir.
--
-- Errores: 42501 sin acceso; P0001 conflicto (409); 23514 datos inválidos.
create function public.create_charge(
  p_source text,
  p_external_order_id text,
  p_concept text,
  p_amount integer,
  p_currency text,
  p_idempotency_key uuid,
  p_client_name text,
  p_client_email text,
  p_client_type text
) returns table (charge_id uuid, created boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  req public.charge_requests;
  ch public.charges;
  is_new boolean := false;
  v_name text := btrim(p_client_name);
  v_email text := btrim(p_client_email);
  v_client_id uuid;
begin
  if not (select public.is_manager()) then
    raise exception 'Sin acceso' using errcode = '42501';
  end if;

  if p_client_name is not null or p_client_email is not null
      or p_client_type is not null then
    if coalesce(v_name, '') = '' or length(v_name) > 100
        or coalesce(v_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
        or length(v_email) > 254
        or coalesce(p_client_type, '') not in ('commercial', 'natural') then
      raise exception 'Datos del cliente inválidos' using errcode = '23514';
    end if;
  end if;

  -- Primera comparación de idempotencia: la clave ya estaba guardada. Si se
  -- guardó sin Cliente (con la create_charge anterior o sin `client`), no se
  -- compara por Cliente: reintentar no debe dar 409 por un dato que antes no
  -- se guardaba.
  select * into req from public.charge_requests
    where idempotency_key = p_idempotency_key;
  if found then
    if (req.source, req.external_order_id, req.concept, req.amount,
        req.currency) is distinct from (p_source, p_external_order_id,
        p_concept, p_amount, p_currency)
      or (req.client_email is not null
        and (req.client_name, lower(req.client_email), req.client_type)
          is distinct from (v_name, lower(v_email), p_client_type)) then
      raise exception 'La clave de idempotencia ya se usó con otros datos';
    end if;
    return query select req.charge_id, false;
    return;
  end if;

  -- El Cliente solo se busca o crea si el pedido todavía no tiene cobro.
  if v_email is not null and not exists (select 1 from public.charges
      where source = p_source and external_order_id = p_external_order_id) then
    v_client_id := public.find_or_create_charge_client(v_name, v_email,
      p_client_type);
  end if;

  -- Si otra solicitud crea el mismo pedido a la vez, esta espera su commit
  -- y no inserta nada.
  insert into public.charges (source, external_order_id, concept, amount,
    currency, created_by, client_id)
  values (p_source, p_external_order_id, p_concept, p_amount, p_currency,
    auth.uid(), v_client_id)
  on conflict (source, external_order_id) do nothing
  returning * into ch;
  is_new := found;

  -- Un pedido que ya tiene cobro lo conserva con su Cliente (o sin él). El
  -- «un cobro por pedido» no compara el Cliente.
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
    external_order_id, concept, amount, currency, created_by, client_name,
    client_email, client_type)
  values (p_idempotency_key, ch.id, p_source, p_external_order_id, p_concept,
    p_amount, p_currency, auth.uid(), v_name, v_email, p_client_type)
  on conflict (idempotency_key) do nothing;

  -- Segunda comparación: la misma clave llegó a la vez con otra solicitud
  -- que la guardó primero. Esa solicitud es de esta misma versión, así que
  -- su Cliente (o su falta de Cliente) se compara tal cual, sin la excepción
  -- de las claves anteriores.
  if not found then
    select * into req from public.charge_requests
      where idempotency_key = p_idempotency_key;
    if (req.source, req.external_order_id, req.concept, req.amount,
        req.currency, req.client_name, lower(req.client_email),
        req.client_type) is distinct from (p_source, p_external_order_id,
        p_concept, p_amount, p_currency, v_name, lower(v_email),
        p_client_type) then
      raise exception 'La clave de idempotencia ya se usó con otros datos';
    end if;
    return query select req.charge_id, false;
    return;
  end if;

  return query select ch.id, is_new;
end $$;

revoke execute on function public.create_charge(text, text, text, integer,
  text, uuid, text, text, text) from public, anon;
grant execute on function public.create_charge(text, text, text, integer,
  text, uuid, text, text, text) to authenticated;

-- list_charges con el Cliente de cada fila (null en los cobros sin Cliente).
-- El admin ve los Clientes por RLS; el join no cambia quién ve qué cobro.
create or replace function public.list_charges(
  p_status text default null,
  p_source text default null,
  p_q text default null,
  p_from date default null,
  p_to date default null,
  p_limit integer default 10,
  p_offset integer default 0
) returns jsonb language sql stable set search_path = '' as $$
  with f as materialized (
    select * from public.charges c
    where (p_status is null or c.status = p_status)
      and (p_source is null or c.source = p_source)
      -- Las fechas del filtro son días de Bogotá.
      and (p_from is null
        or (c.created_at at time zone 'America/Bogota')::date >= p_from)
      and (p_to is null
        or (c.created_at at time zone 'America/Bogota')::date <= p_to)
      and (nullif(trim(p_q), '') is null or strpos(lower(extensions.unaccent(
          c.external_order_id || ' ' || c.concept)),
        lower(extensions.unaccent(trim(p_q)))) > 0)
  )
  select jsonb_build_object(
    'any', exists (select 1 from public.charges),
    'total', (select count(*) from f),
    'totals', (
      select jsonb_agg(jsonb_build_object('status', status, 'amount', amount,
        'count', n, 'percent', percent) order by ord)
      from (
        select *, coalesce(round(
          100.0 * amount / nullif(sum(amount) over (), 0)), 0)::int as percent
        from (
          select v.status, v.ord, coalesce(sum(f.amount), 0) as amount,
            count(f.id) as n
          from (values ('paid', 1), ('pending', 2), ('review', 3))
            v(status, ord)
          left join f on f.status = v.status
          group by v.status, v.ord
        ) g
      ) t),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id)
      from (
        select f.id, f.source, f.external_order_id, f.concept, f.amount,
          f.currency, f.status, f.review_reason, f.created_at,
          (select jsonb_build_object('id', cl.id, 'name', cl.name,
              'email', cl.email, 'type', cl.type)
            from public.clients cl where cl.id = f.client_id) as client
        from f order by f.created_at desc, f.id limit p_limit offset p_offset
      ) r), '[]'))
$$;
