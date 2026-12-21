-- Lacre pasa a llamarse Lazefore: el `source` de sus cobros únicos, de sus
-- claves de idempotencia y de sus orígenes de retorno pasa de 'lacre' a
-- 'lazefore', y el aviso de pago sigue saliendo para sus cobros.

alter table public.charges drop constraint charges_source_check;
alter table public.charge_redirect_origins
  drop constraint charge_redirect_origins_source_check;

update public.charges set source = 'lazefore' where source = 'lacre';
update public.charge_requests set source = 'lazefore' where source = 'lacre';
update public.charge_redirect_origins set source = 'lazefore'
  where source = 'lacre';

alter table public.charges
  add constraint charges_source_check check (source in ('lazefore'));
alter table public.charge_redirect_origins
  add constraint charge_redirect_origins_source_check
  check (source in ('lazefore'));

drop trigger charges_paid_notification on public.charges;
create trigger charges_paid_notification
  after update of status on public.charges
  for each row
  when (new.status = 'paid' and old.status is distinct from 'paid'
    and new.source = 'lazefore')
  execute function public.queue_charge_paid_notification();
