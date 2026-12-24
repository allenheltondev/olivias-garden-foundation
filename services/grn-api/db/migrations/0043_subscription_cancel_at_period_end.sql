-- 0043_subscription_cancel_at_period_end.sql
-- Records that a subscription is scheduled to cancel at period end.
--
-- Semantics:
-- * Tier and subscription_status are deliberately left unchanged when the
--   flag is set: access continues until the period ends, and the Stripe
--   webhook stays the source of truth for the eventual downgrade to free.
-- * The flag makes POST /billing/cancel-subscription idempotent: a repeat
--   call returns the same result without calling Stripe again.

begin;

alter table users
  add column if not exists cancel_at_period_end boolean not null default false;

commit;
