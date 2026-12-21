begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

-- Sin los cobros que dejan otras pruebas (se restauran con el rollback).
delete from public.wompi_events;
update public.charges set paid_attempt_id = null;
delete from public.charge_attempts;
delete from public.charge_links;
delete from public.charge_requests;
delete from public.charges;

-- Mara es Manager (como Lazefore-Manager), Ana es admin y Beto no tiene rol.
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@test.local'),
  ('22222222-2222-2222-2222-222222222222', 'beto@test.local'),
  ('33333333-3333-3333-3333-333333333333', 'mara@test.local');
insert into public.admins (user_id) values ('11111111-1111-1111-1111-111111111111');
insert into public.managers (user_id) values ('33333333-3333-3333-3333-333333333333');

-- Datos del negocio que Mara no debe ver ni tocar.
insert into public.clients (id, name) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Acme SAS');
insert into public.products (id, name, price) values
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Hosting', 10000);
insert into public.partners (id, name) values
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'Socio');
insert into public.subscriptions (id, client_id, product_id, price) values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
   'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 10000);
insert into public.installments (subscription_id, due_date, amount, status) values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', '2026-01-10', 10000, 'to_activate');

-- Mara crea y consulta un cobro único, y no es admin.
set local role authenticated;
set local request.jwt.claims = '{"sub": "33333333-3333-3333-3333-333333333333", "role": "authenticated"}';

select is(public.is_manager(), true, 'un manager pasa is_manager()');
select is(public.is_admin(), false, 'un manager no pasa is_admin()');

select lives_ok(
  $$ select public.create_charge('lazefore', 'pedido-1', 'Sello personalizado',
     85000, 'COP', gen_random_uuid(), 'Ana', 'ana@test.local', 'natural') $$,
  'un manager crea un cobro único'
);
select results_eq(
  $$ select source, external_order_id, concept, amount, currency, status, created_by
     from public.charges $$,
  $$ values ('lazefore', 'pedido-1', 'Sello personalizado', 85000, 'COP', 'pending',
     '33333333-3333-3333-3333-333333333333'::uuid) $$,
  'un manager consulta el cobro: nace pending, en COP y con su autor'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'pedido-1', 'Otro', 85000, 'COP',
     gen_random_uuid(), 'Ana', 'ana@test.local', 'natural') $$,
  'P0001', 'El pedido ya tiene un cobro con otros datos',
  'un pedido tiene como máximo un cobro'
);
select throws_ok(
  $$ insert into public.charges (source, external_order_id, concept, amount)
     values ('lazefore', 'pedido-2', 'Sello', 85000) $$,
  '42501', null, 'un manager no inserta cobros sin pasar por create_charge()'
);
select throws_ok(
  $$ update public.charges set status = 'paid' $$,
  '42501', null, 'un manager no cambia el estado de un cobro'
);
select throws_ok(
  $$ delete from public.charges $$,
  '42501', null, 'un manager no borra cobros'
);

-- Mara no puede darse ni dar roles.
select throws_ok(
  $$ insert into public.admins (user_id) values ('33333333-3333-3333-3333-333333333333') $$,
  '42501', null, 'un manager no se da el rol admin'
);
select throws_ok(
  $$ insert into public.managers (user_id) values ('22222222-2222-2222-2222-222222222222') $$,
  '42501', null, 'un manager no da el rol manager por la API'
);
select throws_ok(
  $$ delete from public.managers $$,
  '42501', null, 'un manager no quita el rol por la API'
);

-- Mara no ve ni toca clientes, suscripciones, mensualidades, socios ni pagos.
select is_empty('select * from public.clients', 'un manager no ve clientes');
select is_empty('select * from public.subscriptions', 'un manager no ve suscripciones');
select is_empty('select * from public.installments', 'un manager no ve mensualidades');
select is_empty('select * from public.partners', 'un manager no ve socios');
select is_empty('select * from public.payments', 'un manager no ve pagos');
select is_empty('select * from public.collections', 'un manager no ve cobros de mensualidades');
select throws_ok(
  $$ insert into public.clients (name) values ('Intruso') $$,
  '42501', null, 'un manager no crea clientes'
);
select throws_ok(
  $$ insert into public.partners (name) values ('Intruso') $$,
  '42501', null, 'un manager no crea socios'
);
select throws_ok(
  $$ insert into public.subscriptions (client_id, product_id, price)
     values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
       'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 10000) $$,
  '42501', null, 'un manager no crea suscripciones'
);
select is_empty(
  $$ update public.clients set name = 'Cambiado' returning id $$,
  'un manager no edita clientes'
);
select is_empty(
  $$ update public.subscriptions set price = 1 returning id $$,
  'un manager no edita suscripciones'
);

-- Ni ejecuta operaciones de administración.
select throws_ok(
  $$ select public.register_payment('dddddddd-dddd-dddd-dddd-dddddddddddd',
     10000, '2026-01-10', 'cash', '', gen_random_uuid()) $$,
  '42501', null, 'un manager no registra pagos'
);

-- Beto, sin el rol, no adquiere los permisos de Manager.
set local request.jwt.claims = '{"sub": "22222222-2222-2222-2222-222222222222", "role": "authenticated"}';

select is(public.is_manager(), false, 'una cuenta sin el rol no pasa is_manager()');
select is_empty('select * from public.managers', 'una cuenta sin el rol no ve a los managers');
select is_empty('select * from public.charges', 'una cuenta sin el rol no ve cobros únicos');
select throws_ok(
  $$ select public.create_charge('lazefore', 'pedido-3', 'Sello', 85000, 'COP',
     gen_random_uuid(), 'Ana', 'ana@test.local', 'natural') $$,
  '42501', null, 'una cuenta sin el rol no crea cobros únicos'
);
select throws_ok(
  $$ insert into public.managers (user_id) values ('22222222-2222-2222-2222-222222222222') $$,
  '42501', null, 'una cuenta sin el rol no se da el rol manager'
);

-- Ana, admin, ve los cobros únicos pero no los crea.
set local request.jwt.claims = '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}';

select is((select count(*)::int from public.charges), 1, 'un admin ve los cobros únicos');
select throws_ok(
  $$ select public.create_charge('lazefore', 'pedido-4', 'Sello', 85000, 'COP',
     gen_random_uuid(), 'Ana', 'ana@test.local', 'natural') $$,
  '42501', null, 'un admin no crea cobros únicos'
);

-- Quitar el rol aplica al instante.
reset role;
delete from public.managers;
set local role authenticated;
set local request.jwt.claims = '{"sub": "33333333-3333-3333-3333-333333333333", "role": "authenticated"}';

select is_empty('select * from public.charges', 'al quitar el rol, deja de ver los cobros únicos');

select * from finish();
rollback;
