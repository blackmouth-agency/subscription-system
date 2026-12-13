-- Lectura de cobros únicos para el portal admin (LACRE-8). Security invoker:
-- la RLS de charges decide quién ve qué; la API exige además is_admin.

-- Una página del listado, más reciente primero, con el total y los totales
-- de todo el filtro (Pagados · Pendientes · En revisión: monto, cantidad y
-- porcentaje del monto). `any` dice si existe algún cobro, con o sin filtros.
create function public.list_charges(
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
        select id, source, external_order_id, concept, amount, currency,
          status, review_reason, created_at
        from f order by created_at desc, id limit p_limit offset p_offset
      ) r), '[]'))
$$;

revoke execute on function public.list_charges(text, text, text, date, date, integer, integer)
  from public, anon;
grant execute on function public.list_charges(text, text, text, date, date, integer, integer)
  to authenticated;

-- Detalle del cobro para el modal: todos sus enlaces y sus intentos, del más
-- antiguo al más reciente (los intentos, por la hora de Wompi). Un enlace está vigente (current) si sigue activo y
-- no ha vencido; retirado (inactive) si con él se aprobó un pago o se retiró
-- antes de vencer; si no, vencido (expired). Los enlaces que Wompi no llegó a
-- crear no tienen url y no se muestran. Null si el cobro no existe o no se
-- ve.
create function public.get_charge_activity(p_charge_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'links', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', l.id,
          'url', l.url,
          'state', case
            when l.status = 'active' and l.expires_at > now() then 'current'
            when exists (
              select 1 from public.charge_attempts a
              where a.charge_link_id = l.id and a.status = 'APPROVED'
            ) then 'inactive'
            when l.expires_at <= now() then 'expired'
            else 'inactive'
          end,
          'expires_at', l.expires_at,
          'created_at', l.created_at)
        order by l.created_at, l.id)
      from public.charge_links l
      where l.charge_id = c.id and l.status in ('active', 'inactive')
    ), '[]'),
    'attempts', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', a.id,
          'wompi_transaction_id', a.wompi_transaction_id,
          'link_id', a.charge_link_id,
          'status', a.status,
          'amount', a.amount_in_cents / 100,
          'currency', a.currency,
          'payment_method_type', a.payment_method_type,
          'created_at', coalesce(a.wompi_created_at, a.created_at))
        order by coalesce(a.wompi_created_at, a.created_at), a.id)
      from public.charge_attempts a
      where a.charge_id = c.id
    ), '[]'))
  from public.charges c
  where c.id = p_charge_id
$$;

revoke execute on function public.get_charge_activity(uuid) from public, anon;
grant execute on function public.get_charge_activity(uuid) to authenticated;
