begin;
create extension if not exists pgtap with schema extensions;
select plan(80);

select is_empty(
  $$ select c.relname::text
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and not c.relrowsecurity $$,
  'todas las tablas de public tienen RLS'
);

select table_privs_are('public', 'projects', 'anon', array[]::text[],
  'anon no tiene permisos sobre projects');
select table_privs_are('public', 'entitlements', 'anon', array[]::text[],
  'anon no tiene permisos sobre entitlements');
select table_privs_are('public', 'legal_documents', 'anon', array[]::text[],
  'anon no tiene permisos sobre legal_documents');
select table_privs_are('public', 'document_acceptances', 'anon', array[]::text[],
  'anon no tiene permisos sobre document_acceptances');
select table_privs_are('public', 'profiles', 'anon', array[]::text[],
  'anon no tiene permisos sobre profiles');

select table_privs_are('public', 'admins', 'anon', array[]::text[],
  'anon no tiene permisos sobre admins');
select table_privs_are('public', 'admins', 'authenticated', array['SELECT'],
  'authenticated solo puede leer admins');
select table_privs_are('public', 'admins', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre admins');

select table_privs_are('public', 'managers', 'anon', array[]::text[],
  'anon no tiene permisos sobre managers');
select table_privs_are('public', 'managers', 'authenticated', array['SELECT'],
  'authenticated solo puede leer managers');
select table_privs_are('public', 'managers', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre managers');

select table_privs_are('public', 'charges', 'anon', array[]::text[],
  'anon no tiene permisos sobre charges');
select table_privs_are('public', 'charges', 'authenticated', array['SELECT'],
  'authenticated solo lee charges a nivel de tabla');
select table_privs_are('public', 'charges', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre charges');
select column_privs_are('public', 'charges', 'amount', 'authenticated',
  array['SELECT'], 'authenticated no inserta charges: los crea create_charge()');
select column_privs_are('public', 'charges', 'status', 'authenticated',
  array['SELECT'], 'authenticated no fija el estado de un charge');

select table_privs_are('public', 'charge_requests', 'anon', array[]::text[],
  'anon no tiene permisos sobre charge_requests');
select table_privs_are('public', 'charge_requests', 'authenticated', array[]::text[],
  'authenticated no tiene permisos sobre charge_requests');
select table_privs_are('public', 'charge_requests', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre charge_requests');
select table_privs_are('public', 'charge_links', 'anon', array[]::text[],
  'anon no tiene permisos sobre charge_links');
select table_privs_are('public', 'charge_links', 'authenticated', array['SELECT'],
  'authenticated solo lee charge_links');
select table_privs_are('public', 'charge_links', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre charge_links');
select table_privs_are('public', 'charge_attempts', 'anon', array[]::text[],
  'anon no tiene permisos sobre charge_attempts');
select table_privs_are('public', 'charge_attempts', 'authenticated', array['SELECT'],
  'authenticated solo lee charge_attempts');
select table_privs_are('public', 'charge_attempts', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre charge_attempts');

select table_privs_are('public', 'wompi_events', 'anon', array[]::text[],
  'anon no tiene permisos sobre wompi_events');
select table_privs_are('public', 'wompi_events', 'authenticated', array['SELECT'],
  'authenticated solo lee wompi_events');
select table_privs_are('public', 'wompi_events', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre wompi_events: los guarda la RPC');
-- El webhook (con la llave secreta) solo puede recibir el evento completo.
select function_privs_are('public', 'receive_wompi_event', array['jsonb'],
  'service_role', array['EXECUTE'], 'service_role recibe eventos de Wompi');
select function_privs_are('public', 'apply_wompi_transaction', array['jsonb'],
  'service_role', array[]::text[],
  'service_role no aplica transacciones sin guardar el evento');
select function_privs_are('public', 'apply_charge_transaction',
  array['uuid', 'uuid', 'jsonb'], 'service_role', array[]::text[],
  'service_role no cambia cobros directamente');
select function_privs_are('public', 'record_wompi_transaction',
  array['text', 'text', 'jsonb', 'jsonb'], 'service_role', array[]::text[],
  'service_role no guarda transacciones sin pasar por el webhook o la conciliación');
select function_privs_are('public', 'record_wompi_transaction',
  array['text', 'text', 'jsonb', 'jsonb'], 'authenticated', array[]::text[],
  'authenticated no guarda transacciones directamente');
-- La conciliación: el admin (lo exige adentro) y la tarea diaria.
select function_privs_are('public', 'reconcile_wompi_transaction', array['jsonb'],
  'authenticated', array['EXECUTE'], 'authenticated concilia si es admin');
select function_privs_are('public', 'reconcile_wompi_transaction', array['jsonb'],
  'service_role', array['EXECUTE'], 'service_role concilia');
select function_privs_are('public', 'reconcile_wompi_transaction', array['jsonb'],
  'anon', array[]::text[], 'anon no concilia');
select function_privs_are('public', 'request_wompi_reconciliation', array[]::text[],
  'service_role', array[]::text[], 'solo pg_cron inicia la conciliación programada');
-- Aviso de pago a Lazefore (lazefore#14): solo el despachador, con la llave secreta.
select table_privs_are('public', 'charge_notifications', 'anon', array[]::text[],
  'anon no tiene permisos sobre charge_notifications');
select table_privs_are('public', 'charge_notifications', 'authenticated',
  array['SELECT'], 'authenticated solo lee charge_notifications (el admin, por RLS)');
select table_privs_are('public', 'charge_notifications', 'service_role',
  array[]::text[], 'service_role no escribe avisos directamente');
select function_privs_are('public', 'claim_charge_notifications', array['integer'],
  'service_role', array['EXECUTE'], 'service_role reclama avisos');
select function_privs_are('public', 'claim_charge_notifications', array['integer'],
  'authenticated', array[]::text[], 'authenticated no reclama avisos');
select function_privs_are('public', 'finish_charge_notification',
  array['uuid', 'text', 'boolean'], 'authenticated', array[]::text[],
  'authenticated no marca avisos');
select function_privs_are('public', 'request_charge_notifications_dispatch',
  array[]::text[], 'service_role', array[]::text[],
  'solo pg_cron pide el despacho de los avisos');
-- Cobro único con su Cliente (LACRE-11) y URL de retorno (#57): el Manager
-- (lo exige adentro).
select function_privs_are('public', 'create_charge',
  array['text', 'text', 'text', 'integer', 'text', 'uuid', 'text', 'text', 'text',
    'text'],
  'authenticated', array['EXECUTE'], 'authenticated crea cobros si es manager');
select function_privs_are('public', 'create_charge',
  array['text', 'text', 'text', 'integer', 'text', 'uuid', 'text', 'text', 'text',
    'text'],
  'anon', array[]::text[], 'anon no crea cobros');
select hasnt_function('public', 'create_charge',
  array['text', 'text', 'text', 'integer', 'text', 'uuid', 'text', 'text', 'text'],
  'la create_charge sin URL de retorno ya no existe');
select function_privs_are('public', 'is_valid_redirect_url', array['text'],
  'authenticated', array[]::text[],
  'authenticated no llama a is_valid_redirect_url');
select function_privs_are('public', 'is_allowed_redirect_url',
  array['text', 'text'], 'authenticated', array[]::text[],
  'authenticated no llama a is_allowed_redirect_url');
select function_privs_are('public', 'charge_request_matches',
  array['charge_requests', 'text', 'text', 'text', 'integer', 'text', 'text',
    'text', 'text', 'text'], 'authenticated', array[]::text[],
  'authenticated no llama a charge_request_matches');
select table_privs_are('public', 'charge_redirect_origins', 'anon',
  array[]::text[], 'anon no tiene permisos sobre charge_redirect_origins');
select table_privs_are('public', 'charge_redirect_origins', 'authenticated',
  array[]::text[],
  'authenticated no tiene permisos sobre charge_redirect_origins');
select function_privs_are('public', 'find_or_create_charge_client',
  array['text', 'text', 'text'], 'authenticated', array[]::text[],
  'authenticated no crea Clientes sin pasar por create_charge()');
-- El Cliente del detalle del cobro (LACRE-11): la función exige el rol.
select function_privs_are('public', 'charge_client', array['uuid'],
  'authenticated', array['EXECUTE'], 'authenticated lee el Cliente si ve el cobro');
select function_privs_are('public', 'charge_client', array['uuid'],
  'anon', array[]::text[], 'anon no lee el Cliente de los cobros');
-- Lecturas del portal admin (LACRE-8): security invoker, la RLS decide.
select function_privs_are('public', 'list_charges',
  array['text', 'text', 'text', 'date', 'date', 'integer', 'integer'],
  'anon', array[]::text[], 'anon no lista cobros únicos');
select function_privs_are('public', 'list_charges',
  array['text', 'text', 'text', 'date', 'date', 'integer', 'integer'],
  'authenticated', array['EXECUTE'], 'authenticated lista cobros únicos');
select function_privs_are('public', 'get_charge_activity', array['uuid'],
  'anon', array[]::text[], 'anon no ve el detalle de un cobro único');
select function_privs_are('public', 'get_charge_activity', array['uuid'],
  'authenticated', array['EXECUTE'], 'authenticated ve el detalle de un cobro único');

select table_privs_are('public', 'products', 'anon', array[]::text[],
  'anon no tiene permisos sobre products');
select table_privs_are('public', 'products', 'authenticated', array['SELECT', 'INSERT'],
  'authenticated solo lee y crea products');
select table_privs_are('public', 'products', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre products');

select table_privs_are('public', 'projects', 'authenticated', array['SELECT'],
  'authenticated solo puede leer projects');
select table_privs_are('public', 'entitlements', 'authenticated', array['SELECT'],
  'authenticated solo puede leer entitlements');
select table_privs_are('public', 'legal_documents', 'authenticated', array[]::text[],
  'authenticated no tiene permisos sobre legal_documents');
select table_privs_are('public', 'document_acceptances', 'authenticated', array[]::text[],
  'authenticated no tiene permisos sobre document_acceptances');
select table_privs_are('public', 'profiles', 'authenticated', array['SELECT', 'INSERT', 'UPDATE'],
  'authenticated lee, crea y cambia profiles, pero no los borra');

select table_privs_are('public', 'projects', 'service_role', array['SELECT', 'INSERT', 'UPDATE'],
  'service_role lee, crea y cambia projects');
select table_privs_are('public', 'entitlements', 'service_role', array['INSERT'],
  'service_role solo crea entitlements');
select table_privs_are('public', 'legal_documents', 'service_role', array['SELECT'],
  'service_role solo puede leer legal_documents');
select table_privs_are('public', 'document_acceptances', 'service_role', array['SELECT'],
  'service_role solo puede leer document_acceptances');
select table_privs_are('public', 'profiles', 'service_role', array[]::text[],
  'service_role no tiene permisos sobre profiles');

-- Una función security definer corre con los permisos de su dueño: nadie de la API la ejecuta.
-- Excepciones: register_payment, que la API llama con el JWT y exige is_admin() adentro,
-- las de cobros únicos, que exigen is_manager() adentro (charge_client, is_manager() o
-- is_admin()), y la conciliación de Wompi,
-- que exige is_admin() o la llave secreta adentro.
select is_empty(
  $$ select p.proname::text
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prosecdef
       and p.proname not in ('register_payment', 'create_charge',
         'prepare_charge_link', 'finish_charge_link',
         'confirm_charge_links_deactivated', 'reconcile_wompi_transaction',
         'charge_client')
       and (has_function_privilege('anon', p.oid, 'execute')
         or has_function_privilege('authenticated', p.oid, 'execute')) $$,
  'anon y authenticated no ejecutan funciones security definer de public'
);

-- Una tabla y una secuencia nuevas, creadas como en una migración, no traen permisos que
-- nadie concedió.
create table public.tabla_nueva_de_prueba (id int);
create sequence public.secuencia_nueva_de_prueba;

select table_privs_are('public', 'tabla_nueva_de_prueba', 'anon', array[]::text[],
  'una tabla nueva en public no le da permisos a anon');
select table_privs_are('public', 'tabla_nueva_de_prueba', 'authenticated', array[]::text[],
  'una tabla nueva en public no le da permisos a authenticated');
select table_privs_are('public', 'tabla_nueva_de_prueba', 'service_role', array[]::text[],
  'una tabla nueva en public no le da permisos a service_role');
select sequence_privs_are('public', 'secuencia_nueva_de_prueba', 'anon', array[]::text[],
  'una secuencia nueva en public no le da permisos a anon');
select sequence_privs_are('public', 'secuencia_nueva_de_prueba', 'authenticated', array[]::text[],
  'una secuencia nueva en public no le da permisos a authenticated');
select sequence_privs_are('public', 'secuencia_nueva_de_prueba', 'service_role', array[]::text[],
  'una secuencia nueva en public no le da permisos a service_role');

select * from finish();
rollback;
