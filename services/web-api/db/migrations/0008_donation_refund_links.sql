-- Refund matching for donations (#424, #454).
--
-- Kept apart from 0007 on purpose: 0007 had already run on staging before
-- these tables were added, and the migration runner skips a file it has
-- recorded. Both statements are safe on a fresh database and on one where an
-- earlier revision created them.

-- Refunds Stripe has reported, by payment intent, whether or not the gift
-- they belong to has settled yet. Events arrive in any order: a refund can
-- land before the paid checkout or invoice it reverses, so it is kept here
-- and applied when the gift settles. Holds the cumulative amount Stripe
-- reported (charge.amount_refunded). Rows that never match a donation
-- belong to other charges on the shared bus (store orders) and are inert.
create table if not exists donation_refunds (
  stripe_payment_intent_id text primary key,
  amount_refunded_cents integer not null default 0 check (amount_refunded_cents >= 0),
  fully_refunded boolean not null default false,
  last_stripe_event_id text,
  updated_at timestamptz not null default now()
);

-- A Garden Club checkout session has no payment intent of its own: the
-- subscription's first invoice holds the payment. The first invoice's payment
-- intent is kept here by subscription so it can be linked to the checkout
-- donation whichever event arrives first, letting refunds of the first month
-- find it.
create table if not exists donation_subscription_first_payments (
  stripe_subscription_id text primary key,
  stripe_payment_intent_id text not null,
  stripe_invoice_id text,
  created_at timestamptz not null default now()
);
