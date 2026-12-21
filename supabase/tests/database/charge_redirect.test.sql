begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

-- #57: la URL de retorno de cada cobro único. Pedidos propios para no chocar
-- con los datos de otras pruebas.
insert into auth.users (id, email) values
  ('44444444-4444-4444-4444-444444444444', 'rita@test.local');
insert into public.managers (user_id)
  values ('44444444-4444-4444-4444-444444444444');
-- Orígenes permitidos para Lazefore: solo se asignan por SQL.
insert into public.charge_redirect_origins (source, origin) values
  ('lazefore', 'https://panel.lazefore.test'),
  ('lazefore', 'http://127.0.0.1:5173')
on conflict do nothing;

set local role authenticated;
set local request.jwt.claims = '{"sub": "44444444-4444-4444-4444-444444444444", "role": "authenticated"}';

-- El cobro guarda la URL y cada enlace que se reserva la lleva.
select results_eq(
  $$ select created from public.create_charge('lazefore', 'rd-1', 'Sello', 1500,
     'COP', 'dddddddd-0000-0000-0000-000000000001', 'Ana', 'ana@rd.test',
     'natural', 'https://panel.lazefore.test/reserva/rd-1') $$,
  $$ values (true) $$,
  'crea un cobro con URL de retorno'
);
create temp table plan_1 as
  select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'rd-1')) as p;
select is(
  (select p -> 'create' ->> 'redirect_url' from plan_1),
  'https://panel.lazefore.test/reserva/rd-1',
  'el enlace reservado lleva la URL de retorno del cobro'
);
select lives_ok(
  $$ select public.finish_charge_link((select (p -> 'create' ->> 'id')::uuid
     from plan_1), 'rd_1', 'https://checkout.wompi.co/l/rd_1') $$,
  'registra el enlace'
);

-- Vence: el enlace renovado conserva la misma URL.
reset role;
update public.charge_links set expires_at = now() - interval '1 minute'
  where wompi_link_id = 'rd_1';
set local role authenticated;
select is(
  (select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'rd-1'))
    -> 'create' ->> 'redirect_url'),
  'https://panel.lazefore.test/reserva/rd-1',
  'el enlace renovado conserva la URL de retorno'
);

-- Sin URL: el enlace no lleva ninguna.
select lives_ok(
  $$ select public.create_charge('lazefore', 'rd-2', 'Sello', 1500, 'COP',
     'dddddddd-0000-0000-0000-000000000002', 'Ana', 'ana@rd.test',
     'natural') $$,
  'crea un cobro sin URL de retorno'
);
select is(
  (select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'rd-2'))
    -> 'create' -> 'redirect_url'),
  'null'::jsonb,
  'sin URL de retorno el enlace no lleva ninguna'
);

-- Idempotencia: la URL es un dato más.
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-1', 'Sello', 1500, 'COP',
     'dddddddd-0000-0000-0000-000000000001', 'Ana', 'ana@rd.test', 'natural',
     'https://panel.lazefore.test/reserva/otro') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave con otra URL es conflicto'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-1', 'Sello', 1500, 'COP',
     'dddddddd-0000-0000-0000-000000000001', 'Ana', 'ana@rd.test',
     'natural') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave sin la URL es conflicto'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-2', 'Sello', 1500, 'COP',
     'dddddddd-0000-0000-0000-000000000002', 'Ana', 'ana@rd.test', 'natural',
     'https://panel.lazefore.test/reserva/rd-2') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave, guardada sin URL, con una URL es conflicto'
);

-- Otra clave para el mismo pedido: el mismo cobro, con su URL original.
select results_eq(
  $$ select charge_id, created from public.create_charge('lazefore', 'rd-1',
     'Sello', 1500, 'COP', 'dddddddd-0000-0000-0000-000000000003', 'Ana',
     'ana@rd.test', 'natural', 'https://panel.lazefore.test/reserva/otro') $$,
  $$ select id, false from public.charges where external_order_id = 'rd-1' $$,
  'otra clave con otra URL devuelve el mismo cobro'
);
reset role;
select is(
  (select redirect_url from public.charges where external_order_id = 'rd-1'),
  'https://panel.lazefore.test/reserva/rd-1',
  'el cobro conserva su URL de retorno'
);

-- Una clave guardada antes de #57 no se compara por URL.
insert into public.charges (id, source, external_order_id, concept, amount,
  currency, created_by)
values ('dddddddd-1111-0000-0000-000000000004', 'lazefore', 'rd-4', 'Sello',
  1500, 'COP', '44444444-4444-4444-4444-444444444444');
insert into public.charge_requests (idempotency_key, charge_id, source,
  external_order_id, concept, amount, currency, created_by, client_name,
  client_email, client_type, compares_redirect_url)
values ('dddddddd-0000-0000-0000-000000000004',
  'dddddddd-1111-0000-0000-000000000004', 'lazefore', 'rd-4', 'Sello', 1500,
  'COP', '44444444-4444-4444-4444-444444444444', 'Ana', 'ana@rd.test',
  'natural', false);
set local role authenticated;
select results_eq(
  $$ select charge_id, created from public.create_charge('lazefore', 'rd-4',
     'Sello', 1500, 'COP', 'dddddddd-0000-0000-0000-000000000004', 'Ana',
     'ana@rd.test', 'natural', 'https://panel.lazefore.test/reserva/rd-4') $$,
  $$ values ('dddddddd-1111-0000-0000-000000000004'::uuid, false) $$,
  'una clave anterior a la URL de retorno, con una URL, devuelve el original'
);

-- Solo https (o http en 127.0.0.1/localhost) y de un origen permitido para
-- el `source`, aunque se llame por PostgREST: evita redirecciones abiertas.
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@rd.test', 'natural',
     'https://evil.test/reserva/rd-5') $$,
  '23514', null, 'rechaza un origen no permitido'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@rd.test', 'natural',
     'https://panel.lazefore.test.evil.test/reserva/rd-5') $$,
  '23514', null, 'rechaza un subdominio falso del origen permitido'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@rd.test', 'natural',
     'https://panel.lazefore.test@evil.test/reserva/rd-5') $$,
  '23514', null, 'rechaza usuario en la URL'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@rd.test', 'natural',
     'https://panel.lazefore.test:8443/reserva/rd-5') $$,
  '23514', null, 'rechaza otro puerto del origen permitido'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@rd.test', 'natural',
     'http://localhost:9999/reserva/rd-5') $$,
  '23514', null, 'rechaza http local de un origen no permitido'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@rd.test', 'natural',
     'javascript:alert(1)') $$,
  '23514', null, 'rechaza una URL que no es http(s)'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'rd-5', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@rd.test', 'natural',
     'http://panel.lazefore.test/reserva/rd-5') $$,
  '23514', null, 'rechaza http fuera de local'
);
select lives_ok(
  $$ select public.create_charge('lazefore', 'rd-6', 'Sello', 1500, 'COP',
     gen_random_uuid(), 'Ana', 'ana@rd.test', 'natural',
     'http://127.0.0.1:5173/reserva/rd-6') $$,
  'acepta http en 127.0.0.1'
);
reset role;
select is_empty(
  $$ select 1 from public.charges where external_order_id = 'rd-5' $$,
  'una URL rechazada no crea el cobro'
);

select * from finish();
rollback;
