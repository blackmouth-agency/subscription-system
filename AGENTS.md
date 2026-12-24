# subscription-system
- When reporting information to me, be extremely concise and sacrifice grammar for the sake of concision.

## Comunicación

- Responder en español, conciso. Distinguir hechos, propuestas y
  limitaciones.
- Planes: listas y frases cortas; terminar con las preguntas sin resolver.
- Si una integración no está disponible, decirlo; no simular operaciones
  remotas.
- Trabajo en segundo plano (subagentes, tareas largas): lanzarlo, reportar
  qué corre y devolver el control; revisar su estado cuando el usuario lo
  pida.

## Reglas del equipo

- GitHub es la fuente de verdad de las historias (Issues del repo de cada
  sistema), del código, los PRs y la CI, vía `gh`. Infisical para la
  configuración LOCAL. Plane está archivado (histórico).
- Commits: Conventional Commits en español (skill `sncommit`), atómicos y en
  el orden en que se revisan.
- Ante contradicciones, decisiones de producto o cambios de stack, servicios,
  costos o arquitectura, preguntar antes de actuar.
- Antes de tocar servicios externos, identificar proyecto, ambiente y alcance.
  Infraestructura real u operaciones destructivas requieren confirmación.
- No mostrar, registrar ni commitear secretos. Producción la gestiona el
  usuario.
- Merge solo por instrucción explícita del usuario. El cuerpo de los PRs
  sigue la skill `pr`, sin notas ni guías de revisión. Para revisar, el
  usuario divide el PR con la skill `stack-pr`.
- Antes de agregar código, buscar utilidades y patrones existentes y
  reutilizarlos si su semántica coincide.

## Pruebas
- Worker: `npm run test -w worker` (vitest en workerd con D1 local y `node --test scripts/`); tipos y lint con `npm run check -w worker` y `npm run lint -w worker`.
- End-to-end: `npx playwright test` desde `e2e/` (compila el portal y levanta el Worker con D1 local). Si otra copia del repo puede correrlo a la vez: `flock /tmp/subscription-system-e2e.lock npx playwright test`.
- Cada prueba crea sus propios datos y no depende del orden ni de otras pruebas. Wompi y Lazefore siempre simulados (`apps/worker/test/`, `e2e/fake-*.ts`).
- Cada flujo de dinero lleva pruebas de reintento, concurrencia y fallo a mitad (patrones en «Pruebas» de `apps/worker/README.md`).

## Cloudflare (Worker y D1)
- Un Worker (`apps/worker`) sirve el portal y la API en el mismo origen; D1 es la base. Convenciones, despliegue, variables y secretos: `apps/worker/README.md`.
- Migraciones en `apps/worker/migrations/NNNN_*.sql`; nunca se edita una ya aplicada, y cada una funciona también con el código anterior (la reversión no deshace migraciones).
- Sin RLS: toda ruta del negocio monta `requireRole`; la excepción es el webhook de Wompi (`POST /api/wompi/events`), que autoriza la firma. Los roles (`admins`), las claves de API (`api_keys`) y `charge_redirect_origins` se asignan solo por SQL.
- Fechas de Bogotá en TS (`src/shared/dates.ts`), nunca `date('now')` de SQLite (UTC).
- Ambientes `development` (`economia-dev`) y `production` (`economia`); solo se despliega desde `main` por GitHub Actions. Los comandos remotos de wrangler usan `--remote --config wrangler.deploy.json`.

## Backend (Hono en el Worker)
- `apps/worker/src/index.ts` con `basePath("/api")`; un módulo por dominio en `src/modules/<domain>/` con `routes.ts`, `schemas.ts` y `service.ts`.
- Código, variables, tablas y columnas en inglés; solo lo que ve el cliente (mensajes de `HTTPException`) va en español.
- Cada ruta compone middlewares en este orden y nada más:
  1. `zValidator` con zod para header, query y body.
  2. `requireRole(...)`: 401 sin sesión ni clave, 403 sin el rol.
  3. Un middleware de `service.ts` que ejecuta la acción y deja el resultado en `c.var`.
  4. `respond`: arma la respuesta desde `c.var`.
- Los errores se lanzan como `HTTPException`; `app.onError` en `index.ts` los formatea como `{ message }`.
- Dinero: ADR 0001 (`docs/adr/0001-d1-y-logica-del-dinero-en-el-worker.md`). Las lecturas van antes; la escritura es un solo `batch` con condiciones de estado en las sentencias y `unique` para la idempotencia. Las operaciones con dinero reciben `Idempotency-Key` (uuid) con restricción `unique`: repetir devuelve el resultado original.
- Tareas periódicas con Cron Triggers (`triggers.crons` en `wrangler.jsonc`, `scheduled` en `src/index.ts`).
- Ejemplo de registro (`src/modules/payments/routes.ts`):
  ```ts
  payments.post("/:id/payments", zValidator("header", idempotencyHeader),
    zValidator("json", createPayment), requireRole("admin"), service.pay,
    ...factory.createHandlers((c) => c.json(c.var.payment, 201)));
  ```

## Frontend (Atomic Design)
- Carpetas en `apps/portal/src/`: `atoms/`, `molecules/`, `organisms/`, `templates/`, `pages/`.
- Los átomos de formulario, botón, diálogo, tabla, etc. son de shadcn/ui con Radix en `apps/portal/src/components/ui/` (añadir con `npx shadcn@latest add`, desde `apps/portal`); los tokens y reglas están en `docs/design/SISTEMA.md`. Los átomos propios, moléculas, organismos y templates de las pantallas nuevas viven en `src/design/`.
- Las pantallas de lista (alineación con la barra lateral, totales arriba, filas ajustadas, pie) siguen «Pantallas de lista» de `docs/design/SISTEMA.md`; Cobros es la referencia.
- Átomos: elementos primitivos (`input`, `label`, `span`, `div`, `button`). Sin lógica ni estado de negocio.
- Moléculas: 2 o 3 átomos (no es regla dura) con un solo propósito. Ej.: `FormField` = `label` + `input` + mensaje de error.
- Organismos: formularios, tarjetas, tablas. Pueden contener otros organismos y gestionar estado interno (ej. React Hook Form para el estado del formulario).
- Templates: solo componen organismos y definen dónde va cada uno. Sin datos ni lógica.
- Pages: importan un template y contienen la lógica de datos (qué se trae del backend y qué se envía). Los `handleSubmit` (y demás callbacks) se crean en la page y se pasan por props hasta el organismo.
- Un organismo no llama al backend (`src/api.ts`, `src/auth.ts`); solo recibe datos y callbacks por props.
- Código en inglés; solo el texto visible al usuario va en español.
- Líneas de máximo 80 caracteres, comentarios y textos incluidos (`npm run lint -w portal`, regla `@stylistic/max-len`). Formato con Prettier: `npm run format -w portal`.

## Historias del MVP
- `docs/stories.md` lista las historias en orden; se implementa una a la vez, sin saltarse ninguna. Las que faltan (15 a 23) están en `docs/pending-stories.md`; antes de la 15 van LACRE-1 (cobros únicos de Lacre, ya hecha; histórico en Plane) y #50 (Cliente, Servicios y Socio en los cobros únicos; antes LACRE-10), definidas como issues. Se apoya en `docs/specs.md` y `docs/qa.md`: las marcadas con ⚠ dependen de una pregunta abierta de `qa.md`.

## Commits
- Conventional Commits en español, con `/sncommit`.
- Una rama por historia: se crea al empezarla, los commits van ahí y al terminarla se abre un PR a `main`.
- Commit, push y PR solo cuando se indiquen. Nunca force push a `main`.
- Sin línea `Co-Authored-By` de Claude en los commits.

## Agent skills

### Issue tracker

GitHub Issues de este repo, vía `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Las cinco labels canónicas por defecto (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` en la raíz. See `docs/agents/domain.md`.
