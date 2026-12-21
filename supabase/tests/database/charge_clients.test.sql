begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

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
  $$ select created from public.create_charge('lazefore', 'cc-1', 'Sello', 1500,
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
  $$ select public.create_charge('lazefore', 'cc-2', 'Sello', 1500, 'COP',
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

-- Los cobros y las claves anteriores a LACRE-11 no tienen Cliente: se
-- siembran como quedaron.
reset role;
insert into public.charges (id, source, external_order_id, concept, amount,
  currency, created_by)
values
  ('cccccccc-1111-0000-0000-000000000003', 'lazefore', 'cc-3', 'Sello', 1500,
   'COP', '33333333-3333-3333-3333-333333333333'),
  ('cccccccc-1111-0000-0000-000000000004', 'lazefore', 'cc-4', 'Sello', 1500,
   'COP', '33333333-3333-3333-3333-333333333333');
insert into public.charge_requests (idempotency_key, charge_id, source,
  external_order_id, concept, amount, currency, created_by)
values ('cccccccc-0000-0000-0000-000000000004',
  'cccccccc-1111-0000-0000-000000000004', 'lazefore', 'cc-4', 'Sello', 1500,
  'COP', '33333333-3333-3333-3333-333333333333');
set local role authenticated;

-- El Cliente es obligatorio y la create_charge sin Cliente ya no existe.
select throws_ok(
  $$ select public.create_charge('lazefore', 'cc-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), null, null, null) $$,
  '23514', null, 'rechaza un cobro sin Cliente'
);
select hasnt_function('public', 'create_charge',
  array['text', 'text', 'text', 'integer', 'text', 'uuid'],
  'la create_charge sin Cliente ya no existe');

-- Un Cliente incompleto o inválido se rechaza sin crear nada.
select throws_ok(
  $$ select public.create_charge('lazefore', 'cc-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), ' ', 'nuevo@cc.test', 'natural') $$,
  '23514', null, 'rechaza un nombre vacío'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'cc-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@', 'natural') $$,
  '23514', null, 'rechaza un correo inválido'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'cc-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'nuevo@cc.test', 'otro') $$,
  '23514', null, 'rechaza un tipo desconocido'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'cc-5', 'Sello', 1500, 'COP',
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
  $$ select public.create_charge('lazefore', 'cc-1', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000001', 'Panadería La Espiga',
     'otra@cc.test', 'commercial') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave con otro correo es conflicto'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'cc-1', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000001', 'Otra', 'espiga@cc.test',
     'commercial') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave con otro nombre es conflicto'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'cc-1', 'Sello', 1500, 'COP',
     'cccccccc-0000-0000-0000-000000000001', 'Panadería La Espiga',
     'espiga@cc.test', 'natural') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave con otro tipo es conflicto'
);
select results_eq(
  $$ select charge_id, created from public.create_charge('lazefore', 'cc-1',
     'Sello', 1500, 'COP', 'cccccccc-0000-0000-0000-000000000001',
     'Panadería La Espiga', 'Espiga@CC.test', 'commercial') $$,
  $$ select id, false from public.charges where external_order_id = 'cc-1' $$,
  'la misma clave y Cliente, con otras mayúsculas, devuelve el original'
);

-- Una clave guardada sin Cliente (anterior a LACRE-11) no se compara por
-- Cliente.
select results_eq(
  $$ select charge_id, created from public.create_charge('lazefore', 'cc-4',
     'Sello', 1500, 'COP', 'cccccccc-0000-0000-0000-000000000004', 'Ana',
     'ana@cc.test', 'natural') $$,
  $$ select id, false from public.charges where external_order_id = 'cc-4' $$,
  'una clave sin Cliente con un Cliente devuelve el original'
);

-- Otra clave para un pedido con cobro: el mismo cobro, con su Cliente.
select results_eq(
  $$ select charge_id, created from public.create_charge('lazefore', 'cc-1',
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

-- El detalle del cobro trae el Cliente, aunque el Manager no vea clients.
set local role authenticated;
select is(
  (select public.get_charge(id) -> 'client' from public.charges
     where external_order_id = 'cc-1'),
  '{"name": "Panadería La Espiga", "email": "espiga@cc.test",
    "type": "commercial"}'::jsonb,
  'el Manager ve el Cliente en el detalle del cobro'
);
select is_empty(
  $$ select 1 from public.clients $$,
  'el Manager sigue sin ver la tabla de Clientes'
);
select is(
  (select public.get_charge(id) -> 'client' from public.charges
     where external_order_id = 'cc-3'),
  'null'::jsonb,
  'un cobro sin Cliente trae client nulo'
);

-- Sin rol de Manager ni de admin no se lee el Cliente de ningún cobro.
reset role;
insert into auth.users (id, email) values
  ('44444444-4444-4444-4444-444444444444', 'nadie@test.local');
create temp table cc1 as
  select id from public.charges where external_order_id = 'cc-1';
grant select on cc1 to authenticated;
set local role authenticated;
set local request.jwt.claims = '{"sub": "44444444-4444-4444-4444-444444444444", "role": "authenticated"}';
select is(
  public.charge_client((select id from cc1)), null,
  'sin rol no se lee el Cliente de un cobro'
);

select * from finish();
rollback;
