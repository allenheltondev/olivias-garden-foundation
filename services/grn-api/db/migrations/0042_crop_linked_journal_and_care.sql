-- Optional, backward-compatible crop associations for private journal notes,
-- care reminders, and the immutable reminder completion history.
--
-- Semantics:
-- * The column is nullable everywhere. Rows written by older clients (and
--   every row that existed before this migration) stay garden-wide.
-- * Ownership is enforced by the API: a write only links a crop that belongs
--   to the same user, inside the same statement that writes the row.
-- * Deleting a grower crop unlinks (sets null) instead of deleting: notes,
--   photos, reminders, and completions stay in the garden-wide journal.
-- * A completion copies the reminder's crop at completion time, so care
--   history is a recorded fact rather than inferred from reminder titles.

alter table garden_journal_notes
  add column if not exists grower_crop_id uuid
    references grower_crop_library(id) on delete set null;

alter table reminder_rules
  add column if not exists grower_crop_id uuid
    references grower_crop_library(id) on delete set null;

alter table reminder_completions
  add column if not exists grower_crop_id uuid
    references grower_crop_library(id) on delete set null;

create index if not exists idx_garden_journal_notes_user_crop
  on garden_journal_notes(user_id, grower_crop_id, occurred_on desc, id desc)
  where deleted_at is null and grower_crop_id is not null;

create index if not exists idx_reminder_rules_crop
  on reminder_rules(grower_crop_id)
  where grower_crop_id is not null;

create index if not exists idx_reminder_completions_user_crop
  on reminder_completions(user_id, grower_crop_id, completed_at desc, id desc)
  where grower_crop_id is not null;
