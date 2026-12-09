-- Seed program sponsorships (#456).
--
-- A sponsorship is an ordinary one-time donation (same Stripe checkout,
-- settlement, receipts and refunds) with its own donation_kind, so reports can
-- keep it apart from ordinary and pay-it-forward gifts without counting any
-- gift twice: a row has exactly one kind.
--
-- Fund treatment: the kind is an attribution tag for reporting, not a fund
-- restriction. No donation_events column designates or restricts how a gift
-- may be spent, and a sponsorship does not change that: it is general support
-- for the foundation, which intends it for the free seed program. Donor-facing
-- copy says exactly that and no more. If the foundation ever accepts restricted
-- gifts, that needs its own designation field and accounting policy.
--
-- Sponsor details are stored on the gift row beside the donor contact details
-- the table already holds, behind the same authorization (admin API only).
-- public_recognition_consent is the sponsor's separate, explicit yes to being
-- named publicly; it is false unless they said so, and nothing is published
-- from it automatically. Anonymous gifts store no organization name and no
-- consent.
alter table donation_events drop constraint if exists donation_events_donation_kind_check;
alter table donation_events
  add constraint donation_events_donation_kind_check
  check (donation_kind in ('standard', 'pay_it_forward', 'sponsorship'));

alter table donation_events
  add column if not exists sponsor_type text
    check (sponsor_type in ('individual', 'organization')),
  add column if not exists sponsor_organization_name text,
  add column if not exists public_recognition_consent boolean not null default false,
  -- Whether the donor chose anonymous giving (any kind). Reports count it
  -- without ever needing to know who gave.
  add column if not exists anonymous_donation boolean not null default false;

alter table donation_checkout_sessions drop constraint if exists donation_checkout_sessions_donation_kind_check;
alter table donation_checkout_sessions
  add constraint donation_checkout_sessions_donation_kind_check
  check (donation_kind in ('standard', 'pay_it_forward', 'sponsorship'));
