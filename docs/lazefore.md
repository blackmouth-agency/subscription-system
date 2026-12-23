# Cobros únicos de Lazefore (LACRE-1)

Historia definida en Plane (proyecto Lacre, subhistorias LACRE-4 a LACRE-11).
Aquí quedan el contrato con Lazefore y la operación en cada ambiente. El
detalle del código (enlaces, webhook, conciliación, avisos, pruebas) está en
`apps/worker/README.md`.

Economía corre en el Worker de Cloudflare (`economia-dev` en `development`,
`economia` en `production`). Hasta el corte (#81) corría en Supabase con un
usuario de servicio Lazefore-Manager, RPC `plpgsql`, `pg_cron` y Vault; ver
«Historia» al final.

## URL del Worker

- Lazefore llama a la URL pública del Worker del ambiente, la misma de
  `BETTER_AUTH_URL` en su ambiente de GitHub (p. ej.
  `https://economia.<subdominio>.workers.dev`), sin `/api`. En Lazefore va en
  el secreto `ECONOMIA_URL` del Worker `lazefore-panel`.
- El webhook de Wompi va a `<URL del Worker>/api/wompi/events`.

## Clave de API de Lazefore

Lazefore no inicia sesión: cada petición lleva `x-api-key`.

- Alta (solo por SQL, como los roles), una por ambiente:
  `npm run api-key:create -w worker -- lazefore --remote --config wrangler.deploy.json`
  (el `wrangler.deploy.json` del ambiente sale de `npm run deploy:config`,
  ver «Despliegue» en `apps/worker/README.md`). Muestra la clave una sola vez;
  la base guarda su SHA-256. En Lazefore va en el secreto `ECONOMIA_API_KEY`.
- Revocar:
  `update api_keys set revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ') where id = '<id>'`
  con `wrangler d1 execute DB --remote --config wrangler.deploy.json`. Aplica
  al instante. Para rotar: crear otra, cambiar el secreto de Lazefore y
  revocar la anterior.
- Respuestas: 401 «Clave de API inválida.» si no existe o está revocada; 429
  desde la petición 61 del minuto (cuenta todas las peticiones de la clave);
  403 en rutas que no son de Lazefore (las del admin).

## Crear y consultar un cobro único (LACRE-5, LACRE-11, #57)

- `POST /api/charges` con `x-api-key`, `Idempotency-Key` (uuid) y
  `{ source: "lazefore", external_order_id, concept, amount, currency?: "COP",
  client: { name, email, type: "commercial" | "natural" }, redirect_url? }`.
  - 201 si creó el cobro, 200 si devolvió el del pedido o el de la misma
    clave, siempre con el enlace vigente (`link`).
  - 400 si el importe es menor a $1.500, la moneda no es COP, falta la clave,
    el Cliente no trae nombre, correo válido y tipo, o `redirect_url` no es de
    un origen permitido.
  - 409 si la clave ya se usó con otros datos o el pedido ya tiene un cobro
    con otro importe, moneda o concepto.
  - 502 si Wompi no creó el enlace: reintentar con la misma clave es seguro.
- `GET /api/charges/:id`: `{ id, source, external_order_id, concept, amount,
  currency, status, review_reason, created_at, link, client }`. `link` es
  `{ id, url, expires_at }` o `null` si no hay uno sin vencer o el cobro ya no
  está `pending`. El GET no renueva: renueva el siguiente POST. Con
  `x-api-key` solo ve los cobros que creó esa clave; los demás dan 404.
- Un cobro por pedido (`unique (source, external_order_id)`). El enlace de
  Wompi es de uso único y vence a las 2 h; el POST siguiente renueva el
  vencido. Tras un `DECLINED` o `ERROR` devuelve el mismo enlace mientras no
  venza; tras un `VOIDED`, uno nuevo.
- Cliente: se busca por correo sin mayúsculas y se crea si no existe, sin
  Usuario; si existe no se le cambia nada. Un pedido que ya tiene cobro
  conserva su Cliente.
- `redirect_url`: a dónde vuelve el cliente al terminar el pago. Se acepta si
  es `https` (o `http` en `127.0.0.1`/`localhost`), sin usuario ni clave, y su
  origen está en `charge_redirect_origins` para `lazefore`. Se guarda
  normalizada y el enlace renovado conserva la misma. El regreso no confirma
  el pago: el estado lo da el aviso de pago (abajo).

### Orígenes permitidos (`charge_redirect_origins`)

Solo por SQL, por ambiente. Sin orígenes no se acepta ninguna `redirect_url`
y Lazefore responde 502 al reservar. El origen va sin barra final, con el host
en minúsculas y sin el puerto por defecto:

```sql
insert into charge_redirect_origins (source, origin)
values ('lazefore', 'https://panel.te-invitamos.link');
```

Con `wrangler d1 execute DB --remote --config wrangler.deploy.json --command "…"`.

## Pagos por Wompi (LACRE-6, LACRE-7)

- El webhook (`POST /api/wompi/events`, autorizado por la firma con
  `WOMPI_EVENTS_SECRET`) registra cada transacción una vez y mueve el cobro:
  `APPROVED` con importe y moneda del cobro → `paid`; otro importe o moneda →
  `review`; otra aprobación sobre uno pagado → `review` por doble pago;
  `VOIDED` de la que pagó → `pending`.
- En el panel de Wompi de cada cuenta y ambiente (Desarrolladores → URL de
  eventos): `<URL del Worker>/api/wompi/events`. El secreto de eventos de esa
  misma pantalla va en `WOMPI_EVENTS_SECRET`.
- Conciliación: «Conciliar ahora» del admin en Cobros y un Cron Trigger diario
  (06:00 UTC, 01:00 en Bogotá) recuperan las transacciones cuyo evento no
  llegó, sin duplicar.

## Aviso de pago a Lazefore (lazefore#14)

Cuando un cobro de `source = 'lazefore'` pasa a `paid` (webhook o
conciliación), el mismo `batch` del pago deja un aviso en
`charge_notifications`, y un Cron Trigger que corre cada minuto lo envía y lo
reintenta hasta que Lazefore lo reciba. Lazefore procesa cada evento una sola
vez por su `id`.

- Evento: `{ id, type: "charge.paid", created_at, data: { charge_id, source,
  external_order_id, amount, currency } }`. `created_at` en ISO UTC con
  milisegundos (`2026-12-22T15:04:05.123Z`).
- Firma: header `x-economia-signature: t=<segundos unix>,v1=<HMAC-SHA256 en
  hex de "<t>.<cuerpo>">` con `LAZEFORE_EVENTS_SECRET`. Cada intento se firma
  de nuevo.
- Recibido = Lazefore responde 2xx en menos de 10 s.
- Falla definitiva = 404 (no conoce el pedido) o 409 (el monto no es el total
  del pedido): queda con `failed_at` y no se reintenta. Resolverla es a mano,
  con Lazefore.
- Cualquier otra respuesta o error se reintenta a los 1, 2, 4… minutos, hasta
  una vez por hora, sin límite.
- Un aviso por pago; volver a pagar tras un `VOIDED` deja otro con otro `id`.
  Revisión, rechazos y anulaciones no avisan.
- El admin los ve en `GET /api/charge-notifications?status=pending|delivered|failed`.

Configuración en cada ambiente de GitHub de Economía (la lista completa está
en «Despliegue» de `apps/worker/README.md`):

| Nombre | Tipo | Valor |
|---|---|---|
| `LAZEFORE_EVENTS_URL` | Variable | `<URL del panel de Lazefore>/api/payments/events`, p. ej. `https://panel.te-invitamos.link/api/payments/events` |
| `LAZEFORE_EVENTS_SECRET` | Secreto | Un valor largo al azar (`openssl rand -hex 32`); el mismo que `ECONOMIA_EVENTS_SECRET` de Lazefore |

Sin URL o secreto, el cron falla sin reclamar nada (queda en los logs del
Worker). Pendientes por SQL:
`select * from charge_notifications where delivered_at is null and failed_at is null`.

## Historia

- LACRE-4 a LACRE-11, #57 y lazefore#14 se implementaron primero en Supabase:
  rol Manager (`public.managers`) con el usuario de servicio Lazefore-Manager,
  RPC `create_charge`/`receive_wompi_event`/`reconcile_wompi_transaction`,
  `pg_cron` + `pg_net` con la URL y los secretos en Vault
  (`WOMPI_RECONCILE_SECRET`, `CHARGE_NOTIFICATIONS_SECRET`), y pruebas pgTAP y
  Deno.
- El puerto a Workers (#72) conservó el contrato con Lazefore (cuerpo,
  respuestas, evento, firma, reintentos) y cambió: la clave de API en lugar
  del Lazefore-Manager (lazefore#60), los Cron Triggers en lugar de
  `pg_cron`/Vault, el Cliente obligatorio en todos los cobros y `created_at`
  del evento en ISO UTC con `Z`.
- Lacre pasó a llamarse Lazefore: el `source` es `lazefore` y los secretos del
  aviso son `LAZEFORE_EVENTS_*` (antes `LACRE_EVENTS_*`). Los identificadores
  de Plane (`LACRE-N`) conservan el nombre viejo.
- Al empezar en Workers nada de lo desplegado en Supabase se migró: D1 empieza
  vacía (#72).
