# Stack tecnológico

Stack del MVP de `specs.md`, `stories.md` y `pending-stories.md`. Economía corre
entera en Cloudflare: un Worker (Hono + D1 + Better Auth) que sirve el portal y
la API en el mismo origen. Hasta el corte (#81) corría en Supabase (Postgres,
RLS, RPC `plpgsql`, Edge Functions, Auth y `pg_cron`); el porqué del cambio
está en `docs/d1-remoto.md` y en la ADR 0001. Versiones del `package-lock.json`
al cierre del puerto (2026-12).

Principio: el MVP es una herramienta administrativa con pocos usuarios y casi
toda su lógica es sobre datos y dinero. La lógica vive en el Worker, cerca de
D1; el portal solo muestra y envía datos.

## Frontend (`apps/portal`)

| Pieza | Versión | Uso |
|---|---|---|
| React + React DOM | 19.3.1 | Portal admin (SPA) |
| TypeScript | 7.0.2 | |
| Vite + `@vitejs/plugin-react` | 8.3.8 | Build; en local, `/api` va por proxy al Worker |
| `axios` | 1.21.1 | Llamadas a `/api` en el mismo origen (`src/api.ts`, `src/auth.ts`) |
| Tailwind + shadcn/ui (Radix) | 4.3.5 | Átomos de `src/components/ui/`; tokens en `docs/design/SISTEMA.md` |
| `react-hook-form` | 7.92.0 | Estado interno de los formularios (organismos) |
| `oxlint` + `@stylistic/eslint-plugin` | 1.94.0 + 6.0.1 | `max-len` de 80 caracteres |
| `prettier` | 3.10.1 | `printWidth: 80`, `format:check` en CI |
| Atomic Design (`atoms/` … `pages/`) | — | Los datos y los `handleSubmit` viven en las pages |

## Backend (`apps/worker`)

| Pieza | Versión | Uso |
|---|---|---|
| Cloudflare Workers (plan Paid) | — | Worker `economia-dev` / `economia`: portal (assets, SPA) + `/api/*` |
| Wrangler | 4.176.2 | Local (`wrangler dev`), migraciones D1 y despliegue |
| D1 | — | Base `economia-dev` / `economia`; migraciones en `apps/worker/migrations` |
| Hono | 4.13.28 | `basePath("/api")`, un módulo por dominio |
| `@hono/zod-validator` + `zod` | 0.9.1 + 4.6.7 | Primer middleware de cada ruta |
| Better Auth | 1.7.31 | Solo admins: inicio y cierre de sesión, recuperación y cambio de clave (cookie, mismo origen). Sin registro público |
| Cloudflare Email Service (binding `EMAIL`) | — | Correos de recuperación de clave |
| Cron Triggers | — | Mensualidades (00:00 Bogotá), conciliación con Wompi (01:00) y avisos a Lazefore (cada minuto) |
| Claves de API (`api_keys`) | — | Lazefore crea Cobros únicos con `x-api-key`, 60/min |

### Reglas del backend

- Detalle en `apps/worker/README.md` y `AGENTS.md` («Backend»).
- Cada ruta compone `zValidator` → `requireRole` → servicio → respuesta. Sin
  RLS: los permisos se prueban por ruta.
- Dinero (ADR 0001): lecturas antes; la escritura en un solo `batch` con
  condiciones de estado y `unique`. Las operaciones con dinero reciben
  `Idempotency-Key`.
- Los montos son enteros en COP. El Reparto se calcula en el Worker y se
  congela al registrar el pago, en el mismo `batch`.
- Las mensualidades llevan `unique (subscription_id, due_date)` contra
  duplicados; cada una sale de la anterior con el recorte de fin de mes
  (31 ene. → 28 feb. → 28 mar., MVP-SUS-06).
- «Vencida» no se guarda: se calcula como fecha + días de gracia < hoy
  (Bogotá).

## Pagos y avisos

| Pieza | Estado |
|---|---|
| Wompi | Enlaces de pago de los Cobros únicos (`src/shared/wompi.ts`); sandbox probado en `docs/wompi.md` |
| Webhook de Wompi | `POST /api/wompi/events`, firma verificada; cada transacción se registra una vez |
| Conciliación con Wompi | «Conciliar ahora» (`POST /api/wompi/reconcile`) y Cron Trigger diario |
| Aviso de pago a Lazefore | Cron Trigger cada minuto; firmado, con reintentos (`docs/lazefore.md`) |
| Enlaces `wa.me` para WhatsApp | Aviso de cobro (historia 14) |
| Correo transaccional a Clientes | Pospuesto (historia 21) |

## Pruebas

| Pieza | Versión | Uso |
|---|---|---|
| vitest + `@cloudflare/vitest-plugin` | 4.1.12 + 1.13.2 | HTTP contra el Worker en workerd con D1 local; reintento, concurrencia y fallo a mitad en los flujos de dinero |
| `node --test` | — | Scripts de Node del Worker (configuración de despliegue) |
| Playwright (`@playwright/test`) | 1.65.1 | End-to-end en `e2e/`, contra el Worker local con Wompi y Lazefore simulados |

## Herramientas

| Pieza | Versión |
|---|---|
| Node | 24 |
| npm workspaces (`apps/*`, `e2e`) | — |
| Git + GitHub (`blackmouth-agency`) | — |
| Conventional Commits en español con `/sncommit` | — |

## CI/CD (GitHub Actions)

| Workflow | Cuándo corre | Qué hace |
|---|---|---|
| `ci.yml` | En cada PR, y lo reutilizan los despliegues | Lint y build del portal; lint, tipos y pruebas del Worker (workerd + D1 local); `wrangler deploy --dry-run`; Playwright contra el Worker local |
| `deploy.yml` | Push a `main` | Repite el CI y despliega en `development` |
| `production.yml` | A mano, desde `main` | Repite el CI y despliega el último commit de `main` en `production` |
| `deploy-env.yml` | Lo llaman los despliegues y la reversión | Migraciones D1 remotas y `wrangler deploy` del Worker `economia-dev`/`economia` |
| `rollback.yml` | A mano | Vuelve a desplegar un commit de `main`, sin migraciones |

### Reglas del CI/CD

- Variables y secretos de cada ambiente: «Despliegue» en `apps/worker/README.md`. Nunca en el repo.
- La reversión no deshace migraciones, así que cada migración debe funcionar también con el código anterior: primero se agregan columnas o tablas, y se borran en un despliegue posterior.
- Pasos del corte a Workers (una sola vez): `docs/corte.md`.

## Descartado

| Opción | Motivo |
|---|---|
| Supabase (Postgres, RLS, Edge Functions, Auth) | Reemplazado por Workers + D1 + Better Auth (#72, ADR 0001) |
| Postgres fuera de Supabase vía Hyperdrive | Otro proveedor y costo; D1 cumple (ADR 0001) |
| Proveedor de auth gestionado (Clerk, Auth0) | Lock-in y usuarios fuera de la base; Better Auth cubre solo admins |
| ORM (Prisma, Drizzle) | SQL directo con D1 y migraciones SQL alcanzan |
| Next.js o SSR | No hay SEO ni páginas públicas |
| Redux, Zustand o TanStack Query | `axios` directo alcanza para un panel con un administrador |
| API de WhatsApp | Un enlace `wa.me` cubre el aviso de cobro |
