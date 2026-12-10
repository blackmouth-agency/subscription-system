# Historias pendientes del MVP

Historias que faltan para cubrir `specs.md` (MVP-PAG-12 a PAG-16 y la sección 5.7), separadas de `stories.md` al cerrar la historia 14. Conservan su número para que sigan valiendo las referencias de `qa.md`, `STACK.md` y `stories.md`. Se implementan en orden, igual que las de `stories.md`; las marcadas con ⚠ dependen de una pregunta abierta de `qa.md`.

Desde la 15, el resultado de la historia 13 (`docs/wompi.md`) manda: mínimo $1.500 por cobro, `amount_in_cents` = COP × 100, el `sku` no llega en el webhook (se ata por `payment_link_id`), la fuente de pago es por cuenta y no hay split. Hasta la 22, todo cobra con la cuenta de comercio de la agencia.

15. **Webhook de Wompi** ⚠ (costo de pasarela, `qa.md` §2): confirma pagos de Wompi en el sistema.
   - Edge Function `wompi-webhook` (`verify_jwt = false`) que verifica la firma (`_shared/wompi-signature.ts`, del spike) y responde 200 solo si el evento quedó guardado; firma inválida 401, cuerpo malformado 400, sin secreto 500.
   - Tabla `wompi_events` (RLS y GRANTs explícitos; la escribe solo la función con la llave secreta): `transaction_id`, `status`, `payload`, `received_at`, con `unique (transaction_id, status)`: repetir un evento no hace nada.
   - RPC `plpgsql` que, con `APPROVED`, registra el pago de la mensualidad con la lógica de `register_payment` (`select … for update`), usando `transaction.id` como `Idempotency-Key`. `DECLINED` y `ERROR` marcan el intento como fallido sin pagar; `VOIDED` revierte según la regla que defina la historia. Mensualidad ya pagada: se guarda el evento y no se paga dos veces.
   - Cómo se halla la mensualidad: por `payment_link_id` (tabla de la historia 16) o por `reference` (débito, historia 20).
   - Costo de pasarela: no viene en el evento. Se guarda el campo nulo hasta decidir tarifa configurada o ingreso manual.
   - Pruebas: Deno con eventos firmados con un secreto de prueba (aprobado, rechazado, duplicado, firma mala, mensualidad ya pagada, monto distinto al de la mensualidad) y las pruebas de concurrencia de «Pospuesto» en `stories.md` sobre la RPC: dos eventos iguales en paralelo, un solo pago.
   - Fuera: crear enlaces (16), conciliar (17), avisos (21), débitos (20).
16. **Pago por enlace (admin)**: desde Cobros, generar y compartir el enlace de una mensualidad.
   - Tabla `payment_links` (`installment_id`, `wompi_link_id`, `amount`, `active`, `created_at`). API `POST` crea con `POST /payment_links` (`single_use`, monto de la mensualidad, `sku` = id de la mensualidad) y guarda `payment_link_id`; `DELETE`/`PATCH` lo desactiva con `PATCH /payment_links/<id>` `{"active":false}`.
   - Portal: acción «Enlace de pago» en la fila, copiar el enlace y desactivarlo. Un enlace vigente por mensualidad.
   - Registrar un pago manual desactiva los enlaces vivos de esa mensualidad (`specs.md` PAG-15).
   - Rechaza mensualidades menores a $1.500.
   - Fuera: portal del cliente (23), aviso por correo (21), botón `wa.me` (14).
17. **Conciliación** (`specs.md` PAG-14): recupera pagos cuyo webhook se perdió.
   - Job periódico ⚠ (`pg_cron` o función programada, por decidir) que consulta `GET /transactions?from_date&until_date&page&page_size` y pasa cada transacción final por la misma RPC de la historia 15, así que repetir es inocuo.
   - Botón del admin para conciliar ahora.
   - Prueba: Deno con una respuesta simulada de Wompi; una transacción ya registrada no duplica.
18. **Portal del cliente: acceso y consulta** (`specs.md` POR-01, POR-02).
   - El admin vincula una o más cuentas de usuario a un cliente. Acceso sin contraseña, con enlace o código al correo.
   - El cliente ve solo sus suscripciones y sus mensualidades pendientes, vencidas y pagadas (RLS por cliente vinculado).
   - Pruebas: pgTAP de aislamiento entre clientes y Playwright.
19. **Medio de pago y autorización** (`specs.md` POR-03, POR-05).
   - El navegador obtiene el token de tarjeta (`POST /tokens/cards`, llave pública) o de Nequi (`POST /tokens/nequi`); el backend crea la fuente con `POST /payment_sources` y el `acceptance_token` (un solo uso por fuente). Nunca pasa un número de tarjeta por el backend.
   - Tabla `payment_sources` (suscripción, `wompi_source_id`, tipo, últimos 4, estado) y tabla de evidencia (quién, cuándo, texto y versión aceptados, suscripción y medio).
   - Reemplazar y retirar. Estado «requiere nueva autorización».
   - Fuera: PSE (no admite fuente), cobrar (20).
20. **Débito recurrente** ⚠ (reintentos, `qa.md` §1) (`specs.md` PAG-13, PAG-15).
   - Job diario ⚠ que cobra cada mensualidad vencida con fuente autorizada: `POST /transactions` con `payment_source_id`, `recurrent`, `installments: 1`, `reference` = uuid del intento y firma de integridad. El resultado llega por el webhook (15).
   - Estado `fallido` y política configurable de intentos e intervalo. Al agotarla se avisa a cliente y agencia.
   - No cobra una mensualidad pagada ni con enlace pagado (exclusión con la 16). Registrar un pago manual cancela los intentos pendientes.
   - Pruebas: Deno con Wompi simulado (aprobado, rechazado, sin fuente, reintento agotado, referencia repetida).
21. **Avisos por correo** (`specs.md` PAG-12): cobro exitoso, cobro fallido y enlace de pago, automáticos. El aviso por WhatsApp sigue en la historia 14.
22. **Cobro en la cuenta del socio** (`specs.md` PAG-16): llaves y secretos del socio cifrados y nunca mostrados; enlaces y débitos usan la cuenta del receptor; un socio sin cuenta solo recibe por pago manual; un cambio de receptor invalida el medio de pago y deja la suscripción en «requiere nueva autorización». Cada cuenta tiene su propia URL de eventos y su propio secreto.
23. **Pago por enlace del cliente** (`specs.md` POR-04): el cliente paga desde el portal una mensualidad pendiente o vencida con medios que no se guardan (p. ej. PSE), reutilizando los enlaces de la 16.
