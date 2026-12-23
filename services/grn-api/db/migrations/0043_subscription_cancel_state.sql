-- Migration: record scheduled subscription cancellation
--
-- POST /billing/cancel-subscription asks Stripe to cancel at period end. The
-- grower keeps their tier until then, so the cancel intent is stored here to
-- make repeat calls idempotent and let the app show a "scheduled" state.

begin;

alter table users
  add column if not exists cancel_at_period_end boolean not null default false;

commit;
