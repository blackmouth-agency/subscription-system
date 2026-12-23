# Stack tecnológico

Decisión final del stack para el MVP de `specs.md`, `stories.md` y `pending-stories.md`. Versiones consultadas en el registro de npm el 2026-11-19.

Principio: el MVP es una herramienta administrativa con pocos usuarios y casi toda su lógica es sobre datos y dinero, así que la lógica vive en Postgres y el frontend solo muestra y envía datos.

## Frontend (`apps/portal`)

| Pieza | Versión | Estado |
|---|---|---|
| React + React DOM | 19.3.1 | En uso |
| TypeScript | 7.0.2 | En uso |
| Vite | 8.3.8 | En uso |
| `@vitejs/plugin-react` | 6.3.0 | En uso |
| `@supabase/supabase-js` | 2.119 (última: 2.119.2) | En uso |
| `oxlint` | 1.94.0 | En uso |
| `@stylistic/eslint-plugin` | 6.0.1 | En uso; regla `max-len` de 80 caracteres, cargada como JS plugin (alpha) de oxlint |
| `prettier` | 3.10.1 | En uso; `printWidth: 80`, `npm run format` y `format:check` en CI |
| CSS propio (`App.css`, `index.css`) | — | En uso |
| `react-router` | 8.5.2 | Se agrega en la historia 3, solo con rutas en el cliente |
| Tipos de la base (`supabase gen types typescript`) | CLI 3.2.0 | Se agregan con la primera tabla del MVP |
| `react-hook-form` | 7.92.0 | Se agrega con el primer formulario del MVP (historia 2); estado interno de los organismos |
| `@hookform/resolvers` + `zod` | 7.0.8 + 4.6.7 | Junto con `react-hook-form`; validación del formulario |
| Atomic Design (`atoms/`, `molecules/`, `organisms/`, `templates/`, `pages/`) | — | Estructura de `src/`; los datos y los `handleSubmit` viven en las pages |

## Hosting

| Pieza | Versión | Estado |
|---|---|---|
| Cloudflare Workers con assets estáticos (SPA) | — | En uso |
| Wrangler | 4.176.2 | En uso; Worker `economia-dev` y `economia` (portal + API, `apps/worker`) |

## Backend (Supabase)

| Pieza | Versión | Estado |
|---|---|---|
| Postgres | 17 | En uso |
| Supabase Auth | — | En uso: login, registro y recuperación de clave |
| RLS + GRANTs explícitos (`auto_expose_new_tables = false`) | — | En uso; `is_admin()` controla todo lo nuevo (historia 1); `is_manager()` solo los cobros únicos (LACRE-4) |
| Migraciones SQL (`supabase/migrations`) | — | En uso |
| Edge Functions en Deno | 2.x | En uso: `verify-access`, `delete-account` |
| Hono | 4.13.19 | Función `api` con módulos por dominio; se agrega con la historia 2 |
| `@hono/zod-validator` + `zod` | 0.9.1 + 4.6.7 | Primer middleware de cada ruta: valida header, query y body |
| Claves `sb_publishable_…` / `sb_secret_…` | — | En uso; nunca las legacy |
| Triggers de auditoría | — | Historia 8 |
| `pg_cron` | — | Historia 9; hay que habilitarlo en la nube |
| `pg_net` + Vault | — | LACRE-7: la tarea diaria de conciliación llama a la función `api`; la URL y el secreto viven en Vault |
| Vistas (estado "vencida", listado de cobros) | — | Historias 10 y 12 |
| Funciones `plpgsql` por RPC (pago manual, confirmar pago) | — | Historia 11 |

### Reglas del backend

- Cada ruta de `api` compone `validate` (zod) → `authorizeAndPay`/equivalente (consulta de permiso + acción, en `service.ts`) → `respond`. Imports bare por import map.
- Las operaciones con dinero reciben `Idempotency-Key` y la RPC guarda esa clave con restricción `unique`.

- Los montos son `bigint` en COP entero. El reparto se calcula y se congela en SQL al confirmar el pago, nunca en JS.
- El pago se confirma en una sola función `plpgsql`, en una transacción con `select … for update`. El pago manual y el webhook de Wompi la usan las dos.
- Las mensualidades llevan `unique (subscription_id, periodo)` contra duplicados.
- Cada mensualidad se calcula desde la anterior con `+ interval '1 month'`, que cumple MVP-SUS-06 (31 ene. → 28 feb. → 28 mar.).
- "Vencida" no se guarda: se calcula como fecha + días de gracia < `current_date`.

## Pagos y avisos

| Pieza | Estado |
|---|---|
| Wompi | Sandbox probado: enlace, webhook, débito recurrente (`docs/wompi.md`). Enlaces de cobros únicos en uso desde LACRE-5 (`api/shared/wompi.ts`) |
| Webhook de Wompi, con verificación de firma | `POST /api/wompi/events` en la función `api` (LACRE-6, `docs/lazefore.md`): guarda cada evento una vez en `wompi_events` y lo aplica a los cobros únicos; la historia 15 agrega las mensualidades |
| Conciliación con Wompi | `POST /api/wompi/reconcile` (botón «Conciliar ahora» del admin en Cobros) y `POST /api/wompi/reconcile/scheduled` (tarea diaria: `pg_cron` + `pg_net`, URL y secreto en Vault). LACRE-7, `docs/lazefore.md` |
| Enlaces `wa.me` para WhatsApp | Historia 14 |
| Correo transaccional | Pospuesto |

## Pruebas

| Pieza | Versión | Uso |
|---|---|---|
| pgTAP (`npx supabase test db`) | — | Reglas de datos y dinero |
| `deno test` | 2.x | Edge Functions |
| `pg` + `@types/pg` | 8.23.1 | Solo en `e2e/`: conexión directa con `DB_URL` para lo que la API no puede hacer (dar el rol de admin) |
| Playwright (`@playwright/test`) | 1.65.1 | End-to-end, en `e2e/` |

## Herramientas

| Pieza | Versión |
|---|---|
| Node | 24 |
| npm workspaces (`apps/*`, `e2e`) | — |
| Supabase CLI | 3.2.0 |
| Deno | 2.x |
| Git + GitHub (`blackmouth-agency`) | — |
| Conventional Commits en español con `/sncommit` | — |

## CI/CD (GitHub Actions)

| Workflow | Cuándo corre | Qué hace |
|---|---|---|
| `ci.yml` | En cada PR, y lo reutilizan los despliegues | Sin Docker ni Supabase: lint y build del portal; lint, tipos y pruebas del Worker (workerd + D1 local); `wrangler deploy --dry-run`; Playwright contra el Worker local |
| `deploy.yml` | Push a `main` | Repite el CI y despliega en `development` |
| `production.yml` | A mano, desde `main` | Repite el CI y despliega el último commit de `main` en `production` |
| `deploy-env.yml` | Lo llaman los despliegues y la reversión | Migraciones D1 remotas y `wrangler deploy` del Worker `economia-dev`/`economia` |
| `rollback.yml` | A mano | Vuelve a desplegar un commit de `main`, sin migraciones |

### Reglas del CI/CD

- Variables y secretos de cada ambiente: «Despliegue» en `apps/worker/README.md`. Nunca en el repo.
- La reversión no deshace migraciones, así que cada migración debe funcionar también con el código anterior: primero se agregan columnas o tablas, y se borran en un despliegue posterior.

## Descartado

| Opción | Motivo |
|---|---|
| ORM (Prisma, Drizzle) o backend en Node | Las migraciones SQL, RLS y RPC ya cubren ese papel |
| Next.js o SSR | No hay SEO ni páginas públicas |
| Redux, Zustand o TanStack Query | `supabase-js` directo alcanza para un panel con un administrador |
| Librería de componentes o Tailwind | Tablas y formularios nativos con el CSS actual; se reevalúa si la UI lo pide |
| API de WhatsApp | Un enlace `wa.me` cubre el aviso de cobro |
