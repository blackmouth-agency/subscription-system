-- #57: URL de retorno de cada cobro único. Wompi devuelve al cliente a ella
-- (`redirect_url` del payment link) al terminar el pago.
--
-- El cobro la guarda y cada enlace que se reserva la copia: un enlace
-- renovado conserva la misma. Los cobros anteriores quedan sin URL.
--
-- La API anterior sigue funcionando: llama a create_charge con nombres y sin
-- p_redirect_url, que es opcional.

-- Orígenes (esquema, host y puerto) a los que Wompi puede devolver al
-- cliente, por `source`. Solo se asignan por SQL, como los roles: en local
-- los pone seed.sql y en la nube se insertan a mano (docs/lacre.md). Así
-- nadie, ni llamando a create_charge por PostgREST, usa Economía para
-- redirigir a otro sitio.
create table public.charge_redirect_origins (
  source text not null check (source in ('lacre')),
  origin text not null check (origin ~ (
    '^(https://[a-z0-9.-]+(:[0-9]+)?'
    || '|http://(127\.0\.0\.1|localhost)(:[0-9]+)?)$')),
  primary key (source, origin)
);

alter table public.charge_redirect_origins enable row level security;
revoke all on public.charge_redirect_origins from anon, authenticated;

-- Solo https, o http en 127.0.0.1/localhost (local), sin usuario ni clave.
create function public.is_valid_redirect_url(p_url text)
returns boolean
language sql immutable set search_path = '' as $$
  select length(p_url) <= 2000 and p_url ~ (
    '^(https://[^/?#@\s\\]+|http://(127\.0\.0\.1|localhost)(:[0-9]+)?)'
    || '([/?#][^\s\\]*)?$')
$$;

revoke execute on function public.is_valid_redirect_url(text)
  from public, anon, authenticated;

-- Formato válido y origen permitido para el `source`. La API normaliza la
-- URL (host en minúsculas, sin el puerto por defecto); una URL sin normalizar
-- no coincide con el origen y se rechaza.
create function public.is_allowed_redirect_url(p_source text, p_url text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_valid_redirect_url(p_url) and exists (
    select 1 from public.charge_redirect_origins
    where source = p_source
      and origin = substring(p_url from '^[a-z]+://[^/?#]+'))
$$;

revoke execute on function public.is_allowed_redirect_url(text, text)
  from public, anon, authenticated;

alter table public.charges
  add column redirect_url text
    check (redirect_url is null
      or public.is_valid_redirect_url(redirect_url));

alter table public.charge_links
  add column redirect_url text;

-- La URL con que llegó cada Idempotency-Key. Las claves guardadas antes de
-- este cambio no traían URL, así que no se comparan por ella: Lacre reintenta
-- con la misma clave (el id del pedido) para renovar el enlace, y no debe
-- recibir 409 por un dato que antes no se guardaba.
alter table public.charge_requests
  add column redirect_url text,
  add column compares_redirect_url boolean not null default false;

-- ¿La solicitud guardada para una Idempotency-Key es la misma? Las claves
-- sin Cliente (antes de LACRE-11) no se comparan por Cliente, ni las
-- anteriores a la URL de retorno por URL.
create function public.charge_request_matches(
  req public.charge_requests,
  p_source text,
  p_external_order_id text,
  p_concept text,
  p_amount integer,
  p_currency text,
  p_client_name text,
  p_client_email text,
  p_client_type text,
  p_redirect_url text
) returns boolean
language sql immutable set search_path = '' as $$
  select (req.source, req.external_order_id, req.concept, req.amount,
      req.currency) is not distinct from (p_source, p_external_order_id,
      p_concept, p_amount, p_currency)
    and (req.client_email is null
      or (req.client_name, lower(req.client_email), req.client_type)
        is not distinct from (p_client_name, lower(p_client_email),
        p_client_type))
    and (not req.compares_redirect_url
      or req.redirect_url is not distinct from p_redirect_url)
$$;

revoke execute on function public.charge_request_matches(
  public.charge_requests, text, text, text, integer, text, text, text, text,
  text) from public, anon, authenticated;

-- create_charge con la URL de retorno (opcional). Reemplaza la de nueve
-- parámetros: con el valor por defecto, una llamada sin la URL sigue
-- resolviendo a esta.
--
-- Errores: 42501 sin acceso; P0001 conflicto (409); 23514 datos inválidos.
--
-- La segunda comparación (solicitudes simultáneas) usa la misma regla que la
-- primera: la clave la guardó esta función, con Cliente y con URL.
drop function public.create_charge(text, text, text, integer, text, uuid,
  text, text, text);

create function public.create_charge(
  p_source text,
  p_external_order_id text,
  p_concept text,
  p_amount integer,
  p_currency text,
  p_idempotency_key uuid,
  p_client_name text,
  p_client_email text,
  p_client_type text,
  p_redirect_url text default null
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

  if coalesce(v_name, '') = '' or length(v_name) > 100
      or coalesce(v_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      or length(v_email) > 254
      or coalesce(p_client_type, '') not in ('commercial', 'natural') then
    raise exception 'Datos del cliente inválidos' using errcode = '23514';
  end if;

  if p_redirect_url is not null
      and not public.is_allowed_redirect_url(p_source, p_redirect_url) then
    raise exception 'URL de retorno no permitida' using errcode = '23514';
  end if;

  -- Primera comparación de idempotencia: la clave ya estaba guardada.
  select * into req from public.charge_requests
    where idempotency_key = p_idempotency_key;
  if found then
    if not public.charge_request_matches(req, p_source, p_external_order_id,
        p_concept, p_amount, p_currency, v_name, v_email, p_client_type,
        p_redirect_url) then
      raise exception 'La clave de idempotencia ya se usó con otros datos';
    end if;
    return query select req.charge_id, false;
    return;
  end if;

  -- El Cliente solo se busca o crea si el pedido todavía no tiene cobro.
  if not exists (select 1 from public.charges
      where source = p_source and external_order_id = p_external_order_id) then
    v_client_id := public.find_or_create_charge_client(v_name, v_email,
      p_client_type);
  end if;

  -- Si otra solicitud crea el mismo pedido a la vez, esta espera su commit
  -- y no inserta nada.
  insert into public.charges (source, external_order_id, concept, amount,
    currency, created_by, client_id, redirect_url)
  values (p_source, p_external_order_id, p_concept, p_amount, p_currency,
    auth.uid(), v_client_id, p_redirect_url)
  on conflict (source, external_order_id) do nothing
  returning * into ch;
  is_new := found;

  -- Un pedido que ya tiene cobro lo conserva con su Cliente y su URL de
  -- retorno. El «un cobro por pedido» no compara ninguno de los dos.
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
    client_email, client_type, redirect_url, compares_redirect_url)
  values (p_idempotency_key, ch.id, p_source, p_external_order_id, p_concept,
    p_amount, p_currency, auth.uid(), v_name, v_email, p_client_type,
    p_redirect_url, true)
  on conflict (idempotency_key) do nothing;

  -- Segunda comparación: la misma clave llegó a la vez con otra solicitud
  -- que la guardó primero.
  if not found then
    select * into req from public.charge_requests
      where idempotency_key = p_idempotency_key;
    if not public.charge_request_matches(req, p_source, p_external_order_id,
        p_concept, p_amount, p_currency, v_name, v_email, p_client_type,
        p_redirect_url) then
      raise exception 'La clave de idempotencia ya se usó con otros datos';
    end if;
    return query select req.charge_id, false;
    return;
  end if;

  return query select ch.id, is_new;
end $$;

revoke execute on function public.create_charge(text, text, text, integer,
  text, uuid, text, text, text, text) from public, anon;
grant execute on function public.create_charge(text, text, text, integer,
  text, uuid, text, text, text, text) to authenticated;

-- prepare_charge_link igual que antes, pero el enlace que reserva copia la
-- URL de retorno del cobro: `create.redirect_url` en el plan.
create or replace function public.prepare_charge_link(p_charge_id uuid)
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
      insert into public.charge_links (charge_id, amount, currency, expires_at,
        redirect_url)
      values (ch.id, ch.amount, ch.currency,
        date_trunc('second', now()) + interval '2 hours', ch.redirect_url)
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
