create table if not exists finance_entries (
  id uuid primary key,
  kind text not null check (kind in ('income','expense')),
  entry_date date not null,
  description text not null,
  amount_cents integer not null check (amount_cents > 0),
  receipt bytea check (receipt is null or (kind = 'expense' and octet_length(receipt) <= 2097152)),
  created_by text not null,
  created_at timestamptz not null default now()
);
create index if not exists finance_entries_date_idx on finance_entries (entry_date, created_at);
