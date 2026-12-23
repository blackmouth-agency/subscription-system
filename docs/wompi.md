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
