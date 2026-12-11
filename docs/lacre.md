# Cobros únicos de Lacre (LACRE-1)

Historia definida en Plane (proyecto Lacre, subhistorias LACRE-4 a LACRE-9). Aquí quedan las decisiones y la operación que no caben en Plane.

## Rol Manager y Lacre-Manager (LACRE-4)

- El rol vive en `public.managers (user_id)`, igual que `admins`: con RLS y solo `select` de la propia fila, así que nadie se lo da por la API (ni `authenticated` ni `service_role`). `is_manager()` es SQL `stable`, sin `security definer`.
- Un Manager no es admin: `is_admin()` da `false`, la API de administración le responde 403 «Sin acceso» y la RLS le oculta clientes, suscripciones, mensualidades, socios y pagos.
- `public.charges` (base de LACRE-5): el Manager crea y lee; el admin solo lee. El estado nace `pending` y `created_by` es quien lo crea. Nadie edita ni borra por la API. `unique (source, external_order_id)`: un cobro por pedido. Desde LACRE-5 ya no se inserta directo: se crea con `create_charge()`.
- Pruebas: pgTAP (`managers.test.sql` y los permisos en `security.test.sql`) y Deno (`manager.test.ts`: inicia sesión, crea y consulta un cobro, no se da roles y la API de administración le responde 403).

### Crear Lacre-Manager en la nube

1. En el panel de Supabase, Authentication → Add user, con correo de servicio (p. ej. `lacre-manager@<dominio>`), una clave larga generada y «Auto Confirm User». La clave se guarda solo en los secretos del backend de Lacre.
2. En el SQL Editor:
   ```sql
   insert into public.managers (user_id)
   select id from auth.users where email = 'lacre-manager@<dominio>';
   ```
3. Quitar el rol aplica al instante: `delete from public.managers where user_id = …`.

En local, `seed.sql` crea `lacre-manager@gmail.com` / `manager123` con el rol.

## Crear y consultar un cobro único (LACRE-5)

API (función `api`, módulo `charges`), con la sesión de Lacre-Manager:

- `POST /api/charges` con `Idempotency-Key` (uuid) y `{ source: "lacre", external_order_id, concept, amount, currency?: "COP" }`. Responde 201 si creó el cobro y 200 si devolvió uno existente, siempre con el enlace vigente. 400 si el importe es menor a $1.500, la moneda no es COP o falta la clave; 403 si no es Manager; 409 si la clave ya se usó con otros datos o el pedido ya tiene un cobro con otro importe, moneda o concepto; 502 si Wompi no creó el enlace (reintentar con la misma clave es seguro).
- `GET /api/charges/:id` (Manager o admin): `{ id, source, external_order_id, concept, amount, currency, status, created_at, link }`. `link` es `{ id, url, expires_at }` o `null` si no hay uno sin vencer o el cobro ya no está `pending`. El GET no renueva: renueva el siguiente POST.

Base:

- `charge_requests`: cada `Idempotency-Key` con los datos con que llegó (PK sobre la clave). Solo la usa `create_charge()`; nadie la lee por la API.
- `charge_links`: historial de enlaces, nunca se borran. Estados `creating` (reservado mientras se llama a Wompi), `active`, `inactive` (reemplazado; `wompi_deactivated_at` dice si ya se desactivó en Wompi) y `failed`. Índice único parcial: un solo `creating`/`active` por cobro.
- `charge_attempts`: un intento por transacción de Wompi (`unique wompi_transaction_id`), con `gateway_fee` nulo. Lo llena el webhook de LACRE-6 (ver abajo).
- RPC (todas exigen `is_manager()`): `create_charge` (idempotencia y un cobro por pedido, con `on conflict` para solicitudes simultáneas), `prepare_charge_link` (con el cobro bloqueado: retira los vencidos, reserva uno nuevo que vence a las 2 h si el cobro sigue `pending`, o avisa `busy` si otra solicitud lo está creando), `finish_charge_link` y `confirm_charge_links_deactivated`. `get_charge` lee con la RLS de quien consulta.
- Enlace en Wompi: `single_use`, `amount_in_cents` = importe × 100, COP, `expires_at` = el de la base, `sku` = id del cobro, `name` = concepto, `description` = `Pedido <external_order_id>`. Probado contra el sandbox (también un `name` de 200 caracteres y la desactivación con `PATCH`).
- Una reserva `creating` de más de 2 minutos se da por abandonada; si Wompi sí creó ese enlace, queda `inactive` para desactivarlo.

Secretos de la función `api`:

| Variable | Valor |
|---|---|
| `WOMPI_PRIVATE_KEY` | Llave privada (`prv_test_…` en sandbox, `prv_prod_…` en producción) |
| `WOMPI_API_URL` | Opcional; por defecto `https://sandbox.wompi.co/v1`. En producción `https://production.wompi.co/v1` |

En la nube: `npx supabase secrets set WOMPI_PRIVATE_KEY=… WOMPI_API_URL=… --project-ref <ref>`. En local van en `supabase/functions/.env`.

Pruebas: pgTAP (`charges.test.sql`) y Deno (`charges.test.ts`, que corre la API en el mismo proceso contra un Wompi simulado: creación, rechazos, idempotencia, concurrencia, renovación del enlace vencido, cobros `paid`/`review` y falla de Wompi).

## Webhook genérico de Wompi (LACRE-6)

`POST /api/wompi/events` en la función `api` (`verify_jwt = false`; no lleva JWT: lo autoriza la firma). Módulo `api/modules/wompi`.

- `validate`: zod sobre el cuerpo (`event = "transaction.updated"`, `data.transaction` con `id`, `status`, `amount_in_cents`, `currency`, `payment_link_id`…, `signature` y `timestamp`). Malformado u otro tipo de evento: 400.
- `authorizeAndReceive`: verifica el checksum con `WOMPI_EVENTS_SECRET` (`_shared/wompi-signature.ts`). Firma inválida: 401, sin guardar nada. Sin secreto: 500. Con la firma válida llama a `receive_wompi_event` con la llave secreta (`SUPABASE_SERVICE_ROLE_KEY`, la única con `execute` sobre esa RPC).
- `respond`: 200 `{ received: true, duplicate }` solo cuando el evento ya consta en la base. Si la RPC falla: 500, y Wompi reintenta.

Base (`20261212100000_wompi_events.sql`):

- `wompi_events`: el evento completo (`payload`), `transaction_id`, `status`, `payment_link_id` y el destino resuelto (`charge_id`, nulo si el enlace no es de un cobro). `unique (transaction_id, status)`: un reenvío, aunque llegue a la vez, no hace nada. Solo el admin lo lee; nadie escribe por la API.
- `receive_wompi_event(p_event)`: guarda el evento y lo aplica en la misma transacción (si algo falla no queda nada).
- `apply_wompi_transaction(p_transaction)`: resuelve el destino por `payment_link_id` (→ `charge_links.wompi_link_id` → cobro único). Es la entrada que reutilizan la conciliación (LACRE-7) y las mensualidades (historia 15). Un enlace desconocido o sin `payment_link_id` no toca ningún cobro.
- `apply_charge_transaction`: con el cobro bloqueado (`for update`) registra el intento (uno por transacción) o avanza su estado. Los estados no retroceden: `PENDING` < `APPROVED`/`DECLINED`/`ERROR` < `VOIDED`; uno que llega tarde se guarda como evento y no cambia nada.
  - `APPROVED` con importe (`amount × 100`) y moneda del cobro: `pending → paid` y `charges.paid_attempt_id` = el intento. El enlace vigente pasa a `inactive` (el pagado queda como ya desactivado: es de un solo uso).
  - `APPROVED` con otro importe o moneda: `review` con `review_reason` `amount_mismatch` o `currency_mismatch`.
  - `APPROVED` de otra transacción sobre un cobro `paid`: `review` con `double_payment`; se conservan ambos intentos. Un cobro en `review` sigue en `review` (resolverlo queda fuera).
  - `VOIDED` de la transacción que pagó el cobro: `paid → pending` (el siguiente `POST /api/charges` genera un enlace nuevo).
  - `DECLINED`, `ERROR` y `PENDING` solo registran el intento.
  - `gateway_fee` queda nulo.
- `get_charge` devuelve además `review_reason`.

Configuración:

| Variable | Valor |
|---|---|
| `WOMPI_EVENTS_SECRET` | Secreto de eventos de Wompi (Desarrolladores → Secretos para integración técnica) |

En el panel de Wompi, URL de eventos: `https://<ref>.supabase.co/functions/v1/api/wompi/events` (una por cuenta y ambiente). En local hace falta un túnel.

Pruebas: pgTAP (`wompi_events.test.sql` y permisos en `security.test.sql`) y Deno (`wompi-events.test.ts`: firma inválida o alterada, cuerpo malformado, falla al guardar, enlace desconocido, duplicados simultáneos, estados posteriores, rechazo, aprobación, importe y moneda distintos, doble pago simultáneo y `VOIDED`).
