-- Contract probes for the cancel flag added by migration 0043.

do $$
declare
  test_user_id uuid := gen_random_uuid();
begin
  -- Writers that do not know the column must leave the plan renewing.
  insert into users (id, email, tier, subscription_status, pro_expires_at)
  values (test_user_id, 'cancel-state-migration-check@example.com', 'pro', 'trialing', now() + interval '5 days');

  if exists (
    select 1 from users where id = test_user_id and subscription_cancel_at_period_end
  ) then
    raise exception 'a subscription should renew until it is cancelled';
  end if;

  -- "Unknown" is not a state the API can report.
  begin
    update users set subscription_cancel_at_period_end = null where id = test_user_id;
    raise exception 'subscription_cancel_at_period_end should reject null';
  exception
    when not_null_violation then
      null; -- expected
  end;

  delete from users where id = test_user_id;
end $$;
