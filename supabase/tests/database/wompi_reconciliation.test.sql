begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

-- Sin los cobros y eventos que dejan otras pruebas (se restauran con el rollback).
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

-- Dos cobros pending de $1.500, cada uno con su enlace vigente.
insert into public.charges (id, source, external_order_id, concept, amount) values
  ('cccccccc-0000-0000-0000-000000000001', 'lazefore', 'r-1', 'Sello', 1500),
  ('cccccccc-0000-0000-0000-000000000002', 'lazefore', 'r-2', 'Sello', 1500);
insert into public.charge_links (charge_id, wompi_link_id, url, amount,
  currency, expires_at, status)
select id, 'link_' || external_order_id, 'https://checkout.wompi.co/l/x',
  1500, 'COP', now() + interval '2 hours', 'active'
from public.charges;

-- Una transacción como las de GET /transactions.
create function pg_temp.tx(p_link text, p_id text, p_status text)
returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'status', p_status,
    'amount_in_cents', 150000, 'currency', 'COP', 'payment_link_id', p_link,
    'reference', p_id || '_ref', 'payment_method_type', 'CARD')
$$;

create function pg_temp.charge_status(p_order text)
returns text language sql as $$
  select status || coalesce(':' || review_reason, '')
  from public.charges where external_order_id = p_order
$$;

-- Un usuario que no es admin no concilia.
set local role authenticated;
set local request.jwt.claims = '{"sub": "33333333-3333-3333-3333-333333333333", "role": "authenticated"}';
select throws_ok(
  $$ select public.reconcile_wompi_transaction(pg_temp.tx('link_r-1', 't-1', 'APPROVED')) $$,
  '42501', 'Sin acceso', 'un manager no concilia'
);
set local role anon;
set local request.jwt.claims = '{"role": "anon"}';
select throws_ok(
  $$ select public.reconcile_wompi_transaction(pg_temp.tx('link_r-1', 't-1', 'APPROVED')) $$,
  '42501', null, 'anon no concilia'
);
reset role;

-- El admin recupera una transacción final cuyo webhook no llegó.
set local role authenticated;
set local request.jwt.claims = '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}';
select is(
  public.reconcile_wompi_transaction(pg_temp.tx('link_r-1', 't-1', 'DECLINED')),
  '{"result": "recovered", "charge_id": "cccccccc-0000-0000-0000-000000000001"}'::jsonb,
  'un rechazo perdido se recupera'
);
select is(pg_temp.charge_status('r-1'), 'pending', 'un rechazo deja el cobro pending');
select is(
  public.reconcile_wompi_transaction(pg_temp.tx('link_r-1', 't-2', 'APPROVED')),
  '{"result": "recovered", "charge_id": "cccccccc-0000-0000-0000-000000000001"}'::jsonb,
  'una aprobación perdida se recupera'
);
select is(pg_temp.charge_status('r-1'), 'paid',
  'la aprobación recuperada paga el cobro, como el webhook');

-- Repetir no duplica eventos, intentos ni pagos.
select is(
  public.reconcile_wompi_transaction(pg_temp.tx('link_r-1', 't-2', 'APPROVED')),
  '{"result": "duplicate"}'::jsonb, 'repetir la conciliación no hace nada'
);
select is(pg_temp.charge_status('r-1'), 'paid', 'repetir no deja review por doble pago');

-- Una transacción aún no final no se aplica ni se guarda.
select is(
  public.reconcile_wompi_transaction(pg_temp.tx('link_r-2', 'u-1', 'PENDING')),
  '{"result": "not_final"}'::jsonb, 'una transacción PENDING no se aplica'
);
-- Sin destino conocido no se guarda: una historia posterior puede conciliarla.
select is(
  public.reconcile_wompi_transaction(pg_temp.tx('link_otro', 'y-1', 'APPROVED')),
  '{"result": "ignored"}'::jsonb, 'un enlace desconocido se ignora'
);
select is(
  public.reconcile_wompi_transaction(pg_temp.tx(null, 'y-2', 'APPROVED')),
  '{"result": "ignored"}'::jsonb, 'una transacción sin enlace se ignora'
);
select throws_ok(
  $$ select public.reconcile_wompi_transaction('{"status": "APPROVED"}') $$,
  '22023', 'Transacción de Wompi inválida', 'una transacción sin id no se concilia'
);
reset role;

select is(pg_temp.charge_status('r-2'), 'pending', 'PENDING deja el cobro pending');
select results_eq(
  $$ select transaction_id, status, origin, charge_id from public.wompi_events
     order by transaction_id $$,
  $$ values
     ('t-1', 'DECLINED', 'reconciliation', 'cccccccc-0000-0000-0000-000000000001'::uuid),
     ('t-2', 'APPROVED', 'reconciliation', 'cccccccc-0000-0000-0000-000000000001'::uuid) $$,
  'solo se guardan las transacciones finales con destino, una vez'
);
select is(
  (select count(*)::int from public.charge_attempts),
  2, 'un intento por transacción conciliada'
);

-- La tarea diaria concilia con la llave secreta.
set local role service_role;
set local request.jwt.claims = '{"role": "service_role"}';
select is(
  public.reconcile_wompi_transaction(pg_temp.tx('link_r-2', 'u-1', 'APPROVED')),
  '{"result": "recovered", "charge_id": "cccccccc-0000-0000-0000-000000000002"}'::jsonb,
  'service_role concilia'
);
-- El webhook que llega después de la conciliación no hace nada.
select is(
  public.receive_wompi_event(jsonb_build_object('event', 'transaction.updated',
    'data', jsonb_build_object('transaction', pg_temp.tx('link_r-2', 'u-1', 'APPROVED')))),
  '{"duplicate": true}'::jsonb, 'el webhook tardío de una transacción conciliada es duplicado'
);
-- Y la conciliación de una transacción que ya trajo el webhook tampoco.
select is(
  public.receive_wompi_event(jsonb_build_object('event', 'transaction.updated',
    'data', jsonb_build_object('transaction', pg_temp.tx('link_r-2', 'u-2', 'DECLINED')))),
  '{"duplicate": false, "charge_id": "cccccccc-0000-0000-0000-000000000002"}'::jsonb,
  'el webhook guarda un rechazo'
);
select is(
  public.reconcile_wompi_transaction(pg_temp.tx('link_r-2', 'u-2', 'DECLINED')),
  '{"result": "duplicate"}'::jsonb, 'lo que trajo el webhook no se concilia dos veces'
);
reset role;
select is(pg_temp.charge_status('r-2'), 'paid', 'el cobro conciliado queda pagado una vez');
select is(
  (select origin from public.wompi_events where transaction_id = 'u-2'),
  'webhook', 'el evento conserva su origen'
);

-- Tarea diaria: pg_cron llama a la API por pg_net con los secretos de Vault.
select is((select count(*)::int from cron.job
  where jobname = 'reconcile-wompi' and schedule = '0 6 * * *'), 1,
  'existe el job diario de conciliación');
select is(public.request_wompi_reconciliation(), null,
  'sin los secretos en Vault no llama a nada');
do $$
begin
  perform vault.create_secret('http://kong:8000/functions/v1/', 'functions_url');
  perform vault.create_secret('secreto-de-prueba', 'wompi_reconcile_secret');
end $$;
create temp table request as select public.request_wompi_reconciliation() as id;
select results_eq(
  $$ select q.url, q.headers ->> 'x-reconcile-secret'
     from net.http_request_queue q join request r on q.id = r.id $$,
  $$ values ('http://kong:8000/functions/v1/api/wompi/reconcile/scheduled',
     'secreto-de-prueba') $$,
  'con los secretos encola la llamada a la conciliación programada'
);

select * from finish();
rollback;
