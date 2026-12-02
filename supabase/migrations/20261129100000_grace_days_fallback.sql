-- Si la fila de `settings` faltara, la gracia sería NULL y nada vencería:
-- se usa 3 días (el valor por defecto) como respaldo.
create or replace function public.installment_display_status(
  p_status text, p_due_date date, p_cancelled boolean
) returns text language sql stable set search_path = '' as $$
  select case
    when p_status = 'paid' then 'paid'
    when p_cancelled then 'voided'
    when p_status = 'pending'
      and p_due_date + coalesce((select grace_days from public.settings), 3)
        < (now() at time zone 'America/Bogota')::date then 'overdue'
    else p_status
  end
$$;
