# Worker de Economía

Un solo Worker (Hono + D1 + Better Auth) que sirve el portal
(`apps/portal/dist`) y la API (`/api/*`) en el mismo origen. Reemplazó a
Supabase (retirado en #81). Decisiones: `docs/adr/` (0001 a 0004). Pasos
del corte: `docs/corte.md`.

```sh
npm run test  -w worker   # vitest en workerd con D1 local
npm run check -w worker   # tipos (genera worker-configuration.d.ts)
npm run dev   -w worker   # API + portal compilado en :8787
npm run dev   -w portal   # Vite en :5173; /api va al :8787
npx playwright test       # desde e2e/ (compila el portal y levanta el Worker)
```

Para `npm run dev` local hace falta `apps/worker/.dev.vars` (no se versiona)
con `BETTER_AUTH_SECRET=<32+ caracteres>` y
`TRUSTED_ORIGINS=http://localhost:5173` (Vite), `WOMPI_PRIVATE_KEY` y
`WOMPI_EVENTS_SECRET` del sandbox de Wompi, y las migraciones aplicadas:
`npm run db:migrate -w worker -- --local`.

## Convenciones

**Estructura.**

```
src/index.ts            app Hono (basePath /api), rutas de auth y onError
src/auth.ts             Better Auth por petición (bindings en env)
src/env.ts              Bindings
src/shared/             roles (requireRole), claves de API, crud, zod común
src/modules/<dominio>/  routes.ts, schemas.ts (zod), service.ts
migrations/NNNN_*.sql   D1, en orden; nunca se edita una ya aplicada
scripts/                Node (alta de admin y de claves, despliegue)
test/                   vitest + @cloudflare/vitest-plugin
```

**Rutas.** Cada ruta compone, en este orden:
`zValidator` (de `schemas.ts`) → `requireRole(...)` → middleware de
`service.ts` que ejecuta y deja el resultado en `c.var` → `respond`
(arma la respuesta desde `c.var`). Ejemplo: `src/modules/me/routes.ts`.
Errores con `HTTPException` y mensaje en español; `onError` los formatea
como `{ message }`. Código, tablas y columnas en inglés.

**Autorización.** D1 no tiene RLS: toda ruta del negocio monta
`requireRole` (401 sin sesión, 403 sin el rol). Un rol vive en su tabla
(`admins`) y solo se asigna por SQL; un rol nuevo es una migración más una
entrada en `roleTables` (`src/shared/roles.ts`). La única excepción es el
webhook de Wompi (`POST /api/wompi/events`): no hay sesión ni clave, lo
autoriza la firma. Contra CSRF, una mutación (no GET/HEAD/OPTIONS) con la
cookie de sesión solo pasa si `Origin` es el de `BETTER_AUTH_URL` o uno de
`TRUSTED_ORIGINS` (403 «Origen no permitido.»); no aplica a `x-api-key`
ni al webhook.

**Claves de API.** Lazefore no inicia sesión: manda `x-api-key`.
`requireRole` acepta la clave si su rol (`api_keys.role`, hoy
`lazefore`) está entre los pedidos: 401 si no existe o está revocada, 429
desde la petición 61 del minuto (contador en D1, `api_key_usage`), 403 si
la ruta no es para ese rol. El minuto es una ventana fija (no deslizante):
en el cambio de minuto pueden pasar hasta 120 en pocos segundos, y cuentan
también las peticiones que luego dan 403. Alta solo por SQL:
`npm run api-key:create -w worker -- <nombre>` (local) o con
`--remote --config wrangler.deploy.json`; muestra la clave una vez y la
base guarda su SHA-256. Revocar:
`update api_keys set revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ') where id = '<id>'`
con `wrangler d1 execute`. Los orígenes a los que Wompi puede devolver al
cliente (`redirect_url`) también van por SQL:
`insert into charge_redirect_origins (source, origin) values ('lazefore', 'https://…')`.

**Cobros únicos (`/api/charges`).** `POST /` (Lazefore o admin) con
`Idempotency-Key` (uuid) y `{ source: "lazefore", external_order_id,
concept, amount, currency?: "COP", client: { name, email, type },
redirect_url? }`: 201 si lo creó, 200 si devolvió el del pedido o el de la
misma clave; 409 si la clave ya se usó con otros datos o el pedido tiene
un cobro con otro concepto, importe o moneda; 502 si Wompi no creó el
enlace (reintentar con la misma clave es seguro). El Cliente se busca por
correo sin mayúsculas y se crea si no existe. La respuesta trae `link`, el
enlace de pago vigente (`null` si el cobro ya no está pending). `GET /:id`
(admin, todos; con `x-api-key`, solo los que creó esa clave, si no 404);
`GET /` y `GET /:id/activity` (admin, portal: enlaces e intentos).
Pendiente para #50 (antes LACRE-10, cobros con Socio): la comisión de un
Cobro único (Q16 de #72) se redondea hacia abajo a pesos enteros y el resto queda a la
agencia (Comisión + agencia = monto). Q16 reemplaza el «al peso más
cercano» de `docs/qa.md`.

**Wompi (`src/modules/wompi/`, `src/modules/charges/links.ts`).**
- Enlaces: cada `POST /api/charges` deja el cobro pending con un enlace de
  Wompi de uso único que vence en 2 horas; si venció, lo renueva y
  desactiva el anterior (`charge_links`, historial que no se borra). La
  reserva (`creating`) va en un `batch` con índice único parcial: dos
  solicitudes a la vez crean un solo enlace.
- Webhook: `POST /api/wompi/events` (sin sesión; lo autoriza la firma con
  `WOMPI_EVENTS_SECRET`; 401 si no coincide). URL en el panel de Wompi:
  `https://<worker>/api/wompi/events`. 200 solo cuando el evento quedó
  guardado; si falla, 500 y Wompi reintenta.
- Registro (`transactions.ts`): un `batch` guarda el evento una vez
  (`unique (transaction_id, status)`), el intento (uno por transacción) y
  mueve el cobro: APPROVED con importe y moneda del cobro → `paid` una
  sola vez (`paid_attempt_id`); otro importe o moneda → `review`; otra
  aprobación sobre uno pagado → `review` por doble pago; VOIDED de la que
  pagó → `pending`.
- Conciliación: `POST /api/wompi/reconcile` (admin, «Conciliar ahora»,
  rango opcional `from_date`/`until_date` ≤ 31 días) y el Cron Trigger
  `0 6 * * *` traen `GET /transactions` (desde hace 3 días hasta mañana,
  Bogotá) y pasan cada transacción final con destino conocido por el
  mismo registro: recuperan lo que no llegó por el webhook sin duplicar.
  Un evento ya guardado sin cobro (llegó antes de conocerse el enlace) no
  cuenta como duplicado: si ahora hay destino, se aplica. 502 si Wompi
  falla.

**Aviso de pago a Lazefore (`src/modules/charge-notifications/`).**
- Cuando un cobro de Lazefore pasa a `paid` (webhook o conciliación), el
  mismo `batch` de `transactions.ts` deja un aviso en
  `charge_notifications`: uno por pago (`unique charge_attempt_id`); volver
  a pagar tras un VOIDED deja otro. Revisión, rechazos y anulaciones no
  avisan.
- Evento (el contrato de `docs/lazefore.md`, sin cambios): `{ id, type:
  "charge.paid", created_at, data: { charge_id, source, external_order_id,
  amount, currency } }`; `id` es el del aviso. Firma
  `x-economia-signature: t=<segundos>,v1=<HMAC-SHA256 hex de "<t>.<cuerpo>">`
  con `LAZEFORE_EVENTS_SECRET`, nueva en cada intento.
- El Cron Trigger `* * * * *` (`dispatch.ts`) reclama hasta 50 avisos que
  tocan en una sola sentencia (cuenta el intento y fija el siguiente: dos
  corridas no envían el mismo), los manda a `LAZEFORE_EVENTS_URL` y anota
  el resultado. Recibido = 2xx en menos de 10 s. 404 o 409 = falla
  definitiva (`failed_at`), no se reintenta. Otro error: reintento a los
  1, 2, 4… minutos, hasta una vez por hora, sin límite. Si no se pudo
  anotar la entrega, se reenvía con el mismo `id` (Lazefore lo procesa
  una vez). Sin URL o secreto, el cron falla sin reclamar nada.
- `GET /api/charge-notifications?status=pending|delivered|failed` (admin):
  los 100 más recientes con su pedido, intentos y último error. El portal
  avisa de los fallidos en Cobros únicos («Ver avisos»). Resolver un
  fallido es a mano, con Lazefore.

**Auth.** Better Auth atiende solo las rutas listadas en `authRoutes`
(`src/index.ts`); el resto, registro incluido, da 404. Sin registro
público. Rate limit en D1 (`storage: "database"`), por IP
(`cf-connecting-ip`). Los correos van por el binding `EMAIL` (Cloudflare
Email Service) en `waitUntil`. Si cambian plugins u opciones de Better
Auth, su esquema se regenera con `getMigrations` en una migración nueva.

**Alta de admin.** `npm run admin:create -w worker -- <correo> <nombre>`
(local) o con `--remote --config wrangler.deploy.json` contra un ambiente
(ver «Despliegue»). Crea el usuario con
el correo confirmado y el rol, sin contraseña: el admin la elige con
«¿Olvidaste tu contraseña?». SQL en `scripts/admin-sql.ts`.

**Migraciones.** `migrations/` del Worker es el esquema de D1. Local:
`npm run db:migrate -w worker -- --local`; las pruebas las aplican solas
(`test/apply-migrations.ts`). Remoto: las aplica el despliegue (abajo).

**Cron Triggers.** `triggers.crons` de `wrangler.jsonc`; `scheduled` en
`src/index.ts` despacha por expresión (`crons`) con el día de Bogotá de
`scheduledTime`. `0 5 * * *` (00:00 en Bogotá) genera las Mensualidades
(`src/modules/subscriptions/installments.ts`); `0 6 * * *` (01:00) concilia
con Wompi (`src/modules/wompi/reconcile.ts`); `* * * * *` envía los avisos
de pago a Lazefore (`src/modules/charge-notifications/dispatch.ts`). Fechas de Bogotá en TS
(`src/shared/dates.ts`), nunca `date('now')` de SQLite (UTC).

**Dinero.** Ver ADR 0001: un `batch` por operación, condiciones de estado
en las sentencias y `unique` para la idempotencia (`Idempotency-Key`).
Cada flujo de dinero lleva pruebas de reintento, concurrencia y fallo a
mitad (patrones en `spikes/d1-local`).

**Pagos y cobranza.** `POST /api/subscriptions/:id/payments` (admin, con
`Idempotency-Key`) paga las mensualidades más antiguas si el importe es
exactamente su suma, congela el Reparto y, si la suscripción seguía
`pending`, la activa (`src/modules/payments/service.ts`). Lee antes del
`batch`; el insert del pago revalida lo leído (Acuerdo y mensualidades
cubiertas) y lo demás solo se aplica si ese pago quedó. Si otro cambio se
cruzó, vuelve a leer y decidir (hasta 5 veces; luego 409 «Inténtalo de
nuevo.»). Lectura de cobros en `/api/installments` (lista, `/map`,
`/payable`, `/options`) y aviso en `/api/subscriptions/:id/reminder`
(`src/modules/collections/`). La búsqueda sin acentos pliega el nombre
en SQL (`src/shared/search.ts`).

## Diferencias con Supabase

Comportamientos que cambiaron al pasar de Supabase a este Worker:

- 403 dice «No tienes acceso.» (antes «Sin acceso»).
- Se valida antes que el rol (`zValidator` va antes de `requireRole`): un
  no admin, o una clave inválida, con un cuerpo inválido recibe 400 en vez
  de 401/403.
- El historial de suscripciones lo escribe el servicio: los cambios hechos
  por SQL directo ya no quedan (antes los registraba un trigger).
- `POST` y `PATCH /api/subscriptions` pueden dar 409 «Inténtalo de nuevo.»
  si otro cambio (p. ej. desactivar el socio) se cruzó con la escritura y
  nada más lo explica (`src/modules/subscriptions/service.ts`); el pago da
  el mismo 409 tras cinco intentos.
- La búsqueda sin acentos solo pliega `ÁÉÍÓÚÜÑÀÈÌÒÙÇ` (y minúsculas), no
  todo lo que plegaba `unaccent` (`src/shared/search.ts`).
- El orden por nombre es `collate nocase`, no la collation de Postgres:
  con acentos el orden puede variar.
- Todas las marcas de tiempo de la API salen en ISO UTC con milisegundos y
  `Z` (antes `+00:00` con microsegundos), no solo las del aviso a Lazefore.
- `GET /api/charges/:id` con clave de API solo ve los cobros de esa clave
  (antes cualquier cobro).
- Mejora: una transacción de Wompi guardada sin cobro (su enlace aún no
  tenía id) ya no queda como duplicado para siempre: la conciliación la
  aplica si el destino existe (en Supabase quedaba con el cobro pending).
- Mutaciones con cookie exigen `Origin` del portal (antes bastaba
  `SameSite=Lax`).

## Despliegue

GitHub Actions (`.github/workflows/`), sin Docker:

| Workflow | Cuándo | Qué |
|---|---|---|
| `ci.yml` | Cada PR; lo reusan los despliegues | Lint, formato y build del portal; lint, tipos y pruebas del Worker; `wrangler deploy --dry-run`; Playwright |
| `deploy.yml` | Push a `main` | CI y despliegue en `development` |
| `production.yml` | A mano, desde `main` | CI y despliegue del último commit de `main` en `production` |
| `rollback.yml` | A mano | Vuelve a desplegar un commit de `main`, sin migraciones |
| `deploy-env.yml` | Lo llaman los anteriores | Migraciones D1 remotas y `wrangler deploy` |

`wrangler.jsonc` solo describe el Worker local. Para un ambiente,
`npm run deploy:config -w worker -- <development|production>` escribe
`wrangler.deploy.json` (no se versiona) con el Worker y la D1 del ambiente
(`economia-dev`/`economia`) y las variables de abajo; luego
`wrangler d1 migrations apply DB --remote` y `wrangler deploy`, ambos con
`--config wrangler.deploy.json`. Una migración debe funcionar también con el
código anterior: la reversión no deshace migraciones.

Cada ambiente de GitHub (`development`, `production`) define, nunca en el
repo:

| Nombre | Tipo | Qué |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Variable | Cuenta de Cloudflare |
| `D1_DATABASE_ID` | Variable | Id de la D1 del ambiente (`wrangler d1 create economia-dev`) |
| `BETTER_AUTH_URL` | Variable | URL pública del Worker (portal y `/api`), p. ej. `https://economia-dev.<subdominio>.workers.dev` |
| `MAIL_FROM` | Variable | Remitente de los correos; su dominio, dado de alta en Email Service |
| `WOMPI_API_URL` | Variable | `https://sandbox.wompi.co/v1` o, en producción, `https://production.wompi.co/v1` |
| `LAZEFORE_EVENTS_URL` | Variable | Donde Lazefore recibe los avisos de pago, p. ej. `https://panel.te-invitamos.link/api/payments/events` |
| `CLOUDFLARE_API_TOKEN` | Secreto | Token con Workers Scripts: Edit y D1: Edit en esa cuenta |
| `BETTER_AUTH_SECRET` | Secreto | 32+ caracteres al azar (`openssl rand -base64 32`), distinto por ambiente |
| `WOMPI_PRIVATE_KEY` | Secreto | Llave privada de Wompi (`prv_test_…` o `prv_prod_…`) |
| `WOMPI_EVENTS_SECRET` | Secreto | Secreto de eventos de Wompi (firma del webhook) |
| `LAZEFORE_EVENTS_SECRET` | Secreto | Firma de los avisos de pago; el mismo que `ECONOMIA_EVENTS_SECRET` de Lazefore |

Los secretos se suben con cada versión (`--secrets-file`, archivo temporal
del runner); `wrangler.deploy.json` los declara en `secrets.required`. Se recomienda que `production` pida aprobación
(revisores del ambiente en GitHub).

## Pruebas

- **Scripts (`node --test scripts/`).** Lo que corre en Node, p. ej. la
  configuración de despliegue. `npm run test` corre ambas.
- **HTTP (vitest).** Hablan con el Worker por `worker.fetch` (y los crons
  por `worker.scheduled` con `createScheduledController`)
  (`test/helpers.ts`: `call`, `mailbox`, `signedInAdmin`). El correo es un
  doble del binding `EMAIL` que guarda en memoria. SQL directo solo para lo
  que en la realidad también es SQL (alta de admin, roles) o para sembrar
  estado imposible por HTTP. Cada prueba crea sus datos y usa una IP propia
  (`newIp`) por el rate limit.
  Concurrencia: `atOnce` (`test/concurrency.ts`) hace que dos peticiones
  entren a D1 a la vez; fallo a mitad: un trigger temporal que aborta un
  paso del `batch` (ver `test/charges.test.ts`). Wompi nunca se llama:
  `test/wompi.ts` reemplaza `fetch` por un Wompi simulado y firma eventos
  con el secreto de prueba. Lazefore tampoco: `test/lazefore.ts` recibe
  los avisos en `LAZEFORE_EVENTS_URL=https://lazefore.invalid/…` y
  responde el estado que pida la prueba.
- **Playwright (`e2e/`).** `npm run serve:e2e -w worker` levanta el Worker
  en :8788 con D1 propia en `e2e/.wrangler`. Importar `test` de
  `e2e/tests/helpers.ts` (pone una IP por prueba). `createUser(isAdmin)`
  da de alta por el script y elige la contraseña por el enlace;
  `lastLinkTo(correo)` lee el correo capturado por `wrangler dev` (su
  explorador local) y `runCron(expresión)` dispara un Cron Trigger
  (`/cdn-cgi/local/scheduled`). El SQL de las pruebas va por la API de D1 de ese
  mismo explorador, no por `wrangler d1 execute`: otro proceso sobre el
  SQLite local choca con el Worker (SQLITE_BUSY). Wompi es
  `e2e/fake-wompi.ts` (:8790, lo levanta Playwright): `sendWompiEvent`
  firma un aviso al webhook y `addWompiTransaction` deja una transacción
  que solo la conciliación ve. Lazefore es `e2e/fake-lazefore.ts` (:8791):
  `lazeforeDeliveries(pedido)` lee los avisos recibidos y
  `lazeforeResponds(pedido, estado)` fija su respuesta.
