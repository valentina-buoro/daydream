alter table public.orders
  add column subtotal_cents bigint,
  add column shipping_fee_cents bigint,
  add column shipping_zone text,
  add column quote_requested_at timestamptz;

update public.orders
set subtotal_cents = total_cents,
    shipping_fee_cents = 0,
    shipping_zone = 'legacy'
where subtotal_cents is null;

alter table public.orders
  alter column subtotal_cents set not null,
  alter column shipping_zone set not null,
  drop constraint if exists orders_payment_status_check,
  add constraint orders_payment_status_check
    check (payment_status in ('quote_required', 'pending', 'paid', 'expired', 'refunded')),
  add constraint orders_shipping_zone_check
    check (shipping_zone in ('toronto', 'gta', 'custom', 'legacy')),
  add constraint orders_shipping_fee_check
    check (shipping_fee_cents is null or shipping_fee_cents >= 0),
  add constraint orders_shipping_total_check
    check (total_cents = subtotal_cents + coalesce(shipping_fee_cents, 0));

drop function if exists public.create_customer_order(uuid, uuid, jsonb, text);

create function public.create_customer_order(
  customer_id uuid,
  request_key uuid,
  cart jsonb,
  customer_origin text,
  customer_shipping jsonb
)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  result public.orders;
  entry jsonb;
  product public.products;
  snapshots jsonb := '[]';
  subtotal bigint := 0;
  delivery_fee bigint;
  quantity integer;
  case_count integer := 0;
  normalized_city text;
  normalized_province text;
  delivery_zone text;
  initial_payment_status text;
begin
  if not exists(select 1 from public.customers where user_id = customer_id) then
    raise exception 'Customer access required';
  end if;
  if jsonb_typeof(cart) <> 'array' or jsonb_array_length(cart) = 0 or jsonb_array_length(cart) > 50 then
    raise exception 'Invalid cart';
  end if;
  if jsonb_typeof(customer_shipping) <> 'object' or jsonb_typeof(customer_shipping->'address') <> 'object' then
    raise exception 'Shipping address required';
  end if;

  normalized_city := lower(regexp_replace(trim(customer_shipping#>>'{address,city}'), '\s+', ' ', 'g'));
  normalized_province := lower(trim(customer_shipping#>>'{address,state}'));
  if normalized_province in ('on', 'ontario') and normalized_city in
    ('toronto', 'etobicoke', 'scarborough', 'north york', 'east york', 'york') then
    delivery_zone := 'toronto';
    delivery_fee := 2000;
    initial_payment_status := 'pending';
  elsif normalized_province in ('on', 'ontario') and normalized_city in
    ('ajax', 'aurora', 'brampton', 'brock', 'burlington', 'caledon', 'clarington',
     'east gwillimbury', 'georgina', 'halton hills', 'king', 'markham', 'milton',
     'mississauga', 'newmarket', 'oakville', 'oshawa', 'pickering', 'richmond hill',
     'scugog', 'uxbridge', 'vaughan', 'whitby', 'whitchurch-stouffville') then
    delivery_zone := 'gta';
    delivery_fee := 4000;
    initial_payment_status := 'pending';
  else
    delivery_zone := 'custom';
    delivery_fee := null;
    initial_payment_status := 'quote_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(customer_id::text || request_key::text, 0));
  select * into result from public.orders where user_id = customer_id and checkout_key = request_key;
  if found then return result; end if;
  if (select count(*) from jsonb_array_elements(cart)) <>
     (select count(distinct x->>'product_id') from jsonb_array_elements(cart) x) then
    raise exception 'Duplicate product';
  end if;
  for entry in select * from jsonb_array_elements(cart) loop
    if jsonb_typeof(entry->'quantity') <> 'number' or (entry->>'quantity') !~ '^[0-9]+$' then
      raise exception 'Invalid quantity';
    end if;
    quantity := (entry->>'quantity')::integer;
    if quantity < 1 or quantity > 1000 then raise exception 'Quantity must be between 1 and 1000'; end if;
    select * into product from public.products where id = (entry->>'product_id')::uuid and active for share;
    if not found then raise exception 'Product unavailable'; end if;
    subtotal := subtotal + product.price_cents::bigint * quantity;
    case_count := case_count + quantity;
    snapshots := snapshots || jsonb_build_array(jsonb_build_object(
      'product_id', product.id,
      'name', product.name,
      'price_cents', product.price_cents,
      'quantity', quantity,
      'cans_per_case', product.cans_per_case,
      'is_placeholder', product.is_placeholder
    ));
  end loop;
  if case_count < 10 then raise exception 'Minimum order is 10 cases'; end if;
  if subtotal + coalesce(delivery_fee, 0) > 99999999 then raise exception 'Order exceeds online checkout limit'; end if;

  insert into public.orders(
    user_id, checkout_key, checkout_origin, items, cases, subtotal_cents,
    shipping_fee_cents, shipping_zone, shipping_details, total_cents,
    payment_status, quote_requested_at
  ) values (
    customer_id, request_key, customer_origin, snapshots, case_count, subtotal,
    delivery_fee, delivery_zone, customer_shipping, subtotal + coalesce(delivery_fee, 0),
    initial_payment_status,
    case when initial_payment_status = 'quote_required' then now() else null end
  ) returning * into result;
  return result;
end;
$$;

revoke all on function public.create_customer_order(uuid, uuid, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_customer_order(uuid, uuid, jsonb, text, jsonb)
  to service_role;

create or replace function public.apply_order_payment(
  event_id text,
  order_id uuid,
  session_id text,
  amount bigint,
  payment_currency text,
  payment_intent text,
  shipping jsonb,
  event_kind text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare purchase public.orders;
begin
  if exists(select 1 from public.stripe_events where id = event_id) then return; end if;
  select * into strict purchase from public.orders where id = order_id for update;
  if purchase.stripe_session_id is not null and purchase.stripe_session_id <> session_id then
    raise exception 'Checkout session mismatch';
  end if;
  if purchase.total_cents <> amount or purchase.currency <> payment_currency then
    raise exception 'Payment amount mismatch';
  end if;
  insert into public.stripe_events(id) values(event_id) on conflict do nothing;
  if not found then return; end if;
  if event_kind = 'paid' then
    update public.orders set
      payment_status = 'paid',
      stripe_session_id = session_id,
      stripe_payment_intent_id = payment_intent,
      shipping_details = coalesce(shipping, shipping_details),
      paid_at = coalesce(paid_at, now()),
      updated_at = now()
    where id = order_id and payment_status in ('pending', 'expired');
  elsif event_kind = 'expired' then
    update public.orders set payment_status = 'expired', stripe_session_id = session_id, updated_at = now()
    where id = order_id and payment_status = 'pending';
  else
    raise exception 'Unsupported payment event';
  end if;
end;
$$;
