-- Partner outreach: private records by default. Only the public_partners view
-- below is read by the public site.
create table if not exists partners (
  id uuid primary key,
  org_name text not null check (char_length(org_name) between 1 and 200),
  -- Lowercase letters and digits only, for duplicate warnings.
  org_name_key text not null,
  contact_name text,
  contact_email text,
  contact_phone text,
  mailing_address jsonb,
  garden_location jsonb,
  website_url text,
  social_urls text[] not null default '{}',
  -- Website and (non-webmail) email domains, for duplicate warnings.
  domains text[] not null default '{}',
  primary_type text not null check (primary_type in ('satellite_grower','community_garden','school','food_pantry',
    'animal_sanctuary','seed_donor','nonprofit','for_profit_resource_sharer')),
  tags text[] not null default '{}' check (tags <@ array['satellite_grower','community_garden','school','food_pantry',
    'animal_sanctuary','seed_donor','nonprofit','for_profit_resource_sharer']::text[]),
  status text not null default 'prospect' check (status in ('prospect','contacted','replied','pack_sent','listed',
    'active_satellite','declined','paused','inactive')),
  source text not null check (source in ('inbound','outbound','referral')),
  source_detail text,
  notes text,
  reply_summary text,
  our_commitments text,
  their_commitments text,
  follow_up_on date,
  follow_up_owner text,
  sign jsonb not null default '{}',
  listing jsonb not null default '{}',

  -- What the partner approved for publication. Nothing here is copied from the
  -- private fields above.
  public_display boolean not null default false,
  public_map boolean not null default false,
  public_before_listed boolean not null default false,
  public_name text,
  public_city text,
  public_region text,
  public_country text,
  public_blurb text,
  public_website_url text,
  public_map_precision text check (public_map_precision in ('city','exact')),
  public_lat double precision check (public_lat between -90 and 90),
  public_lng double precision check (public_lng between -180 and 180),
  public_granted_on date,
  public_granted_by text,

  create_hash text not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Nothing is public without a recorded approval.
  constraint partners_public_approval check (not (public_display or public_map)
    or (public_granted_on is not null and public_granted_by is not null and public_name is not null)),
  constraint partners_public_pin check (not public_map
    or (public_lat is not null and public_lng is not null and public_map_precision is not null))
);
create index if not exists partners_follow_up_idx on partners (follow_up_on) where follow_up_on is not null;
create index if not exists partners_org_name_key_idx on partners (org_name_key);

-- Append only.
create table if not exists partner_status_history (
  id bigint generated always as identity primary key,
  partner_id uuid not null references partners(id),
  from_status text,
  to_status text not null,
  note text,
  actor text not null,
  channel text not null check (channel in ('admin','mcp')),
  changed_at timestamptz not null default now()
);
create index if not exists partner_status_history_partner_idx on partner_status_history (partner_id, id);

-- Ids come from the caller, so a retried save is applied once.
create table if not exists partner_outreach (
  id uuid primary key,
  partner_id uuid not null references partners(id),
  occurred_on date not null,
  channel text not null check (channel in ('email','call','in_person')),
  direction text not null check (direction in ('inbound','outbound')),
  summary text not null,
  next_step text,
  created_by text not null,
  created_at timestamptz not null default now()
);
create index if not exists partner_outreach_partner_idx on partner_outreach (partner_id, occurred_on);

create table if not exists partner_packs (
  id uuid primary key,
  partner_id uuid not null references partners(id),
  sent_on date not null,
  carrier text,
  tracking text,
  -- [{ crop, variety, quantity, source: harvested | donated }]
  contents jsonb not null,
  extra_packets integer check (extra_packets >= 0),
  cards text[] not null default '{}',
  created_by text not null,
  created_at timestamptz not null default now()
);
create index if not exists partner_packs_partner_idx on partner_packs (partner_id, sent_on);

-- One commitment per partner and growing year.
create table if not exists partner_satellite_commitments (
  partner_id uuid not null references partners(id),
  season integer not null check (season between 2000 and 2100),
  status text not null check (status in ('asked','agreed','declined','active','completed')),
  plants_committed integer check (plants_committed >= 0),
  variety text,
  expected_return text,
  return_method text,
  returned_on date,
  quantity_received text,
  quality_notes text,
  isolation_notes text,
  updated_at timestamptz not null default now(),
  primary key (partner_id, season)
);

-- Append only: who changed what, from where.
create table if not exists partner_audit_log (
  id bigint generated always as identity primary key,
  partner_id uuid not null references partners(id),
  action text not null,
  changes jsonb not null,
  actor text not null,
  channel text not null check (channel in ('admin','mcp')),
  correlation_id text,
  created_at timestamptz not null default now()
);
create index if not exists partner_audit_log_partner_idx on partner_audit_log (partner_id, id);

-- The only source for the public site, and the one place that decides who is
-- public. It has no private column. For-profit resource sharers never appear:
-- they are not partners or endorsements.
create or replace view public_partners as
select g.id, g.primary_type as type, g.public_name as name, g.public_city as city, g.public_region as region,
  g.public_country as country, g.public_blurb as blurb, g.public_website_url as website_url,
  g.public_display as on_partners_page, g.public_map as on_map,
  case when g.public_map then g.public_lat end as lat,
  case when g.public_map then g.public_lng end as lng
from partners g
where (g.public_display or g.public_map)
  and g.primary_type <> 'for_profit_resource_sharer'
  and not ('for_profit_resource_sharer' = any(g.tags))
  and (g.status in ('listed','active_satellite')
    or (g.public_before_listed and g.status in ('prospect','contacted','replied','pack_sent')));
