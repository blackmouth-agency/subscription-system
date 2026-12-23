# Corte de Economía a Cloudflare Workers (#81)

Checklist para pasar Economía de Supabase al Worker con D1, en orden. Lo hace
una persona con acceso a la cuenta de Cloudflare de Black Mouth, al repo de
GitHub (ambientes `development` y `production`), a los paneles de Wompi
(sandbox y producción), al proyecto de Supabase y al Worker `lazefore-panel`.

Nada de lo desplegado en Supabase se migra: D1 empieza vacía (#72). No hay
pausa de escrituras ni plan de vuelta atrás; solo hay que comprobar que en
Wompi no queden enlaces activos ni pagos pendientes (paso 10).

Marca cada paso cuando su «Verificar» dé lo esperado. Los comandos de
`wrangler` y `npm` se corren desde la raíz del repo (con `npm ci` hecho) o
desde `apps/worker`, según se indique.

## Valores a mano

Ve anotando estos valores. Los secretos van solo en GitHub o en Cloudflare,
nunca en el repo ni en el chat.

| Valor | Sale de |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Paso 1 (dashboard, cuenta de Black Mouth) |
| Subdominio `workers.dev` | Paso 1 (Workers & Pages → «Subdomain») |
| `D1_DATABASE_ID` de `economia-dev` y de `economia` | Paso 2 |
| `CLOUDFLARE_API_TOKEN` | Paso 3 |
| `WOMPI_PRIVATE_KEY`, `WOMPI_EVENTS_SECRET` (sandbox y producción) | Panel de Wompi de cada cuenta → Desarrolladores |
| `ECONOMIA_EVENTS_SECRET` actual de Lazefore | Si ya existe en `lazefore-panel`, se reutiliza como `LAZEFORE_EVENTS_SECRET` de producción |
| Clave de API de Lazefore | Paso 7 (se muestra una sola vez) |

## Comandos remotos contra una D1

Los pasos 6 a 9 escriben en la D1 de un ambiente desde tu máquina. Antes,
genera la configuración de ese ambiente (no se versiona):

```sh
cd apps/worker
export CLOUDFLARE_ACCOUNT_ID=<id de la cuenta>
export CLOUDFLARE_API_TOKEN=<token del paso 3>
export D1_DATABASE_ID=<id de economia o economia-dev>
export BETTER_AUTH_URL=https://economia.<subdominio>.workers.dev
export MAIL_FROM=<remitente>
export WOMPI_API_URL=https://production.wompi.co/v1
export LAZEFORE_EVENTS_URL=https://panel.te-invitamos.link/api/payments/events
npm run deploy:config -- production   # o development
```

Con eso, `--remote --config wrangler.deploy.json` apunta a esa D1:
`npx wrangler d1 execute DB --remote --config wrangler.deploy.json --command "…"`.
Vuelve a generarla al cambiar de ambiente y revisa `name` y `database_id` en
`wrangler.deploy.json` antes de escribir.

## 1. Workers Paid

Better Auth necesita más de los 10 ms de CPU del plan Free, y Email Service
solo envía a cualquier destinatario con el plan Paid.

- [ ] Cuenta de Black Mouth → Workers & Pages → Plans → «Workers Paid»
  (US$5/mes).
- [ ] Anota el Account ID y el subdominio `workers.dev` de la cuenta.

Verificar: Workers & Pages → Plans muestra «Workers Paid» como plan actual.

## 2. D1 `economia-dev` y `economia`

```sh
npx wrangler login   # o CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID
npx wrangler d1 create economia-dev --location enam
npx wrangler d1 create economia --location enam
```

`enam` es la región del ensayo (#68). Anota el `database_id` de cada una.
Las tablas las crean las migraciones del primer despliegue (paso 5).

Verificar: `npx wrangler d1 list` muestra `economia-dev` y `economia` con
esos ids.

## 3. Variables y secretos por ambiente de GitHub

Primero, el token de Cloudflare: My Profile → API Tokens → Create Custom
Token, con permisos de cuenta **Workers Scripts: Edit** y **D1: Edit** sobre
la cuenta de Black Mouth. Si el primer despliegue (paso 5) falla por el
binding de correo, agrégale **Email Sending: Edit**.

Luego, en GitHub → Settings → Environments, cada ambiente define exactamente
lo que leen `.github/workflows/deploy-env.yml` y
`apps/worker/scripts/deploy-config.ts`. Si falta uno, el despliegue se
detiene en «Revisar las variables y secretos del ambiente».

Variables (`gh variable set <nombre> --env <ambiente> --body "<valor>"`):

| Nombre | `development` | `production` |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cuenta de Black Mouth | La misma |
| `D1_DATABASE_ID` | Id de `economia-dev` | Id de `economia` |
| `BETTER_AUTH_URL` | `https://economia-dev.<subdominio>.workers.dev` | `https://economia.<subdominio>.workers.dev` |
| `MAIL_FROM` | Remitente del dominio del paso 4, p. ej. `no-responder@<dominio>` | El mismo u otro del mismo dominio |
| `WOMPI_API_URL` | `https://sandbox.wompi.co/v1` | `https://production.wompi.co/v1` |
| `LAZEFORE_EVENTS_URL` | `https://lazefore.invalid/api/payments/events`, salvo que exista un Lazefore de desarrollo | `https://panel.te-invitamos.link/api/payments/events` |

Secretos (`gh secret set <nombre> --env <ambiente>`, pide el valor):

| Nombre | `development` | `production` |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Token de arriba | El mismo |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` | Otro distinto |
| `WOMPI_PRIVATE_KEY` | `prv_test_…` (sandbox) | `prv_prod_…` |
| `WOMPI_EVENTS_SECRET` | Secreto de eventos del sandbox | Secreto de eventos de producción |
| `LAZEFORE_EVENTS_SECRET` | `openssl rand -hex 32` | El mismo valor que `ECONOMIA_EVENTS_SECRET` de `lazefore-panel` (o uno nuevo, que también se pone allí en el paso 12) |

Si `CLOUDFLARE_ACCOUNT_ID` y `CLOUDFLARE_API_TOKEN` ya existían (despliegue
del portal en Supabase), revisa que sean de la cuenta de Black Mouth. Las de
Supabase se borran en el paso 13.

- [ ] En `production`: «Required reviewers» y «Deployment branches: main»
  (recomendado: `production.yml` espera esa aprobación).

Verificar: `gh variable list --env development`,
`gh variable list --env production`, `gh secret list --env development` y
`gh secret list --env production` muestran las 6 variables y los 5 secretos
de cada tabla. Para el token:
`CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<id> npx wrangler d1 list`
lista las dos bases.

## 4. Email Service

Los correos de recuperación de contraseña salen por el binding `EMAIL` con el
remitente `MAIL_FROM`. Su dominio tiene que usar el DNS de Cloudflare.

- [ ] Cuenta de Black Mouth → Compute → Email Service → Email Sending →
  «Onboard Domain» → el dominio de `MAIL_FROM`. Cloudflare agrega los
  registros MX y SPF en `cf-bounce.<dominio>`, el DKIM y, si no había, el
  DMARC.

Verificar: el dominio aparece en Email Sending como verificado. El envío real
se comprueba en el paso 6.

## 5. Primer despliegue

El código de este puerto vive en `integration/puerto`; `main` sigue con
Supabase hasta este paso.

- [ ] PR de `integration/puerto` a `main`; el CI (`ci.yml`) en verde.
- [ ] Merge. «Despliegue a desarrollo» (`deploy.yml`) corre el CI, aplica las
  migraciones de D1 y despliega `economia-dev`.
- [ ] Actions → «Despliegue a producción» (`production.yml`) → Run workflow
  desde `main` → aprobar. Despliega `economia` con sus migraciones.

Verificar, en cada ambiente (`URL` = su `BETTER_AUTH_URL`):

- El workflow terminó en verde, también el paso «Revisar las variables».
- `curl -s -o /dev/null -w '%{http_code}\n' $URL/api/me` → `401`.
- `$URL` en el navegador muestra el inicio de sesión del portal.
- Con la configuración del ambiente («Comandos remotos»):
  `npx wrangler d1 migrations list DB --remote --config wrangler.deploy.json`
  no deja migraciones pendientes.
- Dashboard → el Worker → Settings → Triggers: los Cron `0 5 * * *`,
  `0 6 * * *` y `* * * * *`.

## 6. Alta del admin

Por ambiente, con su configuración («Comandos remotos»), desde la raíz:

```sh
npm run admin:create -w worker -- <correo> "<nombre>" --remote --config wrangler.deploy.json
```

Crea el usuario con el correo confirmado y el rol, sin contraseña.

- [ ] En `$URL`, «¿Olvidaste tu contraseña?» con ese correo → llega el
  correo → elegir la contraseña → iniciar sesión.

Verificar: tras iniciar sesión se ve el área de administración (no «Sin
acceso»). Por SQL:
`select u.email from admins a join "user" u on u.id = a.user_id;` devuelve
el correo. Si el correo no llega, revisa el paso 4 y los logs del Worker
(`npx wrangler tail --config wrangler.deploy.json`).

## 7. Clave de API de Lazefore

En producción (y en desarrollo solo si se va a probar ahí):

```sh
npm run api-key:create -w worker -- lazefore --remote --config wrangler.deploy.json
```

- [ ] Guarda la clave que imprime (no se vuelve a mostrar): va al secreto
  `ECONOMIA_API_KEY` de `lazefore-panel` en el paso 12.

Verificar, con `KEY` = la clave:

- `curl -s -H "x-api-key: $KEY" $URL/api/charges/00000000-0000-4000-8000-000000000000`
  → `{"message":"Cobro no encontrado"}` (404: la clave vale).
- Con otra clave cualquiera → 401 «Clave de API inválida.».

## 8. `charge_redirect_origins`

Sin el origen del panel, Economía rechaza la `redirect_url` de Lazefore (400)
y su reserva responde 502. En producción:

```sh
npx wrangler d1 execute DB --remote --config wrangler.deploy.json --command \
  "insert into charge_redirect_origins (source, origin) values ('lazefore', 'https://panel.te-invitamos.link')"
```

Sin barra final, host en minúsculas y sin puerto por defecto.

Verificar: `select * from charge_redirect_origins;` (mismo comando) devuelve
esa fila.

## 9. `LAZEFORE_EVENTS_*`

Ya están en los ambientes de GitHub (paso 3), porque el despliegue los exige.
Aquí se comprueba que coincidan con Lazefore:

- [ ] `LAZEFORE_EVENTS_URL` de `production` =
  `<LAZEFORE_PANEL_URL>/api/payments/events`.
- [ ] `LAZEFORE_EVENTS_SECRET` de `production` = `ECONOMIA_EVENTS_SECRET` de
  `lazefore-panel` (si son distintos, se pone el de Economía en Lazefore en el
  paso 12).
- [ ] Si cambiaste un valor después del paso 5, vuelve a correr
  «Despliegue a producción»: los secretos viajan con cada versión.

Verificar: `npx wrangler tail --config wrangler.deploy.json` durante un par
de minutos no muestra «Falta LAZEFORE_EVENTS_URL o LAZEFORE_EVENTS_SECRET».
La entrega real se ve en el paso 12.

## 10. Wompi: sin enlaces activos ni pagos pendientes

Va antes de cambiar la URL de eventos (paso 11): un pago sobre un enlace
creado en Supabase que llegue al Worker queda guardado sin destino y no paga
nada en ningún lado.

- [ ] Panel de Wompi de producción → Links de pago: ninguno activo. Si hay,
  desactívalo o espera a que venza (los de cobros únicos duran 2 h).
- [ ] Panel de Wompi de producción → Transacciones: ninguna en «Pendiente».
- [ ] En Supabase (SQL Editor, solo lectura):
  ```sql
  select id, charge_id, status, expires_at from charge_links
  where status in ('creating', 'active') and expires_at > now();
  select id, attempts, last_error from charge_notifications
  where delivered_at is null and failed_at is null;
  ```
  Las dos vacías. Un aviso pendiente se deja entregar (el cron de Supabase
  sigue hasta el paso 13) o se resuelve a mano con Lazefore.
- [ ] Lo mismo en el sandbox si se usa en desarrollo (opcional: nada de ahí
  es real).

Verificar: las dos consultas sin filas y el panel de Wompi sin enlaces
activos ni transacciones pendientes.

## 11. URL de eventos en el panel de Wompi, por ambiente

- [ ] Wompi sandbox → Desarrolladores → URL de eventos:
  `https://economia-dev.<subdominio>.workers.dev/api/wompi/events`.
- [ ] Wompi producción → Desarrolladores → URL de eventos:
  `https://economia.<subdominio>.workers.dev/api/wompi/events`.
- [ ] El secreto de eventos de cada pantalla es el `WOMPI_EVENTS_SECRET` de
  su ambiente (paso 3).

Verificar:

- Ruta viva y secreto configurado (un evento con firma inválida no guarda
  nada):
  ```sh
  curl -s -X POST $URL/api/wompi/events -H 'content-type: application/json' \
    -d '{"event":"transaction.updated","data":{"transaction":{"id":"corte","status":"APPROVED","amount_in_cents":150000,"currency":"COP"}},"signature":{"properties":["transaction.id"],"checksum":"00"},"timestamp":1}'
  ```
  → 401. Un 500 significa que falta `WOMPI_EVENTS_SECRET`.
- De punta a punta en desarrollo: con una clave de desarrollo (paso 7),
  `POST $URL/api/charges` (cuerpo en `docs/lazefore.md`), abrir `link.url` y
  pagar con la tarjeta de prueba aprobada del sandbox. `GET
  $URL/api/charges/<id>` con la clave → `"status":"paid"`.
- Repite la consulta del paso 10 en Wompi de producción: sigue sin enlaces
  activos ni pendientes.

## 12. Merge de lazefore PR #61

blackmouth-agency/lazefore#61 cambia el panel de Lazefore al Worker con la
clave de API. Sus secretos tienen que estar antes del merge, porque el
despliegue los exige (`secrets.required`). Desde `apps/panel` del repo de
Lazefore:

- [ ] `npx wrangler secret put ECONOMIA_API_KEY` → la clave del paso 7.
- [ ] `ECONOMIA_URL` = `https://economia.<subdominio>.workers.dev` (sin
  `/api`) como secreto. Si `lazefore-panel` ya está desplegado con
  `ECONOMIA_URL` como variable, `wrangler secret put` falla con «Binding name
  already in use» (10053): cámbiala a Secret en el dashboard (Worker →
  Settings → Variables and Secrets → Edit).
- [ ] `ECONOMIA_EVENTS_SECRET` = `LAZEFORE_EVENTS_SECRET` de producción de
  Economía, si no coincidían (paso 9).
- [ ] Merge de #61; su CI despliega `lazefore-panel`.
- [ ] Borra los secretos que ya no se usan: `npx wrangler secret delete` de
  `ECONOMIA_PUBLISHABLE_KEY`, `ECONOMIA_MANAGER_EMAIL` y
  `ECONOMIA_MANAGER_PASSWORD`.

Verificar:

- Una reserva en el panel de Lazefore lleva al checkout de Wompi (sin pagar).
- En el portal de Economía de producción, «Cobros únicos» muestra ese cobro
  con origen Lazefore, o por SQL:
  `select source, external_order_id, status from charges order by created_at desc limit 5;`.
- Tras el primer pago real: `charge_notifications` tiene ese aviso con
  `delivered_at` y Lazefore da el pedido por pagado.

## 13. Supabase sin escrituras

El proyecto queda vivo pero sin nada que escriba; borrarlo se decide aparte.

- [ ] SQL Editor: quitar las tareas de `pg_cron`.
  ```sql
  select cron.unschedule(jobname) from cron.job
  where jobname in ('generate-installments', 'reconcile-wompi',
                    'dispatch-charge-notifications');
  ```
- [ ] Edge Functions: borrar `api`, `verify-access` y `delete-account`.
- [ ] Authentication → Sign In / Providers: desactivar «Allow new users to
  sign up».
- [ ] Base en solo lectura y reiniciar (Settings → General → Restart
  project):
  ```sql
  alter database postgres set default_transaction_read_only = on;
  ```
  Se deshace con `set default_transaction_read_only = off;` y
  `alter database postgres reset default_transaction_read_only;`.
- [ ] Borrar los Workers del portal viejo, que hablaban con Supabase:
  `npx wrangler delete --name portal-dev` y `npx wrangler delete --name portal`
  (en la cuenta donde estén).
- [ ] GitHub, en `development` y `production`: borrar las variables
  `SUPABASE_PROJECT_ID` y `VITE_SUPABASE_PUBLISHABLE_KEY` y los secretos
  `SUPABASE_ACCESS_TOKEN` y `SUPABASE_DB_PASSWORD`.

Verificar:

- `select jobname from cron.job;` → sin filas.
- `curl -s -o /dev/null -w '%{http_code}\n' https://<ref>.supabase.co/functions/v1/api/me`
  → 404.
- En una pestaña nueva del SQL Editor, `show default_transaction_read_only;`
  → `on`.
- Las URLs de `portal-dev` y `portal` ya no sirven el portal viejo.
- `gh variable list --env production` y `gh secret list --env production`
  (y `development`) sin nombres `SUPABASE_*`.

## 14. Cierre

- [ ] Producción: inicio de sesión del admin, Productos/Clientes/Socios,
  Cobros y «Conciliar ahora» responden sin errores.
- [ ] Al día siguiente: hay mensualidades de las suscripciones activas (Cron
  `0 5 * * *`) y los logs del Worker no muestran fallos de los Cron.
- [ ] Marcar los criterios de #81 y cerrar #72.
