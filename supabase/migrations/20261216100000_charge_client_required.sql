-- LACRE-11: el Cliente es obligatorio en cada cobro único nuevo.
--
-- Se borra la create_charge de seis parámetros (sin Cliente): seguía con
-- EXECUTE para authenticated, así que un Manager podía crear por PostgREST
-- cobros sin Cliente. Borrarla quita también el camino de reversión a la API
-- que no enviaba el Cliente.
drop function public.create_charge(text, text, text, integer, text, uuid);

-- create_charge exige el Cliente: nombre, correo y tipo (23514 si falta o es
-- inválido). Los cobros y las claves anteriores siguen sin Cliente.
--
-- La API ya valida el Cliente con zod (400 con el detalle); esta función lo
-- valida otra vez porque se puede llamar por PostgREST sin pasar por la API.
-- Las reglas de las dos deben coincidir.
--
-- Errores: 42501 sin acceso; P0001 conflicto (409); 23514 datos inválidos.
create or replace function public.create_charge(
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

  if coalesce(v_name, '') = '' or length(v_name) > 100
      or coalesce(v_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      or length(v_email) > 254
      or coalesce(p_client_type, '') not in ('commercial', 'natural') then
    raise exception 'Datos del cliente inválidos' using errcode = '23514';
  end if;

  -- Primera comparación de idempotencia: la clave ya estaba guardada. Si se
  -- guardó sin Cliente (antes de exigirlo), no se compara por Cliente:
  -- reintentar no debe dar 409 por un dato que antes no se guardaba.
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
  if not exists (select 1 from public.charges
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

  -- Un pedido que ya tiene cobro lo conserva con su Cliente (o sin él, si es
  -- anterior a LACRE-11). El «un cobro por pedido» no compara el Cliente.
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
  -- que la guardó primero. Esa solicitud pasó por esta misma función, así
  -- que trae Cliente y se compara tal cual, sin la excepción de las claves
  -- anteriores.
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
