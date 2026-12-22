# Prototipo D1 local (#60)

Evalúa D1 para registrar un Pago y su Reparto una sola vez. Aislado: no se
despliega, no llama a Wompi ni toca Supabase. Corre en workerd con D1 local
(Miniflare) mediante `@cloudflare/vitest-plugin`.

```sh
cd spikes/d1-local
npm ci
npm test        # pruebas
npm run check   # tipos (genera worker-configuration.d.ts)
```

## Qué cubre (#61)

- `POST /api/wompi/events` (Hono, misma entrada y respuesta que la función
  `api`), con el esquema zod y la verificación de firma reutilizados de
  `supabase/functions`.
- Cobro único con Socio: el evento firmado APPROVED confirma el Pago
  (Receptor: agencia) y congela el Reparto según el porcentaje del Acuerdo.
- Repetir el evento tras perder la respuesta: 200 `duplicate: true`, mismo
  estado, un único Pago y Reparto.
- Firma inválida: 401 y nada registrado.

## Confirmaciones simultáneas (#62)

- Dos envíos del mismo evento sin esperar respuesta: ambos 200 (uno
  `duplicate: false`, otro `true`), un evento, un Pago, un Reparto con la
  Comisión del Acuerdo y el Cobro pagado.
- Con dos `fetch` seguidos la D1 local termina la primera petición antes de
  empezar la segunda: no hay concurrencia real. La prueba envuelve, solo
  mientras envía, los métodos de D1 (`batch` y `run`/`first`/`all`/`raw` de
  las sentencias preparadas), cuyos prototipos comparte con el Worker en el
  mismo isolate. La primera llamada a D1 de cada petición espera en una
  barrera hasta que llegue la otra; así las dos confirmaciones se procesan
  a la vez sin depender de un temporizador ni de controles en el Worker. Si
  en 2 s no llega la segunda, la prueba falla con «sin solapamiento», y
  además afirma que las dos peticiones esperaron juntas.
- Mutaciones (en una copia, 5 corridas cada una):
  - Sin `batch` (sentencias sueltas con `run`, o `run` y luego `first`, o
    `all`) y sin `unique` en `payments`: falla esta prueba 5/5 (dos Pagos) y
    también la del fallo a mitad (#63), que exige el `batch`.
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
