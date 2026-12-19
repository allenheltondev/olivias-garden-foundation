-- Keep the original entry immutable so retries of the original save still match.
create table if not exists finance_entry_receipts (
  entry_id uuid primary key references finance_entries(id),
  receipt bytea not null check (octet_length(receipt) between 1 and 2097152),
  attached_by text not null,
  attached_at timestamptz not null default now()
);
