begin;

-- Prevent status changes while moving cuts from the previous receipt-based IDs.
lock table donor_bee_cuts in share row exclusive mode;

-- A checkout that settles late must not displace the first paid gift.
-- Keep refunded gifts in the window so refunds cannot change a bee's ID.
create or replace view donor_bee_members as
with inscriptions as (
  select id, stripe_subscription_id, stripe_invoice_id, received_at,
         coalesce(paid_at, received_at) as paid,
         payment_status = 'paid' and amount_cents > refunded_amount_cents as active,
         case
           when donation_kind = 'sponsorship' then
             case when public_recognition_consent and not anonymous_donation
                  then coalesce(nullif(trim(sponsor_organization_name), ''), nullif(trim(donor_name), '')) end
           when anonymous_donation and bee_dedication_blank then bee_nickname
           when anonymous_donation then nullif(trim(dedication_name), '')
           else coalesce(nullif(trim(dedication_name), ''), nullif(trim(donor_name), ''))
         end as name,
         case when anonymous_donation then 'anonymous:' || id::text
              else coalesce('email:' || nullif(lower(trim(donor_email)), ''),
                            'user:' || user_id::text, 'customer:' || stripe_customer_id,
                            'subscription:' || stripe_subscription_id, 'gift:' || id::text)
         end as donor,
         payment_status
    from donation_events
), subscriptions as (
  select distinct on (stripe_subscription_id) stripe_subscription_id, donor, name
    from inscriptions
   where stripe_subscription_id is not null and stripe_invoice_id is null
   order by stripe_subscription_id, received_at, id
), gifts as (
  select i.id, i.paid, i.active,
         case when s.stripe_subscription_id is null then i.name else s.name end as name,
         coalesce(s.donor, i.donor) as donor
    from inscriptions i left join subscriptions s
      on i.stripe_invoice_id is not null and i.stripe_subscription_id = s.stripe_subscription_id
   where i.payment_status in ('paid', 'refunded')
)
select id as donation_id,
       first_value(id) over (partition by donor, lower(name) order by paid, id) as anchor,
       name, paid, active
  from gifts where name is not null;

-- Some signs may have been marked cut under both IDs. Keep the earliest cut.
with moved as (
  delete from donor_bee_cuts c using donor_bee_members m
   where c.donation_id = m.donation_id and c.donation_id <> m.anchor
   returning m.anchor, c.cut_at
)
insert into donor_bee_cuts (donation_id, cut_at)
select anchor, min(cut_at) from moved group by anchor
on conflict (donation_id) do update
  set cut_at = least(donor_bee_cuts.cut_at, excluded.cut_at);

create or replace view donor_bees as
select distinct on (anchor) anchor as id, name, paid as first_paid_at
  from donor_bee_members where active
 order by anchor, paid, donation_id;

commit;
