-- Records that a paid subscription is scheduled to end at the close of the
-- current period. Access is unchanged until Stripe reports the deletion.

alter table users
  add column if not exists cancel_at_period_end boolean not null default false;
