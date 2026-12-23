-- 0043_users_cancel_at_period_end.sql
-- Records that a paid subscription is scheduled to cancel at period end.

begin;

alter table users
  add column if not exists cancel_at_period_end boolean not null default false;

commit;
