# Cobros únicos de Lacre (LACRE-1)

Historia definida en Plane (proyecto Lacre, subhistorias LACRE-4 a LACRE-9). Aquí quedan las decisiones y la operación que no caben en Plane.

## Rol Manager y Lacre-Manager (LACRE-4)

- El rol vive en `public.managers (user_id)`, igual que `admins`: con RLS y solo `select` de la propia fila, así que nadie se lo da por la API (ni `authenticated` ni `service_role`). `is_manager()` es SQL `stable`, sin `security definer`.
- Un Manager no es admin: `is_admin()` da `false`, la API de administración le responde 403 «Sin acceso» y la RLS le oculta clientes, suscripciones, mensualidades, socios y pagos.
- `public.charges` (base de LACRE-5): el Manager crea y lee; el admin solo lee. `insert` solo sobre `source`, `external_order_id`, `concept`, `amount` y `currency`: el estado nace `pending` y `created_by` es quien lo crea. Nadie edita ni borra por la API. `unique (source, external_order_id)`: un cobro por pedido.
- Pruebas: pgTAP (`managers.test.sql` y los permisos en `security.test.sql`) y Deno (`manager.test.ts`: inicia sesión, crea y consulta un cobro, no se da roles y la API le responde 403).

### Crear Lacre-Manager en la nube

1. En el panel de Supabase, Authentication → Add user, con correo de servicio (p. ej. `lacre-manager@<dominio>`), una clave larga generada y «Auto Confirm User». La clave se guarda solo en los secretos del backend de Lacre.
2. En el SQL Editor:
   ```sql
   insert into public.managers (user_id)
   select id from auth.users where email = 'lacre-manager@<dominio>';
   ```
3. Quitar el rol aplica al instante: `delete from public.managers where user_id = …`.

En local, `seed.sql` crea `lacre-manager@gmail.com` / `manager123` con el rol.
