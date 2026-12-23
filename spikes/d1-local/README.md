# Prototipo D1 local (#60)

Evalúa D1 para registrar un Pago y su Reparto una sola vez. Aislado: no se
despliega, no llama a Wompi ni toca Supabase. Corre en workerd con D1 local
(Miniflare) mediante `@cloudflare/vitest-plugin`.

```sh
cd spikes/d1-local
npm ci
npm test        # pruebas (workerd) y de los scripts (node --test)
npm run check   # tipos (genera worker-configuration.d.ts)
```

Cada prueba deja en `task.meta.d1` el `meta` de sus llamadas a D1 (filas
leídas y escritas, región, intentos); se ve con `--reporter=json`.

## Qué cubre (#61)

- `POST /api/wompi/events` (Hono, misma entrada y respuesta que la función
  `api` de Supabase), con el esquema zod y la verificación de firma
  copiados de ella (`supabase/` se retiró en #81).
- Cobro único con Socio: el evento firmado APPROVED confirma el Pago
  (Receptor: agencia) y congela el Reparto según el porcentaje del Acuerdo.
- Repetir el evento tras perder la respuesta: 200 `duplicate: true`, mismo
  estado, un único Pago y Reparto.
- Firma inválida: 401 y nada registrado.

## Confirmaciones simultáneas (#62)

- Dos envíos del mismo evento sin esperar respuesta: ambos 200 (uno
  `duplicate: false`, otro `true`), un evento, un Pago, un Reparto con la
  Comisión del Acuerdo y el Cobro pagado.
- Lanzar dos `fetch` sin esperar no garantiza que se solapen. Solo durante
  la prueba, cada entrada al handler recibe una marca (`AsyncLocalStorage`).
  Las llamadas a `batch`, `run`, `first`, `all` y `raw` esperan antes de
  ejecutar D1. La barrera registra cuántas marcas distintas esperan al
  abrirse: deben ser dos. Un `Promise.all` dentro de una petición no basta.
  El tope de 2 s solo hace fallar la prueba; nunca libera los envíos.
- Esto demuestra solapamiento en la entrada a D1, no ejecución simultánea
  de SQL. Tras abrir la barrera, el orden depende de la cola de D1 local.
- Mutaciones (en una copia, 5 corridas cada una):
  - Sin `batch` (sentencias sueltas con `run`, o `run` y luego `first`, o
    `all`) y sin `unique` en `payments`: falla esta prueba 5/5 (dos Pagos) y
    también la del fallo a mitad (#63), que exige el `batch`.
  - Sin ambas defensas, dos lecturas `first` iniciales en paralelo, sean
    del Cobro y del Pago o consultas sin relación: dos Pagos en 5/5 por
    variante.
  - Solo sin `batch`, con los `unique`: esta prueba pasa; falla solo la
    de #63.
  - Solo sin `unique`, con el `batch`: todo pasa. En local, cada defensa
    sola evita el Pago duplicado.
  - Las dos peticiones enviadas en serie: falla con «sin solapamiento».

## Fallo dentro del registro (#63)

- Un trigger creado solo por la prueba aborta el insert del Reparto de ese
  cobro. Respuesta 500, el Cobro sigue pendiente, sin evento, Pago ni
  Reparto. Al retirar el trigger, el mismo evento registra un solo Pago y
  Reparto completos (`duplicate: false`). La prueba retira el trigger en un
  `finally`, aunque falle una aserción.

## Cómo resuelve D1 lo que en Postgres hace la RPC

- Sin `plpgsql` ni `select … for update`: la confirmación es un solo
  `db.batch` (una transacción en D1) de sentencias condicionales
  (`insert … select … where`), en `src/modules/wompi/service.ts`.
- Idempotencia por restricciones: evento `unique (transaction_id, status)`,
  Pago `unique` por cobro y por transacción, Reparto con `payment_id` como
  llave. `on conflict do nothing` hace que repetir no haga nada.
- `duplicate` sale de `meta.changes` del insert del evento.
- El cálculo del Reparto sigue en SQL, pero el SQL vive en el Worker, no en
  la base: se pierde la frontera de la RPC con permisos propios.

## Decisiones abiertas

- Redondeo de la Comisión por porcentaje: aquí hacia abajo a pesos enteros
  (`amount * percent / 100`, división entera); el resto va a la agencia.
- El Acuerdo usa porcentaje entero (0–100).

## Ensayo con D1 remota, fase A (#68)

Worker local y base D1 remota `economia-d1-ensayo` de la cuenta aparte del
ensayo (`docs/d1-remoto.md`, #65). El modo por defecto sigue en D1 local:
lo remoto solo se activa con `D1_ENSAYO=1`, que pone `scripts/ensayo.ts`.

Credenciales solo por entorno, desde Infisical (ambiente `ensayo`):
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (D1 Edit y, para las
métricas de `d1 info`, Account Analytics Read) y `D1_DATABASE_ID`. Ningún
id ni token se escribe en el repo: `wrangler.ensayo.jsonc` y `ensayo/` se
generan y están en `.gitignore`.

Antes: el dueño de la cuenta crea la base (`economia-d1-ensayo`) y el
token, carga los tres secretos en Infisical y hace `infisical login`.

```sh
cd spikes/d1-local
npm ci
npx -y @infisical/cli run --projectId <id> --env ensayo -- npm run ensayo
```

`npm run ensayo`:

1. Corta si falta una credencial. Genera `wrangler.ensayo.jsonc` (binding
   `DB` con `remote: true`, sin rutas, `workers_dev` y `preview_urls` en
   `false`) y comprueba con `wrangler d1 info` que la base se llame
   `economia-d1-ensayo` y tenga el id de `D1_DATABASE_ID`.
2. `wrangler d1 migrations apply economia-d1-ensayo --remote`: solo esa
   base.
3. 5 corridas de `test/wompi-events.test.ts` (la suite de #60; las demás
   pruebas dejan estado parcial a propósito y no van). Tras cada una,
   verifica el estado persistido (`scripts/state-check.ts`): Pagos
   duplicados por Cobro, Pagos sin Reparto, Cobros cuyo estado no
   corresponde a su Pago, eventos duplicados y triggers `fail_split_%`
   vivos en `sqlite_master`.
4. Para, sin reintentar, ante una prueba fallida, cualquier fallo de estado
   o más de 50.000 filas escritas acumuladas.
5. Escribe `ensayo/resultados.md`: por corrida `rows_read`, `rows_written`,
   `served_by_region` y `total_attempts` máximo (del `meta` de D1), conteos
   finales y métricas de 24 h de `wrangler d1 info`. Ese resumen se copia a
   `docs/d1-remoto.md`.

El cargo no se puede leer con el token: tras cada ejecución, el dueño
revisa Dashboard → Billing y D1 → Metrics; ante un cargo distinto de $0,
parar y no repetir.

Retirada (borra la base y comprueba que no queden bases `*-ensayo`):

```sh
npx -y @infisical/cli run --projectId <id> --env ensayo -- \
  npm run ensayo:retirada -- --confirmo
```

Después, a mano: revocar el token del ensayo y borrar sus secretos de
Infisical.

## Resultado de la fase A (2026-12-22)

Cuenta Cloudflare de Black Mouth, base `economia-d1-ensayo`, región ENAM:
5 corridas sin fallos. Cada corrida: 5 pruebas, 81 filas leídas, 91
escritas, `total_attempts` máximo 1. Estado al final: 25 Cobros, 20
pagados, 20 Pagos, 20 Repartos, 20 eventos, 0 violaciones. Decisión
derivada: `docs/adr/0001-d1-y-logica-del-dinero-en-el-worker.md`.
