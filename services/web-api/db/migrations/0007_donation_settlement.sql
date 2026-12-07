-- Paid-only donation settlement (#424) and pay-it-forward gifts (#454).
--
-- A Checkout Session can complete before its money arrives (bank debits and
-- other delayed methods report payment_status = 'unpaid'). Such a gift is
-- recorded as 'pending' and only counts once Stripe reports it paid. Every
-- row recorded before this migration came from a completed checkout or a
-- paid invoice, so existing rows are 'paid'.
alter table donation_events
  add column if not exists payment_status text not null default 'paid'
    check (payment_status in ('pending', 'paid', 'failed', 'refunded')),
  add column if not exists paid_at timestamptz,
  add column if not exists failed_at timestamptz,
  add column if not exists refunded_amount_cents integer not null default 0
    check (refunded_amount_cents >= 0),
  add column if not exists refunded_at timestamptz,
  add column if not exists donation_kind text not null default 'standard'
    check (donation_kind in ('standard', 'pay_it_forward')),
  add column if not exists seed_request_ref text;

update donation_events
   set paid_at = coalesce(paid_at, received_at)
 where payment_status = 'paid'
   and paid_at is null;

create index if not exists idx_donation_events_checkout_session
  on donation_events(stripe_checkout_session_id)
  where stripe_checkout_session_id is not null;

create index if not exists idx_donation_events_payment_intent
  on donation_events(stripe_payment_intent_id)
  where stripe_payment_intent_id is not null;

create index if not exists idx_donation_events_kind_paid
  on donation_events(donation_kind, paid_at)
  where payment_status in ('paid', 'refunded');

create index if not exists idx_donation_events_seed_request_ref
  on donation_events(seed_request_ref)
  where seed_request_ref is not null;
