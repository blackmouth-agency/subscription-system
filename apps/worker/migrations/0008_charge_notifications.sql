-- Aviso de pago a Lazefore (#80, lazefore#14). Cuando un cobro único de
-- Lazefore pasa a paid queda, en el mismo `batch` que lo paga
-- (src/modules/wompi/transactions.ts), un aviso pendiente. El Cron Trigger
-- de cada minuto lo envía firmado a Lazefore y lo reintenta, cada vez más
-- espaciado, hasta que responda 2xx (src/modules/charge-notifications/).
-- Si Lazefore lo rechaza (404 pedido desconocido, 409 monto distinto) es
-- una falla definitiva: no se reintenta y el admin la ve. Lazefore procesa
-- cada evento una sola vez (por su id).
create table charge_notifications (
  -- Es también el id del evento que recibe Lazefore.
  id text primary key,
  charge_id text not null references charges (id),
  -- El intento que pagó el cobro: un aviso por pago. Volver a pagar tras
  -- una anulación es otro intento y deja otro aviso.
  charge_attempt_id text not null unique references charge_attempts (id),
  -- El evento tal como se envía (sin la firma, que se calcula al enviar).
  payload text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  attempts integer not null default 0,
  -- Nulo cuando ya no se reintenta (entregado o fallido).
  next_attempt_at text default (strftime('%Y-%m-%dT%H:%M:%fZ')),
  last_attempt_at text,
  last_error text,
  delivered_at text,
  -- Lazefore lo rechazó: falla definitiva, ver `last_error`.
  failed_at text,
  check (failed_at is null
    or (next_attempt_at is null and delivered_at is null))
);

-- Los pendientes, en el orden en que tocan.
create index charge_notifications_due_idx
  on charge_notifications (next_attempt_at)
  where delivered_at is null and failed_at is null;
create index charge_notifications_charge_idx
  on charge_notifications (charge_id);
