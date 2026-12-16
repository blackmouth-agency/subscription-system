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
  configuración LOCAL. Plane está en migración a Issues: solo lectura.
- Commits: Conventional Commits en español (skill `sncommit`), atómicos y en
  el orden en que se revisan.
- Ante contradicciones, decisiones de producto o cambios de stack, servicios,
  costos o arquitectura, preguntar antes de actuar.
- Antes de tocar servicios externos, identificar proyecto, ambiente y alcance.
  Infraestructura real u operaciones destructivas requieren confirmación.
- No mostrar, registrar ni commitear secretos. Producción la gestiona el
  usuario.
- La revisión de un agente no reemplaza la aprobación humana; no hacer merge
  sin ella.
- Antes de agregar código, buscar utilidades y patrones existentes y
  reutilizarlos si su semántica coincide.
- Supabase local: una instancia por repo, compartida. Las tareas que la usan
  (pruebas de base de datos o de API, `db reset`) van en serie, nunca en
  agentes paralelos.

## Pruebas
- Supabase local: `npx supabase start`, luego `npx supabase status -o env > supabase/.env.test`.
- Base de datos: `npx supabase test db`.
- Funciones: `deno test --config supabase/functions/deno.json --allow-net --allow-env --env-file=supabase/.env.test supabase/functions/tests/`.
- End-to-end: `npx playwright test` desde `e2e/`.
- Cada prueba crea sus propios datos y no depende del orden ni de otras pruebas.

## Supabase
- Solo las claves nuevas (`sb_publishable_…`, `sb_secret_…`); nunca las legacy (anon, service_role).
- Toda tabla nueva lleva RLS y GRANTs explícitos: `auto_expose_new_tables = false`, igual que en la nube.
- Las policies de las tablas del negocio usan `(select public.is_admin())` en `using` y `with check`. El rol vive en `public.admins` y solo se asigna por SQL.
- La CLI 3 apunta a local por defecto: los comandos remotos usan `--remote=<ref>` y `--yes`.
- En Windows, el edge runtime usa `policy = "oneshot"`; una función nueva requiere `npx supabase stop` y `start`.

## Backend (Hono en Edge Functions)
- Una sola función `supabase/functions/api` con `basePath("/api")`; un módulo por dominio en `modules/<domain>/` con `routes.ts`, `schemas.ts` y `service.ts`.
- Imports bare vía import map (`supabase/functions/api/deno.json`); nunca URLs `jsr:`/`npm:` en el código.
- Código, variables, tablas y RPC en inglés; solo lo que ve el cliente (mensajes de `HTTPException`, `raise exception` en SQL) va en español.
- Cada ruta compone middlewares en este orden y nada más:
  1. `validate`: `zValidator` con zod para header, query y body.
  2. `authorize` + `execute`: una función de `service.ts` que consulta si el usuario puede (cliente Supabase con su JWT, `is_admin()`, RLS) y ejecuta la acción.
  3. `respond`: arma la respuesta desde `c.var`.
- Los errores se lanzan como `HTTPException`; `app.onError` en `index.ts` los formatea.
- Dinero: la lógica va en una RPC `plpgsql` (transacción, `select … for update`), nunca en JS. Las operaciones con dinero reciben `Idempotency-Key` (uuid) y la RPC tiene restricción `unique` sobre esa clave: repetir devuelve el resultado original.
- Ejemplo de registro:
  ```ts
  payments.post("/manual", ...validate, authorizeAndPay, respond);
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
- Un organismo no llama al backend ni a `supabase-js`; solo recibe datos y callbacks por props.
- Código en inglés; solo el texto visible al usuario va en español.
- Líneas de máximo 80 caracteres, comentarios y textos incluidos (`npm run lint -w portal`, regla `@stylistic/max-len`). Formato con Prettier: `npm run format -w portal`.

## Historias del MVP
- `docs/stories.md` lista las historias en orden; se implementa una a la vez, sin saltarse ninguna. Las que faltan (15 a 23) están en `docs/pending-stories.md`; antes de la 15 van LACRE-1 (cobros únicos de Lacre) y LACRE-10 (Cliente, Servicios y Socio en los cobros únicos), definidas solo en Plane. Se apoya en `docs/specs.md` y `docs/qa.md`: las marcadas con ⚠ dependen de una pregunta abierta de `qa.md`.

## Commits
- Conventional Commits en español, con `/sncommit`.
- Una rama por historia: se crea al empezarla, los commits van ahí y al terminarla se abre un PR a `main`.
- Commit, push y PR solo cuando se indiquen. Nunca force push a `main`.
- Sin línea `Co-Authored-By` de Claude en los commits.

## Agent skills

### Issue tracker

Work items en Plane, proyecto LACRE, vía el MCP `mcp__plane`. See `docs/agents/issue-tracker.md`.

### Triage labels

Las cinco labels canónicas por defecto (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` en la raíz. See `docs/agents/domain.md`.
