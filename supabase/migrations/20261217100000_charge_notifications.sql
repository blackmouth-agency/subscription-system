-- Aviso de pago a Lacre (lacre#14). Cuando un cobro único de Lacre pasa a
-- paid queda, en la misma transacción, un aviso pendiente. Un despachador (la
-- API, llamada cada minuto por pg_cron + pg_net) lo envía firmado a Lacre y
-- lo reintenta, cada vez más espaciado, hasta que Lacre responda 2xx. Si Lacre
-- lo rechaza (404 pedido desconocido, 409 monto distinto) es una falla
-- definitiva: no se reintenta y el admin la ve en la tabla. Lacre procesa cada
-- evento una sola vez (por su id).

create table public.charge_notifications (
  -- Es también el id del evento que recibe Lacre.
  id uuid primary key default gen_random_uuid(),
  charge_id uuid not null references public.charges (id),
  -- El evento tal como se envía (sin la firma, que se calcula al enviar).
  payload jsonb not null,
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  -- Nulo cuando ya no se reintenta (entregado o fallido).
  next_attempt_at timestamptz default now(),
  last_attempt_at timestamptz,
  last_error text,
  delivered_at timestamptz,
  -- Lacre lo rechazó: falla definitiva, ver `last_error`.
  failed_at timestamptz,
  check (failed_at is null or (next_attempt_at is null
    and delivered_at is null))
);

-- Los pendientes, en el orden en que tocan.
create index charge_notifications_due_idx
  on public.charge_notifications (next_attempt_at)
  where delivered_at is null and failed_at is null;
create index charge_notifications_charge_idx
  on public.charge_notifications (charge_id);

alter table public.charge_notifications enable row level security;

create policy "Los admins ven los avisos de pago"
  on public.charge_notifications for select to authenticated
  using ((select public.is_admin()));

grant select on public.charge_notifications to authenticated;

-- Deja el aviso cuando un cobro de Lacre pasa a paid, sea quien sea que lo
-- cambie (webhook, conciliación). Volver a pagar tras una anulación deja
-- otro aviso, con otro evento.
create function public.queue_charge_paid_notification()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  notification_id uuid := gen_random_uuid();
begin
  insert into public.charge_notifications (id, charge_id, payload)
  values (notification_id, new.id, jsonb_build_object(
    'id', notification_id,
    'type', 'charge.paid',
    'created_at', now(),
    'data', jsonb_build_object(
      'charge_id', new.id,
      'source', new.source,
      'external_order_id', new.external_order_id,
      'amount', new.amount,
      'currency', new.currency
    )
  ));
  return null;
end $$;

create trigger charges_paid_notification
  after update of status on public.charges
  for each row
  when (new.status = 'paid' and old.status is distinct from 'paid'
    and new.source = 'lacre')
  execute function public.queue_charge_paid_notification();

-- Espera antes del siguiente intento: 1, 2, 4… minutos, hasta una hora.
create function public.charge_notification_backoff(p_attempts integer)
returns interval
language sql immutable set search_path = '' as $$
  select least(interval '1 minute' * power(2, least(p_attempts - 1, 10)),
    interval '1 hour')
$$;

-- Reclama hasta p_limit avisos pendientes cuya hora llegó: cuenta el intento
-- y fija ya el siguiente, así otro despachador no los toma mientras se envían
-- y, si este falla sin terminar, se reintentan solos.
create function public.claim_charge_notifications(p_limit integer)
returns table (id uuid, payload jsonb)
language plpgsql security definer set search_path = '' as $$
begin
  return query
  with due as (
    select n.id from public.charge_notifications n
    where n.delivered_at is null and n.failed_at is null
      and n.next_attempt_at <= now()
    order by n.next_attempt_at
    limit p_limit
    for update skip locked
  )
  update public.charge_notifications n
    set attempts = n.attempts + 1,
        last_attempt_at = now(),
        next_attempt_at = now()
          + public.charge_notification_backoff(n.attempts + 1)
    from due
    where n.id = due.id
    returning n.id, n.payload;
end $$;

-- Resultado de un envío: sin error, entregado; con error, queda para el
-- reintento ya fijado al reclamarlo, salvo que sea definitivo (`p_final`,
-- Lacre lo rechazó): entonces falla y no se reintenta.
create function public.finish_charge_notification(
  p_id uuid,
  p_error text,
  p_final boolean
)
returns void
language sql security definer set search_path = '' as $$
  update public.charge_notifications
    set delivered_at = case when p_error is null then now() end,
        failed_at = case when p_error is not null and p_final then now() end,
        next_attempt_at = case
          when p_error is null or p_final then null
          else next_attempt_at
        end,
        last_error = p_error
    where id = p_id and delivered_at is null and failed_at is null
$$;

revoke execute on function public.queue_charge_paid_notification()
  from public, anon, authenticated, service_role;
revoke execute on function public.charge_notification_backoff(integer)
  from public, anon, authenticated, service_role;
revoke execute on function public.claim_charge_notifications(integer)
  from public, anon, authenticated;
revoke execute on function public.finish_charge_notification(uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.claim_charge_notifications(integer)
  to service_role;
grant execute on function public.finish_charge_notification(uuid, text, boolean)
  to service_role;

-- Tarea de cada minuto: si hay avisos que tocan, pg_net llama a
-- POST /api/charge-notifications/dispatch con el secreto compartido. La URL y
-- el secreto viven en Vault (docs/lacre.md); si faltan, no llama a nada y deja
-- un aviso en el log.
create function public.request_charge_notifications_dispatch()
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  base_url text;
  secret text;
begin
  if not exists (select 1 from public.charge_notifications
      where delivered_at is null and failed_at is null
        and next_attempt_at <= now()) then
    return null;
  end if;
  select decrypted_secret into base_url from vault.decrypted_secrets
    where name = 'functions_url';
  select decrypted_secret into secret from vault.decrypted_secrets
    where name = 'charge_notifications_secret';
  if base_url is null or secret is null then
    raise warning 'Avisos de pago sin configurar (Vault)';
    return null;
  end if;
  return net.http_post(
    url := rtrim(base_url, '/') || '/api/charge-notifications/dispatch',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-dispatch-secret', secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
end $$;

revoke execute on function public.request_charge_notifications_dispatch()
  from public, anon, authenticated, service_role;

select cron.schedule('dispatch-charge-notifications', '* * * * *',
  $$select public.request_charge_notifications_dispatch()$$);
