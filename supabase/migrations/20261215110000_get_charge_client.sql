-- LACRE-11: el detalle del cobro (GET /api/charges/:id y la respuesta del
-- POST) trae su Cliente: nombre, correo y tipo; null si no tiene.

-- El Manager no ve la tabla clients (solo el admin, por RLS). Esta función
-- lee el Cliente de un cobro para quien ve los cobros: las mismas reglas que
-- las policies de select de charges.
create function public.charge_client(p_charge_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', cl.name, 'email', cl.email,
    'type', cl.type)
  from public.charges c
  join public.clients cl on cl.id = c.client_id
  where c.id = p_charge_id
    and ((select public.is_manager()) or (select public.is_admin()))
$$;

revoke execute on function public.charge_client(uuid) from public, anon;
grant execute on function public.charge_client(uuid) to authenticated;

-- get_charge con el Cliente. Sigue con la RLS de quien consulta: null si el
-- cobro no existe o no lo puede ver.
create or replace function public.get_charge(p_charge_id uuid)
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
    'review_reason', c.review_reason,
    'created_at', c.created_at,
    'link', (
      select jsonb_build_object('id', l.id, 'url', l.url,
        'expires_at', l.expires_at)
      from public.charge_links l
      where l.charge_id = c.id and l.status = 'active' and l.expires_at > now()
        and c.status = 'pending'
    ),
    'client', public.charge_client(c.id)
  )
  from public.charges c
  where c.id = p_charge_id
$$;
