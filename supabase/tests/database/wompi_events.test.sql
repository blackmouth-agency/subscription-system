begin;
create extension if not exists pgtap with schema extensions;
select plan(33);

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

-- Cuatro cobros pending de $1.500, cada uno con su enlace vigente.
insert into public.charges (id, source, external_order_id, concept, amount) values
  ('cccccccc-0000-0000-0000-000000000001', 'lazefore', 'w-1', 'Sello', 1500),
  ('cccccccc-0000-0000-0000-000000000002', 'lazefore', 'w-2', 'Sello', 1500),
  ('cccccccc-0000-0000-0000-000000000003', 'lazefore', 'w-3', 'Sello', 1500),
  ('cccccccc-0000-0000-0000-000000000004', 'lazefore', 'w-4', 'Sello', 1500);
insert into public.charge_links (charge_id, wompi_link_id, url, amount,
  currency, expires_at, status)
select id, 'link_' || external_order_id, 'https://checkout.wompi.co/l/x',
  1500, 'COP', now() + interval '2 hours', 'active'
from public.charges;

-- Un evento como los de Wompi (la firma ya la verificó la API).
create function pg_temp.event(p_link text, p_id text, p_status text,
  p_cents bigint default 150000, p_currency text default 'COP')
returns jsonb language sql as $$
  select jsonb_build_object('event', 'transaction.updated', 'data',
    jsonb_build_object('transaction', jsonb_build_object('id', p_id,
      'status', p_status, 'amount_in_cents', p_cents, 'currency', p_currency,
      'payment_link_id', p_link, 'reference', p_id || '_ref',
      'payment_method_type', 'CARD')))
$$;

create function pg_temp.charge_status(p_order text)
returns text language sql as $$
  select status || coalesce(':' || review_reason, '')
  from public.charges where external_order_id = p_order
$$;

-- Solo la función con la llave secreta recibe eventos.
set local role authenticated;
set local request.jwt.claims = '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}';
select throws_ok(
  $$ select public.receive_wompi_event(pg_temp.event('link_w-1', 't-0', 'APPROVED')) $$,
  '42501', null, 'un admin no recibe eventos de Wompi'
);
select throws_ok(
  $$ select public.apply_wompi_transaction(
     pg_temp.event('link_w-1', 't-0', 'APPROVED') -> 'data' -> 'transaction') $$,
  '42501', null, 'nadie aplica transacciones sin guardar el evento'
);
select throws_ok(
  $$ insert into public.wompi_events (event, transaction_id, status, payload)
     values ('transaction.updated', 't-0', 'APPROVED', '{}') $$,
  '42501', null, 'nadie inserta eventos directo'
);
reset role;

-- Rechazo sobre un cobro pending: registra el intento y sigue pending.
set local role service_role;
select is(
  public.receive_wompi_event(pg_temp.event('link_w-1', 't-1', 'DECLINED')),
  jsonb_build_object('duplicate', false,
    'charge_id', 'cccccccc-0000-0000-0000-000000000001'),
  'service_role guarda el evento y devuelve el cobro de su enlace'
);
select throws_ok(
  $$ select * from public.wompi_events $$,
  '42501', null, 'service_role no lee los eventos: solo los recibe por la RPC'
);
reset role;
select is(
  (select charge_id from public.wompi_events where transaction_id = 't-1'),
  'cccccccc-0000-0000-0000-000000000001'::uuid, 'el evento guarda su destino'
);
select is(pg_temp.charge_status('w-1'), 'pending', 'un rechazo deja el cobro pending');

-- Aprobación con importe y moneda: paid una sola vez.
select lives_ok(
  $$ select public.receive_wompi_event(pg_temp.event('link_w-1', 't-2', 'APPROVED')) $$,
  'recibe una aprobación'
);
select is(pg_temp.charge_status('w-1'), 'paid', 'la aprobación paga el cobro');
select is(
  public.receive_wompi_event(pg_temp.event('link_w-1', 't-2', 'APPROVED')),
  '{"duplicate": true}'::jsonb, 'el mismo evento repetido no hace nada'
);
select is(
  (select count(*)::int from public.wompi_events where transaction_id = 't-2'),
  1, 'un evento repetido se guarda una vez'
);
select is(
  (select count(*)::int from public.charge_attempts
   where charge_id = 'cccccccc-0000-0000-0000-000000000001'),
  2, 'un intento por transacción'
);
select is(
  (select paid_attempt_id from public.charges where external_order_id = 'w-1'),
  (select id from public.charge_attempts where wompi_transaction_id = 't-2'),
  'el cobro guarda el intento que lo pagó'
);
select is_empty(
  $$ select 1 from public.charge_attempts where gateway_fee is not null $$,
  'el costo de pasarela queda nulo'
);
select is(
  (select status from public.charge_links where wompi_link_id = 'link_w-1'),
  'inactive', 'el enlace pagado deja de estar vigente'
);

-- Otra transacción aprobada sobre el cobro pagado: doble pago.
select lives_ok(
  $$ select public.receive_wompi_event(pg_temp.event('link_w-1', 't-3', 'APPROVED')) $$,
  'recibe una segunda aprobación'
);
select is(pg_temp.charge_status('w-1'), 'review:double_payment',
  'dos aprobaciones dejan el cobro en review por doble pago');
select is(
  (select count(*)::int from public.charge_attempts
   where charge_id = 'cccccccc-0000-0000-0000-000000000001'
     and status = 'APPROVED'),
  2, 'se conservan los dos intentos aprobados'
);

-- Importe o moneda distintos: review con el motivo.
select lives_ok(
  $$ select public.receive_wompi_event(
     pg_temp.event('link_w-2', 'u-1', 'APPROVED', 100000)) $$,
  'recibe una aprobación con otro importe'
);
select is(pg_temp.charge_status('w-2'), 'review:amount_mismatch',
  'otro importe deja el cobro en review');
select lives_ok(
  $$ select public.receive_wompi_event(
     pg_temp.event('link_w-3', 'v-1', 'APPROVED', 150000, 'USD')) $$,
  'recibe una aprobación en otra moneda'
);
select is(pg_temp.charge_status('w-3'), 'review:currency_mismatch',
  'otra moneda deja el cobro en review');

-- Estados de una misma transacción: un intento que avanza y no retrocede.
select lives_ok(
  $$ select public.receive_wompi_event(pg_temp.event('link_w-4', 'x-1', 'PENDING'));
     select public.receive_wompi_event(pg_temp.event('link_w-4', 'x-1', 'APPROVED')) $$,
  'recibe PENDING y luego APPROVED'
);
select results_eq(
  $$ select status from public.charge_attempts where wompi_transaction_id = 'x-1' $$,
  $$ values ('APPROVED') $$, 'un estado posterior no crea otro intento'
);
select is(pg_temp.charge_status('w-4'), 'paid', 'la aprobación paga el cobro');

-- VOIDED de la transacción que pagó: vuelve a pending.
select lives_ok(
  $$ select public.receive_wompi_event(pg_temp.event('link_w-4', 'x-1', 'VOIDED')) $$,
  'recibe la anulación'
);
select is(pg_temp.charge_status('w-4'), 'pending', 'VOIDED devuelve el cobro a pending');
select is(
  (select paid_attempt_id from public.charges where external_order_id = 'w-4'),
  null, 'el cobro anulado ya no tiene intento pagador'
);

-- Destino desconocido: se guarda el evento y no se toca ningún cobro.
select is(
  public.receive_wompi_event(pg_temp.event('link_otro', 'y-1', 'APPROVED')),
  '{"duplicate": false, "charge_id": null}'::jsonb,
  'un enlace desconocido guarda el evento sin destino'
);
select is_empty(
  $$ select 1 from public.charge_attempts where wompi_transaction_id = 'y-1' $$,
  'un enlace desconocido no registra intentos'
);
select throws_ok(
  $$ select public.receive_wompi_event('{"data": {"transaction": {"id": "z"}}}') $$,
  '22023', 'Evento de Wompi inválido', 'un evento sin estado no se guarda'
);

-- El admin ve los eventos; el Manager no.
set local role authenticated;
set local request.jwt.claims = '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}';
select is((select count(*)::int from public.wompi_events), 9,
  'un admin ve los eventos de Wompi');
set local request.jwt.claims = '{"sub": "33333333-3333-3333-3333-333333333333", "role": "authenticated"}';
select is_empty($$ select 1 from public.wompi_events $$,
  'un manager no ve los eventos de Wompi');

select * from finish();
rollback;
