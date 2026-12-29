-- 0043_subscription_cancel_state.sql
-- Remembers that a paid plan has been cancelled but is still running.
--
-- Stripe's `cancel_at_period_end = true` leaves the subscription active (or
-- trialing) until the period ends, so `subscription_status` cannot carry this:
-- the grower keeps their tier and status, and only stops renewing. The date it
-- ends is the period end already stored in `pro_expires_at`.

begin;

alter table users
  add column if not exists subscription_cancel_at_period_end boolean not null default false;

commit;
