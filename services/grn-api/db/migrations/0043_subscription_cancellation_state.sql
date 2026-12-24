-- 0043_subscription_cancellation_state.sql
-- Records a scheduled subscription cancellation (cancel at period end) on the
-- user row. Tier and pro_expires_at are deliberately left untouched by the
-- cancel endpoint: access stays until the period end, and the Stripe webhook
-- applies the eventual tier change when the subscription actually ends.

begin;

alter table users
  add column if not exists subscription_cancel_at_period_end boolean not null default false,
  add column if not exists subscription_cancel_scheduled_at timestamptz;

commit;
