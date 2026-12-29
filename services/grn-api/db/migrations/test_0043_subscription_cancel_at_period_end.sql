-- Contract probes for the scheduled-cancellation flag added by migration 0043.

do $$
declare
  test_user_id uuid := gen_random_uuid();
begin
  insert into users (id, email, user_type, tier, subscription_status, pro_expires_at)
  values (test_user_id, 'cancel-at-period-end-check@example.com', 'grower', 'pro', 'trialing',
          now() + interval '5 days');

  if (select subscription_cancel_at_period_end from users where id = test_user_id) then
    raise exception 'A subscription must not start out cancelled';
  end if;

  -- Scheduling a cancellation leaves the plan and its status alone.
  update users set subscription_cancel_at_period_end = true where id = test_user_id;

  if not exists (
    select 1 from users
     where id = test_user_id
       and subscription_cancel_at_period_end
       and tier = 'pro'
       and subscription_status = 'trialing'
       and pro_expires_at is not null
  ) then
    raise exception 'A cancelled trial must keep its plan until it expires';
  end if;

  delete from users where id = test_user_id;
end $$;
