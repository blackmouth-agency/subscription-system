# Cobros únicos de Lazefore (LACRE-1)

Historia definida en Plane (proyecto Lacre, subhistorias LACRE-4 a LACRE-9). Aquí quedan las decisiones y la operación que no caben en Plane.

## Rol Manager y Lazefore-Manager (LACRE-4)

- El rol vive en `public.managers (user_id)`, igual que `admins`: con RLS y solo `select` de la propia fila, así que nadie se lo da por la API (ni `authenticated` ni `service_role`). `is_manager()` es SQL `stable`, sin `security definer`.
- Un Manager no es admin: `is_admin()` da `false`, la API de administración le responde 403 «Sin acceso» y la RLS le oculta clientes, suscripciones, mensualidades, socios y pagos.
- `public.charges` (base de LACRE-5): el Manager crea y lee; el admin solo lee. El estado nace `pending` y `created_by` es quien lo crea. Nadie edita ni borra por la API. `unique (source, external_order_id)`: un cobro por pedido. Desde LACRE-5 ya no se inserta directo: se crea con `create_charge()`.
- Pruebas: pgTAP (`managers.test.sql` y los permisos en `security.test.sql`) y Deno (`manager.test.ts`: inicia sesión, crea y consulta un cobro, no se da roles y la API de administración le responde 403).

### Crear Lazefore-Manager en la nube

1. En el panel de Supabase, Authentication → Add user, con correo de servicio (p. ej. `lazefore-manager@<dominio>`), una clave larga generada y «Auto Confirm User». La clave se guarda solo en los secretos del backend de Lazefore.
2. En el SQL Editor:
   ```sql
   insert into public.managers (user_id)
   select id from auth.users where email = 'lazefore-manager@<dominio>';
   ```
3. Quitar el rol aplica al instante: `delete from public.managers where user_id = …`.

En local, `seed.sql` crea `lazefore-manager@gmail.com` / `manager123` con el rol.

## Crear y consultar un cobro único (LACRE-5)

API (función `api`, módulo `charges`), con la sesión de Lazefore-Manager:

- `POST /api/charges` con `Idempotency-Key` (uuid) y `{ source: "lazefore", external_order_id, concept, amount, currency?: "COP", client: { name, email, type: "commercial" | "natural" }, redirect_url? }` (`client` desde LACRE-11 y `redirect_url` desde #57, ver abajo). Responde 201 si creó el cobro y 200 si devolvió uno existente, siempre con el enlace vigente. 400 si el importe es menor a $1.500, la moneda no es COP, falta la clave, falta el Cliente o no trae nombre, correo válido y tipo, o `redirect_url` no es de un origen permitido; 403 si no es Manager; 409 si la clave ya se usó con otros datos o el pedido ya tiene un cobro con otro importe, moneda o concepto; 502 si Wompi no creó el enlace (reintentar con la misma clave es seguro).
- `GET /api/charges/:id` (Manager o admin): `{ id, source, external_order_id, concept, amount, currency, status, created_at, link, client }`. `client` es `{ name, email, type }` o `null` si el cobro no tiene Cliente (LACRE-11). `link` es `{ id, url, expires_at }` o `null` si no hay uno sin vencer o el cobro ya no está `pending`. El GET no renueva: renueva el siguiente POST.

Base:

- `charge_requests`: cada `Idempotency-Key` con los datos con que llegó (PK sobre la clave). Solo la usa `create_charge()`; nadie la lee por la API.
- `charge_links`: historial de enlaces, nunca se borran. Estados `creating` (reservado mientras se llama a Wompi), `active`, `inactive` (reemplazado; `wompi_deactivated_at` dice si ya se desactivó en Wompi) y `failed`. Índice único parcial: un solo `creating`/`active` por cobro.
- `charge_attempts`: un intento por transacción de Wompi (`unique wompi_transaction_id`), con `gateway_fee` nulo. Lo llena el webhook de LACRE-6 (ver abajo).
- RPC (todas exigen `is_manager()`): `create_charge` (idempotencia y un cobro por pedido, con `on conflict` para solicitudes simultáneas), `prepare_charge_link` (con el cobro bloqueado: retira los vencidos, reserva uno nuevo que vence a las 2 h si el cobro sigue `pending`, o avisa `busy` si otra solicitud lo está creando), `finish_charge_link` y `confirm_charge_links_deactivated`. `get_charge` lee con la RLS de quien consulta.
- Enlace en Wompi: `single_use`, `amount_in_cents` = importe × 100, COP, `expires_at` = el de la base, `sku` = id del cobro, `name` = concepto, `description` = `Pedido <external_order_id>`, `redirect_url` = la URL de retorno del cobro, si tiene (#57). Probado contra el sandbox (también un `name` de 200 caracteres y la desactivación con `PATCH`).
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

## Conciliación con Wompi (LACRE-7)

Recupera las transacciones cuyo evento no llegó al webhook. Consulta `GET /transactions?from_date&until_date&page&page_size` (llave privada, páginas de 200) y pasa cada transacción por `reconcile_wompi_transaction`, que usa la misma entrada que el webhook: repetirla es inocuo.

API (función `api`, módulo `wompi`):

- `POST /api/wompi/reconcile`: botón «Conciliar ahora» del admin, en Cobros. Lleva el JWT; un usuario que no es admin recibe 403 y no se consulta Wompi.
- `POST /api/wompi/reconcile/scheduled`: la tarea diaria. No lleva JWT: la autoriza el header `x-reconcile-secret` con el valor de `WOMPI_RECONCILE_SECRET` (400 si falta el header, 401 si no coincide, 500 si la función no tiene el secreto). Concilia con la llave secreta.
- Cuerpo de las dos: `{}` o `{ from_date, until_date }` (`YYYY-MM-DD`, ambos incluidos, máximo 31 días). Sin fechas se revisa desde hace 3 días hasta mañana (fecha de Bogotá): cubre una tarea diaria que falló y la zona horaria de Wompi, que filtra por día e ignora la hora (probado en el sandbox).
- Respuesta 200: `{ from_date, until_date, checked, recovered, duplicates, pending, ignored }`. 502 si Wompi no respondió; lo ya procesado queda y reintentar es seguro.

Base (`20261213100000_wompi_reconciliation.sql`):

- `wompi_events.origin`: `webhook` o `reconciliation`. Ambos comparten `unique (transaction_id, status)`: lo que trajo uno, el otro lo ve como duplicado.
- `record_wompi_transaction` (interna): guarda la transacción una vez y la aplica con `apply_wompi_transaction`. La usan `receive_wompi_event` (webhook, mismo contrato que antes) y la conciliación.
- `reconcile_wompi_transaction(p_transaction)`: exige `is_admin()` o el rol `service_role` del JWT (42501 si no). Devuelve `{ result }`:
  - `not_final`: `PENDING` (u otro estado no final); no se guarda ni se aplica.
  - `ignored`: sin destino conocido (hoy, un `payment_link_id` de `charge_links`); no se guarda, así la historia 17 todavía podrá conciliar las de mensualidades.
  - `duplicate`: ya estaba (por el webhook o por otra conciliación); no cambia nada.
  - `recovered`: se guardó y se aplicó igual que un evento del webhook (intento, `paid`, `review`, `VOIDED`).
- Cada transacción va en su propia llamada, así que la conciliación no retiene bloqueos mientras procesa las demás; la manual y la diaria pueden solaparse sin duplicar eventos, intentos ni pagos.

Tarea diaria: el job `reconcile-wompi` de `pg_cron` corre a las 06:00 UTC (01:00 en Bogotá) y llama a `request_wompi_reconciliation()`, que hace el `POST` con `pg_net` leyendo de Vault la URL y el secreto. Si faltan, no llama a nada y deja un aviso en el log. El resultado queda en `net._http_response`.

Configuración en cada ambiente:

| Dónde | Nombre | Valor |
|---|---|---|
| Secreto de la función `api` | `WOMPI_RECONCILE_SECRET` | Un valor largo al azar (`openssl rand -hex 32`) |
| Vault | `wompi_reconcile_secret` | El mismo valor |
| Vault | `functions_url` | `https://<ref>.supabase.co/functions/v1` (en local, `http://kong:8000/functions/v1`) |

```sql
select vault.create_secret('https://<ref>.supabase.co/functions/v1', 'functions_url');
select vault.create_secret('<secreto>', 'wompi_reconcile_secret');
```

En la nube: `npx supabase secrets set WOMPI_RECONCILE_SECRET=… --project-ref <ref>` y los dos `vault.create_secret` en el SQL Editor. Hay que habilitar `pg_net` si no lo está (la migración lo crea). Para probarla a mano: `select public.request_wompi_reconciliation();` y revisar `net._http_response`.

Pruebas: pgTAP (`wompi_reconciliation.test.sql` y permisos en `security.test.sql`) y Deno (`wompi-reconcile.test.ts`, con un Wompi simulado: permisos, evento perdido recuperado, `PENDING` sin aplicar, transacción ya registrada por el webhook, manual y diaria solapadas, secreto de la tarea, paginación, destino desconocido, rango y falla de Wompi). Playwright (`payments.spec.ts`) prueba el botón y sus avisos con la API simulada.

## Ver los cobros únicos en el portal admin (LACRE-8)

Pantalla `/admin/charges` («Cobros únicos» en la barra lateral), con el formato de «Pantallas de lista» de `docs/design/SISTEMA.md`: totales arriba (Pagados · Pendientes · En revisión), buscador, filtros (estado, origen, fechas de creación), filas ajustadas y paginación. «Ver detalle» abre un modal con los datos del cobro, sus enlaces y sus intentos. Solo muestra: no resuelve revisiones ni genera reportes.

- `GET /api/charges` (solo admin; un Manager recibe 403 aunque la RLS le deje leer `charges`): query `status`, `source`, `q` (pedido o concepto, sin mayúsculas ni acentos), `from`/`to` (días de Bogotá), `page`, `size` (máx. 100). Responde `{ any, total, totals, rows }`: `any` dice si existe algún cobro (estado vacío frente a «sin resultados»); `totals` cubre todo el filtro, con `amount`, `count` y `percent` por estado.
- `GET /api/charges/:id/activity` (solo admin): `{ links, attempts }` del más antiguo al más reciente. Cada enlace lleva `state`: `current` (activo y sin vencer), `inactive` (con él se aprobó un pago o se retiró antes de vencer) o `expired` (venció sin pago). Los enlaces que Wompi no llegó a crear no tienen url y no se listan. 404 si el cobro no existe.
- `charge_attempts.wompi_created_at`: hora de la transacción en Wompi (`transaction.created_at`), la guarda `apply_charge_transaction` (webhook y conciliación); nula si no llega o está mal formada, sin impedir el registro. Los intentos se ordenan por ella y, si falta, por `created_at` (hora de registro), porque la conciliación registra en paralelo. La migración la rellena desde `wompi_events`.
- RPC `list_charges` y `get_charge_activity`: SQL `stable`, sin `security definer` (decide la RLS), solo para `authenticated`.
- Sin sesión, la API responde 400 por la validación de headers, como el resto de rutas.

Pruebas: Deno (`charges-admin.test.ts`: permisos, filtros, búsqueda, páginas, totales, motivo, enlaces e intentos), pgTAP (permisos en `security.test.sql`) y Playwright (`charges.spec.ts`: lista, detalle y filtros). El estado vacío no tiene prueba: la base compartida siempre tiene cobros de otras pruebas.

## Cliente de cada cobro único (LACRE-11)

Quien crea el cobro envía el Cliente en `client: { name, email, type }` (`type`: `commercial` o `natural`, Cliente comercial o natural del glosario general de `blackmouth-agency/blackmouth`). `client` y sus tres datos son obligatorios; sin `client`, con nombre vacío, correo inválido o tipo desconocido: 400 sin crear nada. Lazefore debe enviarlo (LACRE-2) antes de este despliegue.

- El Cliente se busca por correo sin distinguir mayúsculas (el más antiguo si hay varios) y se crea si no existe, sin Usuario, con el nombre, el correo (tal como llegó) y el tipo. Si ya existe no se le cambia nada.
- Solo se busca o crea cuando el pedido no tiene cobro. Un pedido que ya lo tiene conserva su Cliente: otra `Idempotency-Key` con otro Cliente devuelve el mismo cobro (el «un cobro por pedido» no compara el Cliente). La misma clave con otro nombre, correo (sin mayúsculas) o tipo: 409, como cualquier otro dato.
- Los cobros anteriores a LACRE-11 quedan sin Cliente (`client_id` nulo).
- El detalle (`GET /api/charges/:id` y la respuesta del `POST`) trae `client: { name, email, type }` o `null`, también para el Manager.
- El portal admin muestra el Cliente (nombre y correo) en el listado y nombre, correo y tipo en el detalle; los que no tienen dicen «Sin cliente». El listado de Clientes muestra el tipo. El admin todavía no elige ni cambia el tipo: sus Clientes quedan comerciales.

Base (`20261215100000_charge_clients.sql`, `20261215110000_get_charge_client.sql` y `20261216100000_charge_client_required.sql`):

- `clients.type`: `commercial` (por defecto, así quedan los que ya existían) o `natural`. Índice sobre `lower(email)`, sin `unique`: entre los Clientes del admin puede haber correos repetidos.
- `charges.client_id` (FK a `clients`, nulo en los anteriores) y `charge_requests.client_name`, `client_email`, `client_type` (nulos en las claves anteriores, que no se comparan por Cliente).
- `create_charge(…, p_client_name, p_client_email, p_client_type)`: exige los tres datos. Valida el Cliente otra vez (23514), porque se puede llamar por PostgREST sin pasar por la API, y llama a `find_or_create_charge_client`, que toma un candado por correo (`pg_advisory_xact_lock`) para que dos cobros simultáneos no dupliquen el Cliente. Esa función no la ejecuta nadie de la API.
- La `create_charge` de seis parámetros (sin Cliente) se borró: un Manager podía crear con ella cobros sin Cliente por PostgREST. Sin ella, la API anterior (sin `client`) ya no crea cobros: revertir la API exige volver a crearla.
- `list_charges` devuelve en cada fila `client: { id, name, email, type }` o `null`.
- `get_charge` trae el Cliente con `charge_client(charge_id)`: `security definer`, porque el Manager no ve `clients` por RLS; exige `is_manager()` o `is_admin()`, como las policies de select de `charges`.

Pruebas: Deno (`charges.test.ts`: Cliente nuevo, mismo correo con otras mayúsculas, Cliente existente sin cambios, Cliente en el detalle, rechazos (también sin `client`), idempotencia con otro Cliente, dos cobros simultáneos con un correo nuevo; `charges-admin.test.ts`: cobro anterior sin Cliente), pgTAP (`charge_clients.test.sql`, `clients.test.sql` y permisos en `security.test.sql`) y Playwright (`charges.spec.ts` y `clients.spec.ts`).

## Aviso de pago a Lazefore (lazefore#14)

Cuando un cobro único de `source = 'lazefore'` pasa a `paid` (por el webhook o la conciliación), Economía le avisa a Lazefore. El aviso se guarda en la misma transacción que el pago y se reintenta hasta que Lazefore lo reciba; Lazefore procesa cada evento una sola vez por su `id`.

- `charge_notifications`: un aviso por cada paso a `paid` (volver a pagar tras un `VOIDED` deja otro, con otro evento). Lo crea el trigger `charges_paid_notification`; el `id` es también el del evento. Guarda el `payload`, los intentos (`attempts`, `last_attempt_at`, `last_error`), cuándo toca el siguiente (`next_attempt_at`, nulo si ya no se reintenta), `delivered_at` y `failed_at`. Solo el admin lo lee; nadie escribe por la API. Un cobro en `review` o una anulación no avisan.
- Evento: `{ id, type: "charge.paid", created_at, data: { charge_id, source, external_order_id, amount, currency } }`.
- Despacho: el job `dispatch-charge-notifications` de `pg_cron` corre cada minuto y llama a `request_charge_notifications_dispatch()`, que solo si hay avisos que tocan hace por `pg_net` el `POST /api/charge-notifications/dispatch` con el header `x-dispatch-secret` leído de Vault (400 sin header, 401 si no coincide, 500 si la función no tiene su configuración). La API reclama hasta 50 avisos (`claim_charge_notifications`, que cuenta el intento y fija ya el siguiente, así no se envían dos veces a la vez), los envía a `LAZEFORE_EVENTS_URL` y anota cada resultado (`finish_charge_notification`). Responde `{ sent, delivered, failed, rejected }`.
- Reintento del pago en Lazefore: tras un `DECLINED` o `ERROR`, `POST /api/charges` con la misma `Idempotency-Key` devuelve el mismo enlace mientras no venza (un enlace `single_use` de Wompi sigue aceptando transacciones hasta una aprobada) o uno nuevo si venció; tras un `VOIDED`, uno nuevo. Lo prueba `charges.test.ts`.
- Firma: header `x-economia-signature: t=<segundos unix>,v1=<HMAC-SHA256 en hex de "<t>.<cuerpo>">` con `LAZEFORE_EVENTS_SECRET`. Cada intento se firma de nuevo.
- Recibido = Lazefore responde 2xx en menos de 10 s.
- Falla definitiva = Lazefore responde 404 (no conoce el pedido) o 409 (el monto no es el total del pedido; Lazefore guarda el evento y no da el pedido por pagado). Queda con `failed_at` y `last_error`, sin `next_attempt_at`, y no se reintenta. El admin la ve en la tabla (`select * from charge_notifications where failed_at is not null`); resolverla queda fuera (a mano, con Lazefore).
- Cualquier otra respuesta o error queda en `last_error` y se reintenta a los 1, 2, 4… minutos, hasta una vez por hora, sin límite de intentos.

Configuración en cada ambiente:

| Dónde | Nombre | Valor |
|---|---|---|
| Secreto de la función `api` | `CHARGE_NOTIFICATIONS_SECRET` | Un valor largo al azar (`openssl rand -hex 32`) |
| Vault | `charge_notifications_secret` | El mismo valor |
| Vault | `functions_url` | El mismo de la conciliación (LACRE-7) |
| Secreto de la función `api` | `LAZEFORE_EVENTS_URL` | `https://panel.te-invitamos.link/api/payments/events` (el Worker `panel` de Lazefore) |
| Secreto de la función `api` | `LAZEFORE_EVENTS_SECRET` | Un valor largo al azar; el mismo que `ECONOMIA_EVENTS_SECRET` de Lazefore |

```sql
select vault.create_secret('<secreto>', 'charge_notifications_secret');
```

En la nube: `npx supabase secrets set CHARGE_NOTIFICATIONS_SECRET=… LAZEFORE_EVENTS_URL=… LAZEFORE_EVENTS_SECRET=… --project-ref <ref>` y el `vault.create_secret` en el SQL Editor. Para ver los pendientes: `select * from charge_notifications where delivered_at is null and failed_at is null`.

Pruebas: pgTAP (`charge_notifications.test.sql` y permisos en `security.test.sql`) y Deno (`charge-notifications.test.ts`, con un Lazefore simulado: secreto del despacho, aviso firmado entregado una vez, reintento tras un 500, rechazo 404/409 sin reintento, Lazefore caído y falta de configuración).

## URL de retorno después de pagar (#57)

Al terminar el pago, Wompi devuelve al cliente a la URL que pidió el sistema de origen (`redirect_url` del payment link, opcional en la [documentación de Wompi](https://docs.wompi.co/docs/colombia/links-de-pago/)). Sin ella el cliente se queda en la página de Wompi.

- `POST /api/charges` acepta `redirect_url` (opcional, máx. 2000 caracteres). Lazefore envía `<LAZEFORE_PANEL_URL>/reserva/<pedido>` para el pedido y `<LAZEFORE_PANEL_URL>/ajuste/<id>` para un cobro de ajuste.
- La API la normaliza (`URL.href`: host en minúsculas, sin el puerto por defecto, `\` como `/`) y la guarda así. Solo se acepta si es `https` (o `http` en `127.0.0.1`/`localhost`, para local), sin usuario ni clave, y su origen (esquema, host y puerto) está en `charge_redirect_origins` para el `source`. Otra URL: 400 sin crear nada. Así nadie usa Economía para redirigir a otro sitio.
- La revisión la hace `create_charge` (23514), no la API: también protege a quien llame la RPC por PostgREST. La API solo exige que sea una URL.
- El cobro guarda la URL y cada enlace la copia (`charges.redirect_url`, `charge_links.redirect_url`): un enlace renovado conserva la misma. Otra `Idempotency-Key` para el mismo pedido con otra URL devuelve el mismo cobro con su URL original (el «un cobro por pedido» no la compara).
- Idempotencia: la URL es un dato más (`charge_request_matches`). La misma clave con otra URL, o con URL cuando se guardó sin ella (o al revés): 409. Las claves guardadas antes de este cambio (`charge_requests.compares_redirect_url = false`) no se comparan por URL, porque Lazefore reintenta con el id del pedido para renovar el enlace; sus cobros siguen sin URL.
- La respuesta del `POST` y el `GET` no cambian. El regreso a la URL no confirma el pago: el estado lo da el webhook (`GET /api/charges/:id`). No está probado contra el sandbox qué parámetros añade Wompi a la URL; no hay que depender de ellos.
- `create_charge(…, p_redirect_url default null)` reemplaza a la de nueve parámetros, que se borra en la misma migración (excepción a «agregar y borrar en otro despliegue»: las dos firmas a la vez serían ambiguas). La API anterior sigue funcionando porque llama por nombre y no envía `p_redirect_url`.

Orígenes permitidos (`charge_redirect_origins`, RLS sin permisos para `anon` ni `authenticated`): solo por SQL, como los roles. En local, `seed.sql` pone `http://127.0.0.1:5173` y `http://localhost:5173`. En la nube, con el panel de Lazefore:

```sql
insert into public.charge_redirect_origins (source, origin)
values ('lazefore', 'https://panel.te-invitamos.link');
```

El origen va sin barra final, con el host en minúsculas y sin el puerto por defecto (un `check` lo exige). Sin orígenes no se acepta ninguna URL.

Pruebas: pgTAP (`charge_redirect.test.sql` y permisos en `security.test.sql`) y Deno (`charges.test.ts`: Wompi simulado recibe la URL, renovación con la misma URL, sin URL, `http` local, URL normalizada, URLs no permitidas e idempotencia).

## Renombre a Lazefore

Lacre pasó a llamarse Lazefore (`20261221100000_rename_lacre_to_lazefore.sql`): el `source` de los cobros, de sus claves y de sus orígenes de retorno es `lazefore`, y los secretos del aviso de pago son `LAZEFORE_EVENTS_URL` y `LAZEFORE_EVENTS_SECRET` (antes `LACRE_EVENTS_*`). Los identificadores de Plane (`LACRE-N`) y las migraciones anteriores conservan el nombre viejo.
