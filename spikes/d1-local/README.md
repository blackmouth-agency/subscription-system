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
