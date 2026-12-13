-- Hora en que ocurrió cada intento en Wompi (`transaction.created_at`). La
-- conciliación registra las transacciones en paralelo, así que el orden de
-- registro (`created_at`) no es el real; los intentos se ordenan por esta
-- hora y, si falta, por la de registro.
alter table public.charge_attempts add column wompi_created_at timestamptz;

-- Los intentos ya registrados la toman del evento que los creó.
update public.charge_attempts a
  set wompi_created_at = e.created_at
  from (
    select distinct on (transaction_id) transaction_id,
      (payload -> 'data' -> 'transaction' ->> 'created_at')::timestamptz
        as created_at
    from public.wompi_events
    where payload -> 'data' -> 'transaction' ->> 'created_at'
      ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
    order by transaction_id, received_at
  ) e
  where e.transaction_id = a.wompi_transaction_id;

-- Igual que en 20261212100000_wompi_events.sql, más `wompi_created_at`.
create or replace function public.apply_charge_transaction(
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
  tx_created_at timestamptz;
begin
  -- Una fecha ausente o mal formada no debe impedir registrar el intento.
  begin
    tx_created_at := (p_transaction ->> 'created_at')::timestamptz;
  exception when others then
    tx_created_at := null;
  end;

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
      payment_method_type, reference, wompi_created_at)
    values (ch.id, p_link_id, p_transaction ->> 'id', tx_status, tx_amount,
      tx_currency, p_transaction ->> 'payment_method_type',
      p_transaction ->> 'reference', tx_created_at)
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
