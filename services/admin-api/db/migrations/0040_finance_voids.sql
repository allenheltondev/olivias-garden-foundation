-- Preserve the original entry and receipt; the first void is immutable.
create table if not exists finance_entry_voids (
  entry_id uuid primary key references finance_entries(id),
  voided_by text not null,
  voided_at timestamptz not null default now()
);
