-- LACRE-6: webhook genérico de Wompi. Cada evento se guarda una sola vez
-- (transaction_id + status) y se resuelve su destino: hoy, el cobro único del
-- enlace (payment_link_id); la historia 15 agrega las mensualidades.

-- Motivo de la revisión y el intento que pagó el cobro.
alter table public.charges
  add column review_reason text
    check (review_reason in ('amount_mismatch', 'currency_mismatch',
      'double_payment')),
  add column paid_attempt_id uuid references public.charge_attempts (id),
  add constraint charges_review_status_check
    check (status = 'review' or review_reason is null),
  add constraint charges_paid_attempt_status_check
    check (status <> 'pending' or paid_attempt_id is null);

-- Eventos de Wompi tal como llegaron. Los escribe solo receive_wompi_event()
-- (webhook, con la llave secreta); el admin los lee.
create table public.wompi_events (
  id uuid primary key default gen_random_uuid(),
  event text not null,
  transaction_id text not null,
  status text not null,
  payment_link_id text,
  -- Destino resuelto: null si el enlace no es de un cobro conocido.
  charge_id uuid references public.charges (id),
  payload jsonb not null,
  received_at timestamptz not null default now(),
  -- Repetir un evento no hace nada.
  unique (transaction_id, status)
);

create index wompi_events_charge_idx on public.wompi_events (charge_id);

alter table public.wompi_events enable row level security;

create policy "Los admins ven los eventos de Wompi"
  on public.wompi_events for select to authenticated
  using ((select public.is_admin()));

grant select on public.wompi_events to authenticated;

-- Orden de los estados de una transacción: PENDING primero, luego el
-- resultado final y VOIDED (anulación de una aprobada) al final. Un estado
-- que llega tarde (de menor orden) no hace retroceder el intento.
create function public.wompi_status_rank(p_status text)
returns integer
language sql immutable set search_path = '' as $$
  select case p_status
    when 'PENDING' then 0
    when 'APPROVED' then 1
    when 'DECLINED' then 1
    when 'ERROR' then 1
    when 'VOIDED' then 2
  end
$$;

-- Aplica una transacción de Wompi al cobro único de su enlace, con el cobro
-- bloqueado:
-- - registra el intento (uno por transacción) o avanza su estado;
-- - APPROVED con importe y moneda del cobro: pending → paid una sola vez;
--   si no coinciden, review con el motivo; si otra transacción ya lo pagó,
--   review por doble pago;
-- - VOIDED de la transacción que lo pagó: paid → pending;
-- - DECLINED, ERROR y PENDING solo registran el intento.
-- El costo de pasarela (gateway_fee) queda nulo.
create function public.apply_charge_transaction(
  p_charge_id uuid,
  p_link_id uuid,
  p_transaction jsonb
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  ch public.charges;
  attempt public.charge_attempts;
  previous text;
  tx_status text := p_transaction ->> 'status';
  tx_amount bigint := (p_transaction ->> 'amount_in_cents')::bigint;
  tx_currency text := p_transaction ->> 'currency';
begin
  select * into ch from public.charges where id = p_charge_id for update;
  if not found then
    raise exception 'Cobro no encontrado' using errcode = 'P0002';
  end if;

  select * into attempt from public.charge_attempts
    where wompi_transaction_id = p_transaction ->> 'id' for update;
  previous := attempt.status;

  if attempt.id is null then
    insert into public.charge_attempts (charge_id, charge_link_id,
      wompi_transaction_id, status, amount_in_cents, currency,
      payment_method_type, reference)
    values (ch.id, p_link_id, p_transaction ->> 'id', tx_status, tx_amount,
      tx_currency, p_transaction ->> 'payment_method_type',
      p_transaction ->> 'reference')
    returning * into attempt;
  elsif public.wompi_status_rank(tx_status)
      > public.wompi_status_rank(previous) then
    update public.charge_attempts
      set status = tx_status, updated_at = now()
      where id = attempt.id
      returning * into attempt;
  else
    -- Mismo estado u otro anterior que llegó tarde: no cambia nada.
    return;
  end if;

  if tx_status = 'APPROVED' then
    if ch.status = 'paid' then
      update public.charges
        set status = 'review', review_reason = 'double_payment'
        where id = ch.id;
    elsif ch.status = 'pending' then
      if tx_currency is distinct from ch.currency then
        update public.charges
          set status = 'review', review_reason = 'currency_mismatch'
          where id = ch.id;
      elsif tx_amount is distinct from ch.amount::bigint * 100 then
        update public.charges
          set status = 'review', review_reason = 'amount_mismatch'
          where id = ch.id;
      else
        update public.charges
          set status = 'paid', paid_attempt_id = attempt.id
          where id = ch.id;
        -- El enlace pagado ya no sirve (es de un solo uso) y Wompi lo
        -- desactivó; si hubiera otro vigente, queda retirado para
        -- desactivarlo en Wompi.
        update public.charge_links
          set status = 'inactive',
              wompi_deactivated_at = case when id = p_link_id
                then now() end
          where charge_id = ch.id and status = 'active';
      end if;
    end if;
    -- En review sigue en review: la revisión la resuelve el admin.
  elsif tx_status = 'VOIDED' and ch.status = 'paid'
      and ch.paid_attempt_id = attempt.id then
    update public.charges
      set status = 'pending', paid_attempt_id = null
      where id = ch.id;
  end if;
end $$;

-- Resuelve el destino de una transacción de Wompi y la aplica. Devuelve el
-- cobro único afectado o null si no hay destino conocido. Genérica para el
-- webhook y la conciliación (LACRE-7); las mensualidades se agregan aquí.
create function public.apply_wompi_transaction(p_transaction jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  link public.charge_links;
begin
  if p_transaction ->> 'payment_link_id' is not null then
    select * into link from public.charge_links
      where wompi_link_id = p_transaction ->> 'payment_link_id';
    if found then
      perform public.apply_charge_transaction(link.charge_id, link.id,
        p_transaction);
      return link.charge_id;
    end if;
  end if;
  return null;
end $$;

-- Guarda un evento de Wompi con la firma ya verificada y lo aplica, todo en
-- una transacción: si algo falla no queda nada y el webhook no responde 200,
-- así Wompi lo reintenta. Un evento repetido (mismo transaction_id y status),
-- aunque llegue a la vez, espera al primero y no hace nada.
create function public.receive_wompi_event(p_event jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  tx jsonb := p_event -> 'data' -> 'transaction';
  event_id uuid;
  target uuid;
begin
  if tx ->> 'id' is null or public.wompi_status_rank(tx ->> 'status') is null
  then
    raise exception 'Evento de Wompi inválido' using errcode = '22023';
  end if;

  insert into public.wompi_events (event, transaction_id, status,
    payment_link_id, payload)
  values (p_event ->> 'event', tx ->> 'id', tx ->> 'status',
    tx ->> 'payment_link_id', p_event)
  on conflict (transaction_id, status) do nothing
  returning id into event_id;

  if event_id is null then
    return jsonb_build_object('duplicate', true);
  end if;

  target := public.apply_wompi_transaction(tx);
  update public.wompi_events set charge_id = target where id = event_id;
  return jsonb_build_object('duplicate', false, 'charge_id', target);
end $$;

revoke execute on function public.wompi_status_rank(text)
  from public, anon, authenticated;
revoke execute on function public.apply_charge_transaction(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function public.apply_wompi_transaction(jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function public.receive_wompi_event(jsonb)
  from public, anon, authenticated;
grant execute on function public.receive_wompi_event(jsonb) to service_role;

-- get_charge con el motivo de la revisión.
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
    )
  )
  from public.charges c
  where c.id = p_charge_id
$$;
