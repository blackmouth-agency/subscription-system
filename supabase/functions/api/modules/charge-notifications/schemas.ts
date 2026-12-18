import { z } from "zod";

// La tarea de cada minuto (pg_cron + pg_net) se identifica con el secreto
// compartido.
export const dispatchHeaders = z.object({
  "x-dispatch-secret": z.string().min(1),
});

// Resumen de un despacho: avisos enviados, recibidos por Lacre (2xx) y
// fallidos (quedan para reintentar).
export type Dispatch = { sent: number; delivered: number; failed: number };
