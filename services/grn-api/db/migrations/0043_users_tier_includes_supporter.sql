-- 0043_users_tier_includes_supporter.sql
-- Ensure the users.tier check constraint accepts 'supporter'.
-- Migration 0026 already widened the constraint, but this forward-fix
-- keeps environments that missed it consistent now that the billing
-- webhook can write tier='supporter'.

begin;

do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conname = 'users_tier_check'
      and conrelid = 'users'::regclass
  ) then
    alter table users drop constraint users_tier_check;
  end if;
end $$;

alter table users
  add constraint users_tier_check
  check (tier in ('free', 'supporter', 'pro'));

commit;
