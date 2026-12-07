-- Pay-it-forward reporting (#454).
--
-- Checkout sessions started for a pay-it-forward gift. A session only reaches
-- donation_events once Stripe completes it, so without this table a session
-- the donor abandoned leaves no trace and checkout completion can't be
-- measured. Written when web-api creates the session and again, as a
-- backstop, when Stripe reports it expired; keyed by session id so retries
-- and replays add nothing. Holds no personal data.
create table if not exists donation_checkout_sessions (
  stripe_checkout_session_id text primary key,
  donation_kind text not null check (donation_kind in ('standard', 'pay_it_forward')),
  seed_request_ref text,
  amount_cents integer check (amount_cents >= 0),
  created_at timestamptz not null default now(),
  expired_at timestamptz
);

create index if not exists idx_donation_checkout_sessions_seed_request_ref
  on donation_checkout_sessions(seed_request_ref)
  where seed_request_ref is not null;

-- Stripe's processing fee for a settled gift, from the charge's balance
-- transaction. Null when it hasn't been read (older gifts, or Stripe
-- couldn't be reached at settlement); reports estimate those and say so.
alter table donation_events
  add column if not exists stripe_fee_cents integer check (stripe_fee_cents >= 0);
