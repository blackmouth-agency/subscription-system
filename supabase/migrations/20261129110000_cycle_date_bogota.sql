-- `current_date` es la fecha UTC: de 7 p. m. a medianoche en Bogotá ya es el
-- día siguiente. El día de cobro por defecto es el de Bogotá.
alter table public.subscriptions
  alter column cycle_date set default (now() at time zone 'America/Bogota')::date;
