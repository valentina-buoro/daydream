alter table public.orders
  add column stripe_invoice_id text,
  add column hosted_invoice_url text,
  add column invoice_pdf_url text;

create table public.order_invoice_deliveries (
  order_id uuid not null references public.orders(id) on delete cascade,
  recipient text not null check (recipient in ('customer', 'admin')),
  reserved_at timestamptz,
  sent_at timestamptz,
  last_error text,
  primary key (order_id, recipient)
);

alter table public.order_invoice_deliveries enable row level security;
revoke all on public.order_invoice_deliveries from public, anon, authenticated;
grant all on public.order_invoice_deliveries to service_role;

-- Claim each recipient separately so webhook retries can resume a partial
-- delivery without sending the successful recipient another invoice.
create function public.reserve_order_invoice_delivery(
  paid_order_id uuid,
  delivery_recipient text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare affected_rows integer := 0;
begin
  if delivery_recipient not in ('customer', 'admin') then
    raise exception 'Invalid invoice recipient';
  end if;
  if not exists (
    select 1 from public.orders
    where id = paid_order_id and payment_status = 'paid'
  ) then
    return false;
  end if;

  insert into public.order_invoice_deliveries as deliveries (
    order_id,
    recipient,
    reserved_at
  )
  values (paid_order_id, delivery_recipient, now())
  on conflict (order_id, recipient) do update
    set reserved_at = excluded.reserved_at,
        last_error = null
    where deliveries.sent_at is null
      and (
        deliveries.reserved_at is null
        or deliveries.reserved_at <= now() - interval '5 minutes'
      );

  get diagnostics affected_rows = row_count;
  return affected_rows > 0;
end;
$$;

revoke all on function public.reserve_order_invoice_delivery(uuid, text)
  from public, anon, authenticated;
grant execute on function public.reserve_order_invoice_delivery(uuid, text)
  to service_role;
