begin;
create extension if not exists pgtap with schema extensions;
select plan(22);

-- LACRE-11: el Cliente de cada cobro único. Pedidos y correos propios para
-- no chocar con los datos de otras pruebas.
insert into auth.users (id, email) values
  ('33333333-3333-3333-3333-333333333333', 'mara@test.local');
insert into public.managers (user_id)
  values ('33333333-3333-3333-3333-333333333333');

set local role authenticated;
set local request.jwt.claims = '{"sub": "33333333-3333-3333-3333-333333333333", "role": "authenticated"}';

-- Un correo nuevo crea el Cliente y el cobro queda ligado a él.
select results_eq(
  $$ select created from public.create_charge('lacre', 'cc-1', 'Sello', 1500,
     'COP', 'cccccccc-0000-0000-0000-000000000001', 'Panadería La Espiga',
     'espiga@cc.test', 'commercial') $$,
  $$ values (true) $$,
  'crea un cobro con un Cliente nuevo'
);

reset role;
select results_eq(
  $$ select name, email, type from public.clients
     where lower(email) = 'espiga@cc.test' $$,
  $$ values ('Panadería La Espiga', 'espiga@cc.test', 'commercial') $$,
  'el Cliente nuevo queda con su nombre, correo y tipo'
);
select is(
  (select c.client_id from public.charges c where external_order_id = 'cc-1'),
  (select id from public.clients where email = 'espiga@cc.test'),
  'el cobro queda ligado al Cliente'
);
set local role authenticated;

-- El mismo correo con otras mayúsculas, otro nombre y otro tipo: el mismo
-- Cliente, sin cambios.
select lives_ok(
  $$ select public.create_charge('lacre', 'cc-2', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000002', 'Juan Gómez', 'ESPIGA@cc.test',
     'natural') $$,
  'crea otro cobro con el mismo correo en mayúsculas'
);

reset role;
select results_eq(
  $$ select name, type from public.clients
     where lower(email) = 'espiga@cc.test' $$,
  $$ values ('Panadería La Espiga', 'commercial') $$,
  'el mismo correo no crea otro Cliente ni cambia el existente'
);
select is(
  (select client_id from public.charges where external_order_id = 'cc-2'),
  (select id from public.clients where email = 'espiga@cc.test'),
  'el segundo cobro queda ligado al mismo Cliente'
);
set local role authenticated;

-- El Cliente es opcional mientras la API no lo exija.
select lives_ok(
  $$ select public.create_charge('lacre', 'cc-3', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000003', null, null, null) $$,
  'crea un cobro sin Cliente'
);
select lives_ok(
  $$ select public.create_charge('lacre', 'cc-4', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000004') $$,
  'la create_charge anterior sigue creando cobros'
);

reset role;
select is(
  (select count(*)::int from public.charges
     where external_order_id in ('cc-3', 'cc-4') and client_id is null),
  2, 'los cobros sin Cliente quedan con client_id nulo'
);
set local role authenticated;

-- Un Cliente incompleto o inválido se rechaza sin crear nada.
select throws_ok(
  $$ select public.create_charge('lacre', 'cc-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), ' ', 'nuevo@cc.test', 'natural') $$,
  '23514', null, 'rechaza un nombre vacío'
);
select throws_ok(
  $$ select public.create_charge('lacre', 'cc-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@', 'natural') $$,
  '23514', null, 'rechaza un correo inválido'
);
select throws_ok(
  $$ select public.create_charge('lacre', 'cc-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'nuevo@cc.test', 'otro') $$,
  '23514', null, 'rechaza un tipo desconocido'
);
select throws_ok(
  $$ select public.create_charge('lacre', 'cc-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), null, 'nuevo@cc.test', 'natural') $$,
  '23514', null, 'rechaza un Cliente sin nombre'
);

reset role;
select is_empty(
  $$ select 1 from public.charges where external_order_id = 'cc-5'
     union all
     select 1 from public.clients where email = 'nuevo@cc.test' $$,
  'un rechazo no crea el cobro ni el Cliente'
);
set local role authenticated;

-- La misma clave con otro Cliente es conflicto; con el correo en otras
-- mayúsculas, el original.
select throws_ok(
  $$ select public.create_charge('lacre', 'cc-1', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000001', 'Panadería La Espiga',
     'otra@cc.test', 'commercial') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave con otro correo es conflicto'
);
select throws_ok(
  $$ select public.create_charge('lacre', 'cc-1', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000001', 'Otra', 'espiga@cc.test',
     'commercial') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave con otro nombre es conflicto'
);
select throws_ok(
  $$ select public.create_charge('lacre', 'cc-1', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000001', 'Panadería La Espiga',
     'espiga@cc.test', 'natural') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave con otro tipo es conflicto'
);
select results_eq(
  $$ select charge_id, created from public.create_charge('lacre', 'cc-1',
     'Sello', 1500, 'COP', 'cccccccc-0000-0000-0000-000000000001',
     'Panadería La Espiga', 'Espiga@CC.test', 'commercial') $$,
  $$ select id, false from public.charges where external_order_id = 'cc-1' $$,
  'la misma clave y Cliente, con otras mayúsculas, devuelve el original'
);

-- Una clave guardada sin Cliente no se compara por Cliente.
select results_eq(
  $$ select charge_id, created from public.create_charge('lacre', 'cc-4',
     'Sello', 1500, 'COP', 'cccccccc-0000-0000-0000-000000000004', 'Ana',
     'ana@cc.test', 'natural') $$,
  $$ select id, false from public.charges where external_order_id = 'cc-4' $$,
  'una clave sin Cliente con un Cliente devuelve el original'
);

-- Otra clave para un pedido con cobro: el mismo cobro, con su Cliente.
select results_eq(
  $$ select charge_id, created from public.create_charge('lacre', 'cc-1',
     'Sello', 1500, 'COP', 'cccccccc-0000-0000-0000-000000000005', 'Luis',
     'luis@cc.test', 'natural') $$,
  $$ select id, false from public.charges where external_order_id = 'cc-1' $$,
  'otra clave con otro Cliente devuelve el mismo cobro'
);

reset role;
select is(
  (select client_id from public.charges where external_order_id = 'cc-1'),
  (select id from public.clients where email = 'espiga@cc.test'),
  'el cobro conserva su Cliente'
);
select is_empty(
  $$ select 1 from public.clients
     where email in ('luis@cc.test', 'ana@cc.test') $$,
  'un pedido con cobro no busca ni crea el Cliente'
);

select * from finish();
rollback;
