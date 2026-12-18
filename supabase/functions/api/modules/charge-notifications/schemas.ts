import { z } from "zod";

// La tarea de cada minuto (pg_cron + pg_net) se identifica con el secreto
// compartido.
export const dispatchHeaders = z.object({
  "x-dispatch-secret": z.string().min(1),
});

// Resumen de un despacho: avisos enviados, recibidos por Lacre (2xx),
// fallidos (quedan para reintentar) y rechazados por Lacre (404 o 409, no se
// reintentan).
export type Dispatch = {
  sent: number;
  delivered: number;
  failed: number;
  rejected: number;
};
