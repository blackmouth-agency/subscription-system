# Las tareas periódicas corren por Cron Triggers directos, sin endpoints

Las Mensualidades (00:00 de Bogotá), la conciliación con Wompi (01:00) y el
envío de avisos a Lazefore (cada minuto) los dispara un Cron Trigger del
Worker (`triggers.crons` y `scheduled` en `src/index.ts`), que llama al
mismo código que usan las rutas. En Supabase, `pg_cron` llamaba por HTTP a
endpoints protegidos con un secreto. Se eligió así porque el Cron Trigger
corre dentro del Worker: no hace falta exponer una ruta ni guardar otro
secreto (`WOMPI_RECONCILE_SECRET`, `CHARGE_NOTIFICATIONS_SECRET`).

## Considered Options

- **Endpoints HTTP con secreto llamados por el cron:** como en Supabase;
  más superficie y un secreto más por ambiente.
- **Queues o Durable Objects para los avisos:** reintentos y orden más
  finos, pero más piezas para un volumen bajo.

## Consequences

- Las pruebas disparan los crons con `worker.scheduled` (vitest) o
  `/cdn-cgi/local/scheduled` (Playwright).
- Una corrida que falla queda en el log y la siguiente recupera: cada
  tarea es idempotente.
- Sin `LAZEFORE_EVENTS_URL` o su secreto, el cron de cada minuto falla y
  lo deja en el log.
- La conciliación manual sigue siendo una ruta de admin
  (`POST /api/wompi/reconcile`) con el mismo código.
