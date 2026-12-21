begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

-- Sin los cobros, eventos y avisos que dejan otras pruebas (se restauran con
-- el rollback).
delete from public.charge_notifications;
delete from public.wompi_events;
update public.charges set paid_attempt_id = null;
delete from public.charge_attempts;
delete from public.charge_links;
delete from public.charge_requests;
delete from public.charges;

-- Ana es admin y Mara es Manager.
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@test.local'),
  ('33333333-3333-3333-3333-333333333333', 'mara@test.local');
insert into public.admins (user_id) values ('11111111-1111-1111-1111-111111111111');
insert into public.managers (user_id) values ('33333333-3333-3333-3333-333333333333');

-- Tres cobros pending de Lazefore de $1.500, cada uno con su enlace vigente.
insert into public.charges (id, source, external_order_id, concept, amount) values
  ('cccccccc-0000-0000-0000-000000000001', 'lazefore', 'n-1', 'Sello', 1500),
  ('cccccccc-0000-0000-0000-000000000002', 'lazefore', 'n-2', 'Sello', 1500),
  ('cccccccc-0000-0000-0000-000000000003', 'lazefore', 'n-3', 'Sello', 1500);
insert into public.charge_links (charge_id, wompi_link_id, url, amount,
  currency, expires_at, status)
select id, 'link_' || external_order_id, 'https://checkout.wompi.co/l/x',
  1500, 'COP', now() + interval '2 hours', 'active'
from public.charges;

create function pg_temp.event(p_link text, p_id text, p_status text,
  p_cents bigint default 150000)
returns jsonb language sql as $$
  select jsonb_build_object('event', 'transaction.updated', 'data',
    jsonb_build_object('transaction', jsonb_build_object('id', p_id,
      'status', p_status, 'amount_in_cents', p_cents, 'currency', 'COP',
      'payment_link_id', p_link, 'reference', p_id || '_ref',
      'payment_method_type', 'CARD')))
$$;

create function pg_temp.notifications(p_order text)
returns bigint language sql as $$
  select count(*) from public.charge_notifications n
  join public.charges c on c.id = n.charge_id
  where c.external_order_id = p_order
$$;

-- El webhook (con la llave secreta) paga el cobro y deja el aviso en la misma
-- transacción.
set local role service_role;
set local request.jwt.claims = '{"role": "service_role"}';
select public.receive_wompi_event(pg_temp.event('link_n-1', 't-1', 'DECLINED'));
reset role;
select is(pg_temp.notifications('n-1'), 0::bigint, 'un rechazo no deja aviso');
set local role service_role;
select public.receive_wompi_event(pg_temp.event('link_n-1', 't-2', 'APPROVED'));
select public.receive_wompi_event(pg_temp.event('link_n-1', 't-2', 'APPROVED'));
select public.receive_wompi_event(pg_temp.event('link_n-2', 'u-1', 'APPROVED', 100));
reset role;

select is(pg_temp.notifications('n-1'), 1::bigint,
  'el pago deja un aviso, una sola vez aunque el evento se repita');
select is(
  (select payload - 'id' - 'created_at' from public.charge_notifications
   where charge_id = 'cccccccc-0000-0000-0000-000000000001'),
  jsonb_build_object('type', 'charge.paid', 'data', jsonb_build_object(
    'charge_id', 'cccccccc-0000-0000-0000-000000000001',
    'source', 'lazefore', 'external_order_id', 'n-1', 'amount', 1500,
    'currency', 'COP')),
  'el aviso dice qué pedido de Lazefore se pagó'
);
select is(
  (select (payload ->> 'id')::uuid = id from public.charge_notifications
   where charge_id = 'cccccccc-0000-0000-0000-000000000001'),
  true, 'el id del evento es el del aviso'
);
select is(pg_temp.notifications('n-2'), 0::bigint,
  'un cobro en revisión no avisa');
select is(
  (select delivered_at from public.charge_notifications
   where charge_id = 'cccccccc-0000-0000-0000-000000000001'), null,
  'el aviso nace pendiente'
);

-- Una anulación y un pago nuevo avisan otra vez, con otro evento.
set local role service_role;
select public.receive_wompi_event(pg_temp.event('link_n-3', 'v-1', 'APPROVED'));
select public.receive_wompi_event(pg_temp.event('link_n-3', 'v-1', 'VOIDED'));
reset role;
select is(pg_temp.notifications('n-3'), 1::bigint, 'anular no avisa');
update public.charge_links set status = 'active', wompi_deactivated_at = null
  where wompi_link_id = 'link_n-3';
set local role service_role;
select public.receive_wompi_event(pg_temp.event('link_n-3', 'v-2', 'APPROVED'));
reset role;
select is(
  (select count(distinct payload ->> 'id') from public.charge_notifications n
   join public.charges c on c.id = n.charge_id
   where c.external_order_id = 'n-3'),
  2::bigint, 'volver a pagar deja otro aviso, con otro evento'
);
delete from public.charge_notifications
  where charge_id = 'cccccccc-0000-0000-0000-000000000003';

-- El despachador (llave secreta) reclama los avisos que tocan.
select set_config('test.notification',
  (select id::text from public.charge_notifications), true);
set local role service_role;
select is(
  (select count(*) from public.claim_charge_notifications(10)), 1::bigint,
  'reclama el aviso pendiente'
);
select is(
  (select count(*) from public.claim_charge_notifications(10)), 0::bigint,
  'un aviso reclamado no se reclama otra vez mientras se envía'
);
reset role;
select is(
  (select attempts from public.charge_notifications), 1,
  'cuenta el intento'
);
select ok(
  (select next_attempt_at between now() + interval '50 seconds'
      and now() + interval '70 seconds' from public.charge_notifications),
  'el primer reintento va en un minuto'
);

-- Un envío fallido queda para reintentar, cada vez más espaciado.
set local role service_role;
select public.finish_charge_notification(
  current_setting('test.notification')::uuid, 'HTTP 500', false);
reset role;
select is(
  (select last_error from public.charge_notifications), 'HTTP 500',
  'guarda el error del envío'
);
update public.charge_notifications set next_attempt_at = now() - interval '1 second';
set local role service_role;
select is(
  (select count(*) from public.claim_charge_notifications(10)), 1::bigint,
  'al llegar su hora se reintenta'
);
reset role;
select ok(
  (select next_attempt_at between now() + interval '110 seconds'
      and now() + interval '130 seconds' from public.charge_notifications),
  'el segundo reintento va en dos minutos'
);
update public.charge_notifications
  set attempts = 20, next_attempt_at = now() - interval '1 second';
set local role service_role;
select is(
  (select count(*) from public.claim_charge_notifications(10)), 1::bigint,
  'se sigue reintentando hasta que llegue'
);
reset role;
select ok(
  (select next_attempt_at between now() + interval '59 minutes'
      and now() + interval '61 minutes' from public.charge_notifications),
  'los reintentos se espacian hasta una hora'
);

-- Lazefore rechaza el aviso (404 o 409): falla definitiva, no se reintenta.
set local role service_role;
select public.finish_charge_notification(
  current_setting('test.notification')::uuid, 'HTTP 404', true);
reset role;
select results_eq(
  $$ select last_error, next_attempt_at, failed_at is not null,
       delivered_at from public.charge_notifications $$,
  $$ values ('HTTP 404', null::timestamptz, true, null::timestamptz) $$,
  'un rechazo de Lazefore queda como falla, sin siguiente intento'
);
set local role service_role;
select is(
  (select count(*) from public.claim_charge_notifications(10)), 0::bigint,
  'un aviso fallido no se reclama'
);
reset role;
do $$
begin
  perform vault.create_secret('http://kong:8000/functions/v1/', 'functions_url');
  perform vault.create_secret('secreto-de-prueba', 'charge_notifications_secret');
end $$;
select is(public.request_charge_notifications_dispatch(), null,
  'un aviso fallido no despierta al despachador');
select throws_ok(
  $$ update public.charge_notifications set next_attempt_at = now(),
       failed_at = now() $$,
  '23514', null, 'un aviso fallido no tiene siguiente intento'
);
update public.charge_notifications
  set failed_at = null, last_error = null, next_attempt_at = now();

-- Entregado: no se vuelve a enviar.
update public.charge_notifications set next_attempt_at = now() - interval '1 second';
set local role service_role;
select public.finish_charge_notification(
  current_setting('test.notification')::uuid, null, false);
select is(
  (select count(*) from public.claim_charge_notifications(10)), 0::bigint,
  'un aviso entregado no se reclama'
);
reset role;
select isnt(
  (select delivered_at from public.charge_notifications), null,
  'queda la hora de entrega'
);

-- Nadie de la API cambia ni reclama avisos con su sesión.
set local role authenticated;
set local request.jwt.claims = '{"sub": "33333333-3333-3333-3333-333333333333", "role": "authenticated"}';
select throws_ok(
  $$ select public.claim_charge_notifications(10) $$,
  '42501', null, 'un Manager no reclama avisos'
);
select is_empty($$ select 1 from public.charge_notifications $$,
  'un Manager no ve los avisos');
set local request.jwt.claims = '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}';
select is(
  (select count(*) from public.charge_notifications), 1::bigint,
  'el admin ve los avisos'
);
reset role;

-- La tarea de cada minuto llama al despachador por pg_net con Vault.
select is((select count(*)::int from cron.job
  where jobname = 'dispatch-charge-notifications' and schedule = '* * * * *'),
  1, 'existe el job de los avisos');
select is(public.request_charge_notifications_dispatch(), null,
  'sin avisos pendientes no llama a nada');
update public.charge_notifications
  set delivered_at = null, next_attempt_at = now() - interval '1 second';
create temp table request as
  select public.request_charge_notifications_dispatch() as id;
select results_eq(
  $$ select q.url, q.headers ->> 'x-dispatch-secret'
     from net.http_request_queue q join request r on q.id = r.id $$,
  $$ values ('http://kong:8000/functions/v1/api/charge-notifications/dispatch',
     'secreto-de-prueba') $$,
  'con avisos pendientes encola la llamada al despachador'
);

select * from finish();
rollback;
