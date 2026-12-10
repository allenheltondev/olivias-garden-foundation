-- Contract probes for the optional crop associations added by migration 0042.

do $$
declare
  test_user_id uuid := gen_random_uuid();
  test_crop_id uuid := gen_random_uuid();
  linked_note_id uuid := gen_random_uuid();
  legacy_note_id uuid := gen_random_uuid();
  test_reminder_id uuid := gen_random_uuid();
  test_completion_id uuid := gen_random_uuid();
begin
  insert into users (id, email, user_type)
  values (test_user_id, 'crop-journal-migration-check@example.com', 'grower');

  insert into grower_crop_library (id, user_id, crop_name)
  values (test_crop_id, test_user_id, 'Migration check okra');

  -- Old clients keep writing notes without a crop.
  insert into garden_journal_notes (id, user_id, occurred_on, title)
  values (legacy_note_id, test_user_id, date '2026-07-14', 'Garden-wide note');

  insert into garden_journal_notes (id, user_id, occurred_on, title, photo_key, grower_crop_id)
  values (linked_note_id, test_user_id, date '2026-07-15', 'First pods',
          'journal-photos/' || test_user_id || '/photo', test_crop_id);

  insert into reminder_rules
    (id, user_id, title, reminder_type, cadence_days, start_date, timezone, next_run_at, grower_crop_id)
  values
    (test_reminder_id, test_user_id, 'Water okra', 'watering', 2, date '2026-07-14', 'UTC', now(), test_crop_id);

  insert into reminder_completions (id, reminder_id, user_id, grower_crop_id)
  select test_completion_id, id, user_id, grower_crop_id
    from reminder_rules
   where id = test_reminder_id;

  if not exists (
    select 1 from reminder_completions
     where id = test_completion_id and grower_crop_id = test_crop_id
  ) then
    raise exception 'completion should record the reminder crop at completion time';
  end if;

  if exists (
    select 1 from garden_journal_notes where id = legacy_note_id and grower_crop_id is not null
  ) then
    raise exception 'notes without a crop should stay garden-wide';
  end if;

  -- Deleting the crop unlinks history instead of deleting it.
  delete from grower_crop_library where id = test_crop_id;

  if not exists (
    select 1 from garden_journal_notes
     where id = linked_note_id and grower_crop_id is null and photo_key is not null
  ) then
    raise exception 'crop deletion should unlink, not delete, crop-linked notes';
  end if;
  if not exists (
    select 1 from reminder_rules where id = test_reminder_id and grower_crop_id is null
  ) then
    raise exception 'crop deletion should unlink crop-linked reminders';
  end if;
  if not exists (
    select 1 from reminder_completions where id = test_completion_id and grower_crop_id is null
  ) then
    raise exception 'crop deletion should unlink, not delete, care history';
  end if;

  delete from users where id = test_user_id;
end $$;
