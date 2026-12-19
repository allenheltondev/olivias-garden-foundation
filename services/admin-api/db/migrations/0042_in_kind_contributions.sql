-- Donated goods, services and use of facilities, at fair market value.
-- Rows are immutable so a retried save can be matched exactly; corrections
-- void the original and record a new row.
create table if not exists in_kind_contributions (
  id uuid primary key,
  received_date date not null,
  donor_name text not null check (char_length(donor_name) between 1 and 200),
  donor_email text check (donor_email is null or char_length(donor_email) between 3 and 254),
  category text not null check (category in ('goods','services','facilities','other')),
  description text not null check (char_length(description) between 1 and 500),
  value_cents integer not null check (value_cents > 0),
  valuation_basis text not null check (char_length(valuation_basis) between 1 and 500),
  created_by text not null,
  created_at timestamptz not null default now()
);
create index if not exists in_kind_contributions_date_idx on in_kind_contributions (received_date, created_at);

-- The first void is final; the contribution stays readable.
create table if not exists in_kind_contribution_voids (
  contribution_id uuid primary key references in_kind_contributions(id),
  voided_by text not null,
  voided_at timestamptz not null default now()
);

-- When the donor was sent a written acknowledgment. Set once.
create table if not exists in_kind_contribution_acknowledgments (
  contribution_id uuid primary key references in_kind_contributions(id),
  acknowledged_on date not null,
  acknowledged_by text not null,
  acknowledged_at timestamptz not null default now()
);
