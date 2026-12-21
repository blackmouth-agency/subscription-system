begin;
create extension if not exists pgtap with schema extensions;
select plan(33);

-- Sin los cobros que dejan otras pruebas (se restauran con el rollback).
delete from public.wompi_events;
update public.charges set paid_attempt_id = null;
delete from public.charge_attempts;
delete from public.charge_links;
delete from public.charge_requests;
delete from public.charges;

-- Mara es Manager (como Lazefore-Manager) y Ana es admin.
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@test.local'),
  ('33333333-3333-3333-3333-333333333333', 'mara@test.local');
insert into public.admins (user_id) values ('11111111-1111-1111-1111-111111111111');
insert into public.managers (user_id) values ('33333333-3333-3333-3333-333333333333');

set local role authenticated;
set local request.jwt.claims = '{"sub": "33333333-3333-3333-3333-333333333333", "role": "authenticated"}';

-- Crear: mínimo $1.500 y solo COP.
select results_eq(
  $$ select created from public.create_charge('lazefore', 'p-1', 'Sello', 1500,
     'COP', 'aaaaaaaa-0000-0000-0000-000000000001', 'Ana',
     'ana@test.local', 'natural') $$,
  $$ values (true) $$,
  'crea un cobro de $1.500'
);
select is(
  (select status from public.charges where external_order_id = 'p-1'),
  'pending', 'el cobro nace pending'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'p-2', 'Sello', 1499, 'COP',
     gen_random_uuid(), 'Ana', 'ana@test.local', 'natural') $$,
  '23514', null, 'rechaza importes menores a $1.500'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'p-2', 'Sello', 1500, 'USD',
     gen_random_uuid(), 'Ana', 'ana@test.local', 'natural') $$,
  '23514', null, 'rechaza otra moneda'
);
select is_empty(
  $$ select 1 from public.charges where external_order_id = 'p-2' $$,
  'un rechazo no crea el cobro'
);

-- Misma clave: mismos datos, el original; otros datos, conflicto.
select results_eq(
  $$ select charge_id, created from public.create_charge('lazefore', 'p-1',
     'Sello', 1500, 'COP', 'aaaaaaaa-0000-0000-0000-000000000001', 'Ana',
     'ana@test.local', 'natural') $$,
  $$ select id, false from public.charges where external_order_id = 'p-1' $$,
  'la misma clave y datos devuelven el cobro original'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'p-1', 'Sello', 2000, 'COP',
     'aaaaaaaa-0000-0000-0000-000000000001', 'Ana',
     'ana@test.local', 'natural') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave con otro importe es conflicto'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'p-9', 'Sello', 1500, 'COP',
     'aaaaaaaa-0000-0000-0000-000000000001', 'Ana',
     'ana@test.local', 'natural') $$,
  'P0001', 'La clave de idempotencia ya se usó con otros datos',
  'la misma clave para otro pedido es conflicto'
);
select is_empty(
  $$ select 1 from public.charges where external_order_id = 'p-9' $$,
  'el conflicto no crea un cobro'
);

-- Otra clave para el mismo pedido.
select results_eq(
  $$ select charge_id, created from public.create_charge('lazefore', 'p-1',
     'Sello', 1500, 'COP', 'aaaaaaaa-0000-0000-0000-000000000002', 'Ana',
     'ana@test.local', 'natural') $$,
  $$ select id, false from public.charges where external_order_id = 'p-1' $$,
  'otra clave con los mismos datos devuelve el mismo cobro'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'p-1', 'Otro', 1500, 'COP',
     'aaaaaaaa-0000-0000-0000-000000000003', 'Ana',
     'ana@test.local', 'natural') $$,
  'P0001', 'El pedido ya tiene un cobro con otros datos',
  'otra clave con otro concepto es conflicto'
);
select throws_ok(
  $$ select public.create_charge('lazefore', 'p-1', 'Sello', 1600, 'COP',
     'aaaaaaaa-0000-0000-0000-000000000003', 'Ana',
     'ana@test.local', 'natural') $$,
  'P0001', 'El pedido ya tiene un cobro con otros datos',
  'otra clave con otro importe es conflicto'
);
select results_eq(
  $$ select concept, amount, currency, status from public.charges
     where external_order_id = 'p-1' $$,
  $$ values ('Sello', 1500, 'COP', 'pending') $$,
  'los conflictos no cambian el cobro'
);

-- Enlaces: reserva uno que vence en dos horas.
create temp table plan_1 as
  select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'p-1')) as p;
select is(
  (select p -> 'create' ->> 'status' from plan_1), 'creating',
  'un cobro pending sin enlace reserva uno'
);
select is(
  (select (p -> 'create' ->> 'expires_at')::timestamptz
     - date_trunc('second', now()) from plan_1),
  interval '2 hours', 'el enlace vence dos horas después de crearse'
);
select is(
  (select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'p-1')) -> 'busy'),
  'true'::jsonb, 'mientras se crea, otra solicitud no reserva otro'
);
select is(
  (select public.get_charge(
    (select id from public.charges where external_order_id = 'p-1')) -> 'link'),
  'null'::jsonb, 'un enlace en creación no se presenta'
);

select lives_ok(
  $$ select public.finish_charge_link((select (p -> 'create' ->> 'id')::uuid
     from plan_1), 'test_1', 'https://checkout.wompi.co/l/test_1') $$,
  'registra el enlace que creó Wompi'
);
select is(
  (select public.get_charge(
    (select id from public.charges where external_order_id = 'p-1'))
    -> 'link' ->> 'url'),
  'https://checkout.wompi.co/l/test_1', 'el enlace vigente se presenta'
);
select is(
  (select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'p-1'))),
  '{"busy": false, "create": null, "deactivate": []}'::jsonb,
  'con un enlace vigente no se crea otro'
);

-- Vence: se retira, se reserva otro y el anterior queda para desactivar.
reset role;
update public.charge_links set expires_at = now() - interval '1 minute'
  where wompi_link_id = 'test_1';
set local role authenticated;

select is(
  (select public.get_charge(
    (select id from public.charges where external_order_id = 'p-1')) -> 'link'),
  'null'::jsonb, 'un enlace vencido no se presenta'
);
create temp table plan_2 as
  select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'p-1')) as p;
select is(
  (select p -> 'deactivate' -> 0 ->> 'wompi_link_id' from plan_2), 'test_1',
  'el enlace vencido queda para desactivar en Wompi'
);
select isnt(
  (select p -> 'create' from plan_2), 'null'::jsonb,
  'un cobro pending con el enlace vencido reserva uno nuevo'
);
select lives_ok(
  $$ select public.finish_charge_link((select (p -> 'create' ->> 'id')::uuid
     from plan_2), 'test_2', 'https://checkout.wompi.co/l/test_2') $$,
  'registra el enlace nuevo'
);
select lives_ok(
  $$ select public.confirm_charge_links_deactivated(array[(select
     (p -> 'deactivate' -> 0 ->> 'id')::uuid from plan_2)]) $$,
  'marca el anterior como desactivado'
);
select results_eq(
  $$ select wompi_link_id, status, wompi_deactivated_at is not null
     from public.charge_links order by wompi_link_id $$,
  $$ values ('test_1', 'inactive', true), ('test_2', 'active', false) $$,
  'los dos enlaces quedan en el historial'
);

-- Si Wompi falla, la reserva queda fallida y se puede reintentar.
create temp table created_3 as
  select * from public.create_charge('lazefore', 'p-3', 'Sello', 1500, 'COP',
    gen_random_uuid(), 'Ana', 'ana@test.local', 'natural');
create temp table plan_3 as
  select public.prepare_charge_link(charge_id) as p from created_3;
do $$ begin
  perform public.finish_charge_link(
    (select (p -> 'create' ->> 'id')::uuid from plan_3), null, null);
end $$;
select isnt(
  (select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'p-3')) -> 'create'),
  'null'::jsonb, 'tras un fallo de Wompi se reserva otro enlace'
);

-- Un cobro paid o review no renueva su enlace.
reset role;
update public.charges set status = 'paid' where external_order_id = 'p-1';
update public.charge_links set expires_at = now() - interval '1 minute'
  where wompi_link_id = 'test_2';
set local role authenticated;
select is(
  (select public.prepare_charge_link(
    (select id from public.charges where external_order_id = 'p-1')) -> 'create'),
  'null'::jsonb, 'un cobro paid no renueva su enlace'
);
select is(
  (select public.get_charge(
    (select id from public.charges where external_order_id = 'p-1')) -> 'link'),
  'null'::jsonb, 'un cobro paid no presenta enlace'
);

-- Nadie escribe enlaces ni intentos por la API.
select throws_ok(
  $$ insert into public.charge_links (charge_id, amount, currency, expires_at)
     select id, 1500, 'COP', now() from public.charges limit 1 $$,
  '42501', null, 'un manager no inserta enlaces directo'
);
select throws_ok(
  $$ select * from public.charge_requests $$,
  '42501', null, 'nadie lee las claves de idempotencia por la API'
);

-- Un admin ve los enlaces pero no los gestiona.
set local request.jwt.claims = '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}';
select is((select count(*)::int from public.charge_links), 4,
  'un admin ve los enlaces');
select throws_ok(
  $$ select public.prepare_charge_link(
     (select id from public.charges where external_order_id = 'p-3')) $$,
  '42501', null, 'un admin no gestiona enlaces'
);

select * from finish();
rollback;
