# Ensayo de D1 remoto y costo para Economía (#65)

Sigue a #60 y al PR #64 (`spikes/d1-local/`). Propone cómo repetir en
Cloudflare los tres escenarios de #60 sin tocar producción y compara el
costo mensual con Supabase. Registro histórico: el ensayo se aprobó y se
corrió (5/5 en verde), y Economía pasó a Workers + D1 (#72, ADR 0001).

Precios en USD, sin impuestos. Cada cifra lleva su fuente (`[Fn]`) o su
supuesto (`[Sn]`). `FALTA` marca lo que solo conoce el usuario.

## 1. Fuentes (consultadas el 2026-12-22)

| Id | Fuente |
|---|---|
| F1 | D1 Pricing: https://developers.cloudflare.com/d1/platform/pricing/ |
| F2 | D1 Limits: https://developers.cloudflare.com/d1/platform/limits/ |
| F3 | Workers Pricing: https://developers.cloudflare.com/workers/platform/pricing/ |
| F4 | Workers Limits: https://developers.cloudflare.com/workers/platform/limits/ |
| F5 | D1 Time Travel: https://developers.cloudflare.com/d1/reference/time-travel/ |
| F6 | Observability Pricing (desde 2026-12-01): https://developers.cloudflare.com/observability/pricing/ |
| F7 | Workers spending limits: https://developers.cloudflare.com/workers/platform/spend-management/ |
| F8 | workers.dev y Access: https://developers.cloudflare.com/workers/configuration/routing/workers-dev/ |
| F9 | Remote bindings: https://developers.cloudflare.com/workers/development-testing/ |
| F10 | D1 `meta`: https://developers.cloudflare.com/d1/worker-api/return-object/ |
| F11 | Durable Objects Pricing: https://developers.cloudflare.com/durable-objects/platform/pricing/ |
| F12 | Zero Trust (Access) planes: https://www.cloudflare.com/plans/zero-trust-services/ |
| F13 | Supabase Pricing: https://supabase.com/pricing |
| F14 | Supabase Edge Function invocations: https://supabase.com/docs/guides/platform/manage-your-usage/edge-function-invocations |

## 2. Precios y límites que importan

| Concepto | Workers Free | Workers Paid | Fuente |
|---|---|---|---|
| Cuota base | $0 | $5/mes por cuenta | F3 |
| Peticiones Worker | 100.000/día | 10 M/mes, luego $0,30/M | F3 |
| CPU | 10 ms/invocación | 30 M ms/mes, luego $0,02/M ms | F3, F4 |
| Cron Triggers por cuenta | 5 | 1.000 | F4 |
| D1 filas leídas | 5 M/día | 25.000 M/mes, luego $0,001/M | F1 |
| D1 filas escritas | 100.000/día | 50 M/mes, luego $1,00/M | F1 |
| D1 almacenamiento | 5 GB total | 5 GB, luego $0,75/GB-mes | F1 |
| D1 tamaño por base | 500 MB | 10 GB (no ampliable) | F2 |
| D1 consultas por invocación | 50 | 1.000 (un `batch` = 1) | F2 |
| Copias (Time Travel) | 7 días | 30 días, sin costo extra | F2, F5 |
| Logs (Observability) | 0,5 GB/día | 50 GB ingesta + 10 GB-mes | F6 |
| Durable Objects (solo SQLite en Free) | 100.000 pet./día | 1 M pet./mes | F11 |
| Access | 50 usuarios gratis | — | F12 |

Hechos de Cloudflare que condicionan el diseño:

- Cada índice o `unique` escrito suma una fila escrita más (F1, def. 6).
- Las consultas desde Wrangler o el dashboard también se cobran (F1).
- Cada base D1 procesa las consultas de una en una: no hay SQL simultáneo
  dentro de una base; lo concurrente es la llegada de peticiones (F2).
- Pasarse del límite diario en Free hace fallar las consultas (F1): en
  producción, eso sería un Pago que no se registra.
- El límite de gasto de Workers es **de toda la cuenta**: un Worker de
  prueba puede cortar uno de producción en la misma cuenta. No cubre D1 ni
  otros productos (F7).
- Los Cron Triggers cuentan como peticiones (F3, ejemplo 3).

Supabase (F13, F14):

| Concepto | Free | Pro |
|---|---|---|
| Cuota | $0; pausa tras 1 semana inactivo; 2 proyectos | $25/mes; incluye $10 de cómputo (1 Micro) |
| Proyecto adicional | — | desde $10/mes (Micro) |
| Disco | 500 MB | 8 GB, luego $0,125/GB |
| Copias | No | Diarias, 7 días; PITR $100/mes por 7 días |
| Edge Functions | 500.000 invocaciones | 2 M, luego $2/M |
| Auth | 50.000 MAU | 100.000 MAU, luego $0,00325/MAU |

## 3. Volumen de Economía: medido y supuesto

### Medido (D1 local, `meta` de F10)

Corrida en Miniflare con una prueba temporal (no versionada) sobre el
esquema de `spikes/d1-local/migrations/0001_economy.sql`, 3 repeticiones
con resultado idéntico:

| Operación | Filas leídas | Filas escritas |
|---|---|---|
| Sembrar Socio, Acuerdo, Cobro y enlace (fixture) | 0 | 10 |
| Confirmar el Pago (`batch` de 4 sentencias) | 9 | 10 |
| Evento repetido (duplicado) | 3 | 0 |
| Evento de enlace desconocido | 0 | 3 |

Las 10 escrituras de la confirmación: evento 1+2 índices, Pago 1+2, Reparto
1+1, Cobro 1. Las búsquedas son por clave o `unique`: no crecen con las
tablas. En remoto hay que volver a medir (sección 5).

### Supuestos

| Id | Supuesto | Base |
|---|---|---|
| S1 | Pagos/mes: escenarios de 100, 1.000 y 10.000 | `FALTA` el volumen real |
| S2 | 5 peticiones al backend por Pago: crear Cobro, 1,5 eventos de Wompi, 1 consulta de Lazefore, 1 despacho del aviso | `docs/lazefore.md`, `docs/wompi.md` (un evento por estado final; reintentos de Wompi si no hay 200) |
| S3 | 80 filas escritas por Pago | 4× las 20 medidas (siembra + confirmación): el modelo real suma `clients`, `charge_requests`, `charge_attempts`, `charge_notifications` e índices |
| S4 | 1.000 filas leídas por Pago | Margen para listados del admin y conciliación; lo medido es 12 |
| S5 | 10 KB por Pago almacenado | `payload` del evento + filas + índices |
| S6 | Fijos: 43.200 cron/mes (aviso cada minuto), 60 cron diarios, 5.000 peticiones del portal | `cron.schedule` en las migraciones; portal `FALTA` |
| S7 | 5 ms de CPU por petición | F4 cita 2,2 ms de media; sin medir |

En Supabase el despacho de avisos solo invoca la función si hay avisos
pendientes (`docs/lazefore.md`); un Cron Trigger se ejecuta y se cobra
cada minuto aunque no haya nada (S6).

## 4. Costo mensual comparado

### Uso estimado en Cloudflare (S1–S7)

| Pagos/mes | Peticiones | Filas escritas | Filas leídas | Almac. nuevo | CPU |
|---|---|---|---|---|---|
| 100 | ≈ 48.800 | 8.000 | 0,1 M | 1 MB | 0,24 M ms |
| 1.000 | ≈ 53.300 | 80.000 | 1 M | 10 MB | 0,27 M ms |
| 10.000 | ≈ 98.300 | 800.000 | 10 M | 100 MB | 0,49 M ms |

Todo cabe en lo incluido de Workers Paid (10 M peticiones, 50 M escrituras,
25.000 M lecturas, 5 GB; F1, F3). Con S3, lo incluido alcanza hasta
≈ 625.000 Pagos/mes. Por día, 10.000 Pagos ≈ 27.000 escrituras: también
cabe en Free (100.000/día), pero un pico o un error de consulta llegaría al
límite duro; no se recomienda Free para dinero.

| Concepto | Cloudflare | Tipo |
|---|---|---|
| Workers Paid | $5/mes | Compartido si la cuenta ya lo paga (`FALTA` plan) |
| Uso de D1 y Workers por Economía | $0 (dentro de lo incluido) | Incremental |
| Copias | $0 (Time Travel 30 días) | Incremental |
| Logs | $0 hasta 50 GB/mes (F6) | Compartido en la cuenta |

### Supabase hoy

`deploy-env.yml` despliega en `development` y `production`: se suponen 2
proyectos (S8).

| Plan (`FALTA`) | Costo mensual | Fuente |
|---|---|---|
| Free, 2 proyectos | $0 (sin copias; pausa por inactividad) | F13 |
| Pro, 2 proyectos Micro | $25 + $10 + $10 − $10 = $35 | F13 (ejemplo de la propia página) |
| Pro + PITR 7 días en producción | $135 | F13 |

Invocaciones (S2 × 10.000 Pagos ≈ 50.000) quedan bajo las 500.000 de Free
y los 2 M de Pro (F14).

### Lectura

- **Mover solo Economía no ahorra nada**: Supabase sigue pagándose por Auth,
  el resto de módulos, `pg_cron`, `pg_net` y Vault. El gasto incremental es
  $0 si la cuenta ya está en Workers Paid, o $5/mes si no.
- **El ahorro solo existe al retirar Supabase entero**: hasta $35/mes (Pro,
  2 proyectos) o $135 (con PITR), menos $5 de Workers Paid. Exige
  reemplazar Auth del portal (Access cubre 50 usuarios, F12, pero no el
  registro de clientes), migrar datos y reescribir la frontera de las RPC.
  Ese esfuerzo no está costeado aquí.
- Con Supabase Free el ahorro en dinero es $0.

## 5. Plan del ensayo

### Aislamiento y acceso

- Cuenta: `FALTA` decidir. Recomendado: una cuenta de Cloudflare aparte,
  en Free, solo para el ensayo; aísla facturación, límites y el límite de
  gasto, que es por cuenta (F7). Alternativa: la cuenta del portal, sin
  activar límite de gasto (solo alerta por correo).
- Identificar la cuenta sin publicar nada: el dueño confirma el plan en
  Dashboard → Billing. `CLOUDFLARE_ACCOUNT_ID` es variable de GitHub; no se
  copia a este repo ni a los issues.
- Token de API propio del ensayo, con vencimiento al final de la ventana:
  permisos mínimos de D1 y de Workers Scripts, solo en esa cuenta. Nunca el token del CI.
- Recursos: base D1 `economia-d1-ensayo` y Worker `economia-d1-ensayo`.
  Sin `routes`, sin dominio propio, `preview_urls: false`. Si se publica
  (fase B), `workers.dev` protegido con Access y token de servicio (F8).
- Datos: solo los que crean las pruebas (uuid, `test_…`). Secreto de
  eventos aleatorio del ensayo; nunca el de Wompi. Sin llamadas a Wompi ni
  a Supabase.

### Fase A: Worker local, D1 remota (sin desplegar)

Las pruebas de `spikes/d1-local` con `remote: true` en el binding D1 (F9):
el código corre en local y el SQL va a la base del ensayo.

1. Migraciones con `wrangler d1 migrations apply economia-d1-ensayo
   --remote` (solo esa base).
2. `npm test` 5 veces. Mismos escenarios y aserciones de #60:
   - #61: respuesta perdida y reenvío → un Pago, un Reparto, mismos importes.
   - #62: dos confirmaciones con la barrera actual (dos marcas distintas en
     la entrada a D1) → un evento, un Pago, Cobro pagado.
   - #63: trigger que aborta el Reparto del cobro de la prueba → 500, nada
     parcial; reintento sin trigger → un Pago completo. El trigger se crea
     y retira desde la prueba (`finally`).
3. Estado persistido: además de las aserciones, `select` de conteos por
   cobro y `sqlite_master` sin triggers `fail_split_%` al terminar.
4. Registrar `meta.rows_read`, `rows_written`, `served_by_region` y
   `total_attempts` (F10) para validar S3 y S4.

Limitación: un solo proceso local; prueba la atomicidad y la unicidad en
D1 remota, no peticiones desde isolates distintos.

### Fase B (opcional): Worker desplegado, concurrencia real

Solo si A pasa y se aprueba aparte.

- Worker del ensayo = app del spike + envoltorio exclusivo del ensayo.
  Con el header `x-rehearsal-pair: <uuid>`, antes de llamar a D1 cada
  petición llama a una barrera en un Durable Object (SQLite, disponible en
  Free; F11) que solo libera cuando llegan **dos peticiones distintas** del
  mismo par, con tope de 2 s.
- Concurrencia real vs. envíos serializados: un par cuenta solo si la
  barrera abrió con dos ids de petición distintos (mismo criterio que la
  prueba local). Si vence el tope, el par se marca «sin solapamiento» y no
  cuenta como éxito ni como fallo. Se registra también `cf-ray`, colo e id
  de isolate para ver si llegaron por caminos distintos. Las marcas de
  tiempo no cuentan como prueba de solapamiento.
- Cliente: 2 conexiones independientes, 100 pares, cada par con un Cobro
  nuevo. Éxito: ≥ 90 pares solapados y en todos un evento, un Pago, un
  Reparto correcto y el Cobro pagado.
- Fallo exclusivo de pruebas: el mismo trigger por cobro, creado con
  `wrangler d1 execute economia-d1-ensayo --remote` y retirado al terminar,
  con verificación en `sqlite_master`. No se añade ningún interruptor de
  fallo al código del Worker.
- `limits.cpu_ms` bajo (50 ms) en el Worker del ensayo.

### Costo del ensayo

| Fase | Peticiones | Filas escritas | Filas leídas | Costo |
|---|---|---|---|---|
| A (5 corridas + migraciones) | 0 al Worker | ≈ 1.000 | ≈ 5.000 | $0 |
| B (100 pares × 3 escenarios) | ≈ 600 + 600 al DO | ≈ 10.000 | ≈ 50.000 | $0 |

Supuesto S9: 20 escrituras medidas por Cobro (siembra + confirmación);
A = 5 pruebas × 20 × 5 corridas = 500, más migraciones; B = 300 Cobros ×
20 = 6.000, redondeado al alza. Lecturas: 5× las escrituras, con margen.
S10: la barrera del DO no escribe en su almacenamiento. Todo cabe en Free por día (F1, F3,
F11). Si se elige Workers Paid solo para el ensayo: $5 (un mes).

### Límites y parada

- Tope de uso: 50.000 filas escritas o 2.000 peticiones en total; revisar
  en Dashboard → D1 → Metrics tras cada corrida.
- Parar ante: un Pago o Reparto duplicado, estado parcial, un trigger que
  quede vivo, cualquier cargo distinto de $0 (o $5 si se eligió Paid),
  o cualquier acceso a un recurso que no sea del ensayo. Documentar el
  fallo reproducible y no reintentar a ciegas.

### Duración, responsable y retirada

- Ventana: 5 días hábiles desde la aprobación; A en 1 día, B en 2.
- Responsable: `FALTA` (dueño de la cuenta de Cloudflare; ejecuta login,
  creación y borrado). El agente prepara configuración y scripts.
- Retirada (mismo día del cierre): `wrangler delete` del Worker, `wrangler
  d1 delete economia-d1-ensayo`, borrar la app de Access y el token de
  servicio, revocar el token de API, quitar el binding `remote: true` del
  spike. Evidencia: listado de Workers y D1 de la cuenta sin `*-ensayo`.

## 6. Decisiones (2026-12-22)

- Volumen de referencia: 100 Pagos/mes. Supabase: se supone Pro con 2
  proyectos y sin PITR, así que el ahorro esperado es de unos $30/mes.
- Se sigue con la migración por unificar la operación, no por el ahorro;
  se reevalúa antes de portar Economía.
- Producción en Workers Paid ($5/mes).
- Fase A aprobada en una cuenta de Cloudflare aparte, en Free, con
  presupuesto de $0 a $5. El dueño de la cuenta crea la cuenta y el token y
  retira los recursos; el agente prepara la configuración y los scripts.
  La fase B requiere otra aprobación tras revisar A.
- Auth: Better Auth en el Worker; correo con Cloudflare Email Service
  (Resend Free si el beta preocupa). Antes del puerto, un spike corto
  medirá la CPU real del registro y el inicio de sesión.
- Lazefore pasa a una clave de API en vez de usuario y clave.
- Arranque limpio: no se migran usuarios ni hashes bcrypt.

## 7. Datos que siguen faltando

- Plan real de Supabase y de la cuenta de Cloudflare del portal.
- Eventos de Wompi por Pago y usuarios del portal (se usan S2 y S6).
