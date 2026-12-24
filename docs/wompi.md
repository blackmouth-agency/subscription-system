# Wompi: resultado del spike (historia 13)

Sandbox, 2026-12-02. Base `https://sandbox.wompi.co/v1`. Código del spike:
`spikes/wompi/recurring.sh`. La firma vive hoy en
`apps/worker/src/shared/wompi.ts` (la Edge Function temporal `wompi-spike`
de Supabase ya se borró).
Mínimo cobrable: `amount_in_cents` ≥ 150000 ($1.500 COP); menos da 422.
Unidad: centavos (COP × 100).

## 1. Pago por enlace — SÍ
- `POST /payment_links` (llave privada): `single_use`, monto fijo, `sku`,
  `expires_at` opcional. El enlace es `https://checkout.wompi.co/l/<id>`.
- El `sku` NO viaja en el webhook. Se ata la mensualidad guardando el
  `payment_link_id` (el webhook y `GET /transactions` lo traen).
- `redirect_url` opcional: a dónde vuelve el cliente al terminar el pago
  (#57, ver `docs/lazefore.md`). No probado en el sandbox.
- `reference` la genera Wompi (`<link_id>_<epoch>_<azar>`); no se puede imponer.
- Desactivar: `PATCH /payment_links/<id>` `{"active":false}` → sirve cuando se
  registra un pago manual antes.

## 2. Webhook — SÍ
- `transaction.updated`, `environment: "test"`, un evento por transacción final
  (sin `PENDING`). Vistos: `APPROVED`, `DECLINED`. `VOIDED` y `ERROR` no probados.
- Checksum verificado con evento real: SHA256 de `transaction.id` +
  `transaction.status` + `transaction.amount_in_cents` (orden de
  `signature.properties`) + `timestamp` + secreto de eventos. Header
  `X-Event-Checksum` repite el valor.
- Responder 200. Si no: según la documentación (no probado) 3 reintentos en
  24 h (30 min, 3 h, 24 h). Sin duplicados vistos; dedupe por
  `transaction.id` + `status`.
- Una URL de eventos por cuenta; en local se necesita túnel (ngrok).

## 3. Débito recurrente — SÍ, con límites
1. `GET /merchants/<pub>` → `presigned_acceptance.acceptance_token`
   (un solo uso por fuente).
2. `POST /tokens/cards` (llave pública, desde el navegador) → `tok_…`.
3. `POST /payment_sources` (privada) `{type:CARD, token, customer_email,
   acceptance_token}` → `id`.
4. `POST /transactions` con `payment_source_id`, `recurrent:true`,
   `payment_method:{installments:1}`, `reference` nueva y `signature` =
   SHA256(`reference`+`amount_in_cents`+`currency`+secreto de integridad).
   Responde `PENDING`; el resultado llega por webhook en segundos.
- La misma fuente cobra otra vez sin token nuevo (`spike-ok-2` APPROVED).
- Wompi no programa nada: calendario y reintentos son nuestros.
- Tarjeta `4111…1111` en la fuente: la fuente se crea; el cobro da `DECLINED`.
  Tarjeta vencida no probada.
- Nequi: `POST /tokens/nequi` `{phone_number}` (pública) → se aprueba en
  segundos en sandbox (`3991111111`); luego fuente y cobro igual que tarjeta
  (APPROVED). En producción el cliente aprueba en su celular: tiempo real sin
  medir. PSE no admite fuente (documentación).

## 4. Idempotencia — SÍ
Repetir `reference` en `POST /transactions` → 422 «La referencia ya ha sido
usada». Regla propuesta: `reference` = `Idempotency-Key` de `register_payment`
(uuid) para cobros nuestros; en enlaces, `payment_link_id` + `transaction.id`.

## 5. Receptor distinto — NO resuelto a favor
- La fuente de pago pertenece a una cuenta: la fuente 429380 de la cuenta 1 no
  existe para la cuenta 2 («No existe la fuente de pago»).
- Un token de tarjeta de la cuenta 1 sí creó fuente en la cuenta 2 (sandbox;
  solo vale como tarjeta nueva, no mueve la fuente).
- No hay `split` en `/transactions`. Conclusión: un socio receptor opera con
  pago manual o con su propia cuenta y llaves (cobro desde su cuenta y su
  webhook). Pagos a terceros es otro producto de Wompi, no evaluado.

## 6. Conciliación — SÍ
`GET /transactions?reference=<ref>` y
`?from_date=&until_date=&page=&page_size=` (page y page_size obligatorios,
máx. 200). Con llave privada.
- (LACRE-7, 2026-12-10) El filtro es por día: `from_date` y `until_date` en
  `YYYY-MM-DD`, ambos incluidos; si se manda hora, se ignora. Sin fechas
  responde `INPUT_VALIDATION_ERROR`. `meta.total_results` da el total para paginar. La
  conciliación usa desde hace 3 días hasta mañana (`docs/lazefore.md`).

## 7. Costo de pasarela — NO viene
Ni la transacción ni el webhook traen comisión. Hay que calcularla con tarifa
configurada o ingresarla.

## 8. Flujo completo del cobro único (LACRE-9)

Sandbox, 2026-12-13 y 2026-12-14, contra la implementación en Supabase. Las
premisas son de Wompi y siguen vigentes. Los escenarios tienen el mismo
contrato en el Worker (#79), probados con un Wompi simulado en
`apps/worker/test/wompi-*.test.ts`. Tarjetas de prueba: `4111 1111 1111 1111`
(rechazo) y `4242 4242 4242 4242` (aprobada). Sin credenciales. Los
`payment_link_id` y las transacciones sirven para contrastar en el panel o con
`GET /payment_links/<id>` y `GET /transactions`.

### Premisas (antes de validar el flujo)
- **`single_use` admite reintento tras un rechazo — SÍ.** Enlace `test_zzn6TF`:
  DECLINED (`12277475-1797205142-12793`) y luego APPROVED
  (`12277475-1797205195-52141`), mismo `payment_link_id`, `reference` distinta.
  Tras la aprobación el checkout no deja pagar otra vez («el pago no pudo ser
  realizado»), aunque la API sigue con `active: true`.
- **Wompi respeta `expires_at` — SÍ, al pagar.** Enlace `test_MGborL`
  (vencido): el checkout muestra la pantalla de pago normal, pero rechaza con
  «Tiempo límite: el tiempo para iniciar la transacción ha expirado». La API
  sigue con `active: true`. No hace falta desactivar un enlace vencido para que
  no se pueda pagar.

### 1. Rechazo y reintento sobre el mismo enlace (webhook)
- Pasos: crear el cobro (`POST /api/charges`), pagar con la tarjeta de rechazo
  y reintentar en el mismo enlace con la aprobada.
- Esperado: un cobro `paid` con dos intentos distintos.
- Observado: OK. Pedido `sbx-b-1797206621`, enlace `test_nnRkeP`: DECLINED
  `12277475-1797206669-19488` y APPROVED `12277475-1797206702-19149`; cobro
  `paid`, sin revisión, 2 intentos y 2 eventos con `origin = webhook`.

### 2. Evento de aprobación duplicado
- Pasos: reenviar dos veces el payload APPROVED original, con su firma, a
  `POST /api/wompi/events`.
- Esperado: sigue `paid`, mismo número de intentos, sin revisión.
- Observado: OK. Ambas respuestas `200 {"received":true,"duplicate":true}`;
  el cobro `paid`, 2 intentos, 2 eventos, sin `review`.

### 3. Enlace vencido que se renueva
- Pasos: crear un cobro, dejar vencer el enlace (2 h) sin pagar, abrirlo,
  repetir `POST /api/charges` con el mismo pedido y otra `Idempotency-Key`,
  pagar con el enlace nuevo.
- Esperado: solo el nuevo permite pagar y el anterior sigue en el historial.
- Observado: OK. Pedido `sbx-c-1797207249`, enlace viejo `test_NcwKrd`
  rechazado por tiempo límite. El POST devolvió el mismo cobro (200) con un
  enlace nuevo; el viejo quedó `inactive` y desactivado en Wompi. Pago con el
  enlace nuevo APPROVED (`12277475-1797262929-22466`) y recuperado por
  conciliación; cobro `paid`. El historial conserva los tres enlaces `inactive`.

### 4. Evento perdido recuperado por conciliación
- Pasos: dejar que no llegue el evento (aquí, firma de eventos mal
  configurada, 401) y ejecutar la conciliación; repetirla. En Supabase era
  `POST /api/wompi/reconcile/scheduled`; en el Worker es el Cron Trigger
  `0 6 * * *` o «Conciliar ahora» (`POST /api/wompi/reconcile`).
- Esperado: se recupera la transacción y se actualiza el cobro; repetir no
  registra de nuevo el intento.
- Observado: OK. Pedido `sbx-1797206043`: DECLINED
  `12277475-1797206112-82422` y APPROVED `12277475-1797206225-97524`. Primera
  ejecución `recovered: 2`, cobro `paid`, eventos con `origin = reconciliation`;
  segunda ejecución `recovered: 0, duplicates: 2`. Las transacciones de enlaces
  que no son de un cobro se cuentan como `ignored`.

### Lecciones de la prueba
- El webhook valida con el secreto de eventos del **mismo ambiente** que tiene
  la URL configurada. Con otro secreto responde 401 y Wompi reintenta; no queda
  nada guardado hasta que lo recupere la conciliación.
- `expires_at` se compara con el reloj de Wompi. Si el reloj del servidor va
  atrasado, el enlace nace vencido (visto con 5 h de desfase). Mantener NTP.
- En local, el webhook necesita un túnel (ngrok) y cambiar la URL de eventos en
  el panel cada vez que cambia el túnel; sin él, la conciliación cubre el pago.
