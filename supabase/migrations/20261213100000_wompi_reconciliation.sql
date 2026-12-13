-- LACRE-7: conciliación genérica de Wompi. La API consulta GET /transactions
-- por rango de fechas y pasa cada transacción final por la misma entrada que
-- el webhook (apply_wompi_transaction), guardándola en wompi_events con el
-- mismo unique (transaction_id, status): repetirla es inocuo. La inician el
-- botón «Conciliar ahora» del admin y una tarea diaria (pg_cron + pg_net).

-- De dónde vino cada evento: del webhook o de la conciliación. Las filas
-- anteriores son todas del webhook.
alter table public.wompi_events
  add column origin text not null default 'webhook'
    check (origin in ('webhook', 'reconciliation'));

-- Guarda una transacción de Wompi una sola vez (transaction_id + status) y la
-- aplica a su destino, en la transacción de quien la llama. La usan el
-- webhook y la conciliación. Un evento repetido, aunque llegue a la vez,
-- espera al primero y no hace nada.
create function public.record_wompi_transaction(
  p_origin text,
  p_event text,
  p_transaction jsonb,
  p_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  event_id uuid;
  target uuid;
begin
  insert into public.wompi_events (event, transaction_id, status,
    payment_link_id, payload, origin)
  values (p_event, p_transaction ->> 'id', p_transaction ->> 'status',
    p_transaction ->> 'payment_link_id', p_payload, p_origin)
  on conflict (transaction_id, status) do nothing
  returning id into event_id;

  if event_id is null then
    return jsonb_build_object('duplicate', true);
  end if;

  target := public.apply_wompi_transaction(p_transaction);
  update public.wompi_events set charge_id = target where id = event_id;
  return jsonb_build_object('duplicate', false, 'charge_id', target);
end $$;

-- El webhook (LACRE-6), ahora sobre record_wompi_transaction. Mismo contrato.
create or replace function public.receive_wompi_event(p_event jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  tx jsonb := p_event -> 'data' -> 'transaction';
begin
  if tx ->> 'id' is null or public.wompi_status_rank(tx ->> 'status') is null
  then
    raise exception 'Evento de Wompi inválido' using errcode = '22023';
  end if;
  return public.record_wompi_transaction('webhook', p_event ->> 'event', tx,
    p_event);
end $$;

-- ¿La transacción tiene un destino conocido? Hoy, un enlace de cobro único;
-- la historia 15 agrega las mensualidades.
create function public.wompi_transaction_has_target(p_transaction jsonb)
returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.charge_links
    where wompi_link_id = p_transaction ->> 'payment_link_id'
  )
$$;

-- Concilia una transacción de GET /transactions. La llaman el admin (con su
-- JWT) y la tarea diaria (con la llave secreta). Devuelve `result`:
-- - not_final: PENDING u otro estado que no es final; no se aplica.
-- - ignored: sin destino conocido; no se guarda, así una historia posterior
--   que agregue ese destino todavía puede conciliarla.
-- - duplicate: ya estaba registrada (por el webhook o por otra conciliación).
-- - recovered: no estaba; quedó guardada y aplicada como lo habría hecho el
--   webhook.
-- Cada transacción va en su propia llamada (y transacción de la base): la
-- conciliación no bloquea filas mientras procesa las demás.
create function public.reconcile_wompi_transaction(p_transaction jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  if not ((select auth.jwt() ->> 'role') = 'service_role'
      or (select public.is_admin())) then
    raise exception 'Sin acceso' using errcode = '42501';
  end if;

  if p_transaction ->> 'id' is null then
    raise exception 'Transacción de Wompi inválida' using errcode = '22023';
  end if;

  if not coalesce(p_transaction ->> 'status'
      = any (array['APPROVED', 'DECLINED', 'ERROR', 'VOIDED']), false) then
    return jsonb_build_object('result', 'not_final');
  end if;

  if not public.wompi_transaction_has_target(p_transaction) then
    return jsonb_build_object('result', 'ignored');
  end if;

  result := public.record_wompi_transaction('reconciliation',
    'transaction.updated', p_transaction,
    jsonb_build_object('data', jsonb_build_object('transaction',
      p_transaction)));
  if (result ->> 'duplicate')::boolean then
    return jsonb_build_object('result', 'duplicate');
  end if;
  return jsonb_build_object('result', 'recovered',
    'charge_id', result -> 'charge_id');
end $$;

revoke execute on function public.record_wompi_transaction(text, text, jsonb,
  jsonb) from public, anon, authenticated, service_role;
revoke execute on function public.wompi_transaction_has_target(jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function public.reconcile_wompi_transaction(jsonb)
  from public, anon;
grant execute on function public.reconcile_wompi_transaction(jsonb)
  to authenticated, service_role;

-- Tarea diaria: pg_cron llama por pg_net a POST /api/wompi/reconcile/scheduled
-- con el secreto compartido. La URL y el secreto viven en Vault (ver
-- docs/lacre.md); si faltan, no se llama a nada y queda un aviso en el log.
create extension if not exists pg_net with schema extensions;

create function public.request_wompi_reconciliation()
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  base_url text;
  secret text;
begin
  select decrypted_secret into base_url from vault.decrypted_secrets
    where name = 'functions_url';
  select decrypted_secret into secret from vault.decrypted_secrets
    where name = 'wompi_reconcile_secret';
  if base_url is null or secret is null then
    raise warning 'Conciliación de Wompi sin configurar (Vault)';
    return null;
  end if;
  return net.http_post(
    url := rtrim(base_url, '/') || '/api/wompi/reconcile/scheduled',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-reconcile-secret', secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
end $$;

revoke execute on function public.request_wompi_reconciliation()
  from public, anon, authenticated, service_role;

-- 06:00 UTC = 01:00 en Bogotá, después de generar las mensualidades. Revisa
-- los últimos días, así que un día que falle lo recupera el siguiente.
select cron.schedule('reconcile-wompi', '0 6 * * *',
  $$select public.request_wompi_reconciliation()$$);
