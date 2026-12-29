-- Records that a paid subscription is set to end with its current period.
--
-- Kept apart from subscription_status, the way Stripe keeps it: a cancelled
-- trial is still trialing, and a cancelled plan is still active, until
-- pro_expires_at. Folding it into the status would take the plan (and the trial
-- countdown) away early.

alter table users
  add column if not exists subscription_cancel_at_period_end boolean not null default false;
