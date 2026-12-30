-- Money donations received by hand or in the mail. Stripe donations stay in
-- donation_events. Rows are immutable so a retried save can be matched exactly;
-- corrections void the original and record a new row.
create table if not exists offline_donations (
  id uuid primary key,
  received_date date not null,
  amount_cents integer not null check (amount_cents > 0),
  method text not null check (method in ('cash','check','other')),
  check_number text check (check_number is null or (method = 'check' and char_length(check_number) between 1 and 50)),
  -- No name means the gift was anonymous.
  donor_name text check (donor_name is null or char_length(donor_name) between 1 and 200),
  donor_email text check (donor_email is null or (donor_name is not null and char_length(donor_email) between 3 and 254)),
  note text check (note is null or char_length(note) between 1 and 500),
  created_by text not null,
  created_at timestamptz not null default now()
);
create index if not exists offline_donations_date_idx on offline_donations (received_date, created_at);

-- The first void is final; the donation stays readable.
create table if not exists offline_donation_voids (
  donation_id uuid primary key references offline_donations(id),
  voided_by text not null,
  voided_at timestamptz not null default now()
);

-- When the donor was sent a written acknowledgment. Set once.
create table if not exists offline_donation_acknowledgments (
  donation_id uuid primary key references offline_donations(id),
  acknowledged_on date not null,
  acknowledged_by text not null,
  acknowledged_at timestamptz not null default now()
);
