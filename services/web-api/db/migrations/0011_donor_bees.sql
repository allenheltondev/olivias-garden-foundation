-- Keep completion independent of Stripe settlement and refund updates.
create table if not exists donor_bee_cuts (
  donation_id uuid primary key references donation_events(id) on delete cascade,
  cut_at timestamptz not null default now()
);

-- Anchor each bee to the first eligible record, even after a refund.
-- Include historical and future gifts without a webhook or a backfill.
create or replace view donor_bees as
with gifts as (
  select id, received_at, coalesce(paid_at, received_at) as paid,
         coalesce(nullif(trim(sponsor_organization_name), ''), nullif(trim(donor_name), '')) as name,
         coalesce('email:' || nullif(lower(trim(donor_email)), ''),
                  'user:' || user_id::text, 'customer:' || stripe_customer_id,
                  'subscription:' || stripe_subscription_id, 'gift:' || id::text) as donor,
         payment_status = 'paid' and amount_cents > refunded_amount_cents as active
    from donation_events
   where payment_status in ('paid', 'refunded') and not anonymous_donation
     and (donation_kind <> 'sponsorship' or public_recognition_consent)
), grouped as (
  select first_value(id) over (partition by donor, lower(name) order by received_at, id) as anchor,
         name, paid, active
    from gifts where name is not null
)
select distinct on (anchor) anchor as id, name, paid as first_paid_at
  from grouped where active
 order by anchor, paid, name;
