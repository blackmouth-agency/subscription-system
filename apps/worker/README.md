# Worker de Economía

Un solo Worker (Hono + D1 + Better Auth) que sirve el portal
(`apps/portal/dist`) y la API (`/api/*`) en el mismo origen. Reemplaza a
`supabase/` (se retira en #81). Decisiones: `docs/adr/0001-*`.

```sh
npm run test  -w worker   # vitest en workerd con D1 local
npm run check -w worker   # tipos (genera worker-configuration.d.ts)
npm run dev   -w worker   # API + portal compilado en :8787
npm run dev   -w portal   # Vite en :5173; /api va al :8787
npx playwright test       # desde e2e/ (compila el portal y levanta el Worker)
```

Para `npm run dev` local hace falta `apps/worker/.dev.vars` (no se versiona)
con `BETTER_AUTH_SECRET=<32+ caracteres>` y
`TRUSTED_ORIGINS=http://localhost:5173` (Vite), y las migraciones aplicadas:
`npm run db:migrate -w worker -- --local`.

## Convenciones

**Estructura.**

```
src/index.ts            app Hono (basePath /api), rutas de auth y onError
src/auth.ts             Better Auth por petición (bindings en env)
src/env.ts              Bindings
src/shared/             roles (requireRole), crud del catálogo, zod común
src/modules/<dominio>/  routes.ts, schemas.ts (zod), service.ts
migrations/NNNN_*.sql   D1, en orden; nunca se edita una ya aplicada
scripts/                Node (alta de admin, config. de despliegue)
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
entrada en `roleTables` (`src/shared/roles.ts`).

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
(`src/modules/subscriptions/installments.ts`). Fechas de Bogotá en TS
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

## Despliegue

GitHub Actions (`.github/workflows/`), sin Docker ni Supabase:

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
| `CLOUDFLARE_API_TOKEN` | Secreto | Token con Workers Scripts: Edit y D1: Edit en esa cuenta |
| `BETTER_AUTH_SECRET` | Secreto | 32+ caracteres al azar (`openssl rand -base64 32`), distinto por ambiente |

`BETTER_AUTH_SECRET` se sube con cada versión (`--secrets-file`, archivo
temporal del runner); `wrangler.deploy.json` lo declara en
`secrets.required`. Se recomienda que `production` pida aprobación
(revisores del ambiente en GitHub). Las variables de Supabase de esos
ambientes sobran tras el corte (#81).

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
- **Playwright (`e2e/`).** `npm run serve:e2e -w worker` levanta el Worker
  en :8788 con D1 propia en `e2e/.wrangler`. Importar `test` de
  `e2e/tests/helpers.ts` (pone una IP por prueba). `createUser(isAdmin)`
  da de alta por el script y elige la contraseña por el enlace;
  `lastLinkTo(correo)` lee el correo capturado por `wrangler dev` (su
  explorador local) y `runCron(expresión)` dispara un Cron Trigger
  (`/cdn-cgi/local/scheduled`). El SQL de las pruebas va por la API de D1 de ese
  mismo explorador, no por `wrangler d1 execute`: otro proceso sobre el
  SQLite local choca con el Worker (SQLITE_BUSY). Las specs de Supabase sin portar están en
  `testIgnore` de `e2e/playwright.config.ts`: cada ticket activa las suyas.
