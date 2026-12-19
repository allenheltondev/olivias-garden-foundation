begin;

-- Store the actual inscription once. Editing either list only affects future bees.
alter table donation_events
  add column if not exists bee_nickname text,
  add column if not exists bee_dedication_blank boolean;

create or replace function random_bee_nickname() returns text
language sql volatile as $$
  select 'Anonymous • ' || firsts[1 + floor(random() * cardinality(firsts))::int]
         || ' ' || lasts[1 + floor(random() * cardinality(lasts))::int]
    from (select array['Bumble','Honey','Sunny','Pip','Clover','Posy','Buzzy','Daisy'] as firsts,
                 array['McShy','Houdini','Wiggles','Bloom','Pollen','Buzz','Sprout','Doodle'] as lasts) names
$$;

-- Older forms sent this literal for a blank field. New forms omit blank
-- dedications, so even an explicit "Anonymous donor" is preserved going forward.
update donation_events
   set bee_dedication_blank = coalesce(trim(dedication_name), '') in ('', 'Anonymous donor')
 where anonymous_donation and donation_kind <> 'sponsorship'
   and stripe_invoice_id is null and bee_dedication_blank is null;

update donation_events set bee_nickname = random_bee_nickname()
 where bee_dedication_blank and bee_nickname is null;

create or replace function assign_bee_nickname() returns trigger
language plpgsql as $$
begin
  if new.anonymous_donation and new.donation_kind <> 'sponsorship'
     and new.stripe_invoice_id is null then
    new.bee_dedication_blank := nullif(trim(new.dedication_name), '') is null;
    if new.bee_dedication_blank then
      new.bee_nickname := random_bee_nickname();
    end if;
  end if;
  return new;
end
$$;

create or replace trigger assign_bee_nickname before insert on donation_events
for each row execute function assign_bee_nickname();

-- Read the original inscription even for historical renewals that omitted the
-- anonymous flag or used a different billing email. Never group by nickname.
create or replace view donor_bees as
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
  select i.id, i.received_at, i.paid, i.active,
         case when s.stripe_subscription_id is null then i.name else s.name end as name,
         coalesce(s.donor, i.donor) as donor
    from inscriptions i left join subscriptions s
      on i.stripe_invoice_id is not null and i.stripe_subscription_id = s.stripe_subscription_id
   where i.payment_status in ('paid', 'refunded')
), grouped as (
  select first_value(id) over (partition by donor, lower(name) order by received_at, id) as anchor,
         name, paid, active
    from gifts where name is not null
)
select distinct on (anchor) anchor as id, name, paid as first_paid_at
  from grouped where active
 order by anchor, paid, name;

commit;
