-- 0043_subscription_cancel_state.sql
-- Records that a paid plan will end instead of renewing.
--
-- After a cancellation Stripe keeps the subscription active (or trialing) until
-- the period ends. This is therefore a flag beside subscription_status rather
-- than another status: tier, subscription_status and pro_expires_at keep
-- describing the access the grower still has until then.

alter table users
  add column if not exists subscription_cancel_at_period_end boolean not null default false;
