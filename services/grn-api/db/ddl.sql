-- ============================
-- Extensions
-- ============================
create extension if not exists pgcrypto; -- gen_random_uuid()
create extension if not exists citext;

-- ============================
-- Enums
-- ============================
do $$ begin
  create type units_system as enum ('imperial', 'metric');
exception when duplicate_object then null; end $$;

do $$ begin
  create type visibility_scope as enum ('private', 'local', 'public');
exception when duplicate_object then null; end $$;

do $$ begin
  create type grower_crop_status as enum ('interested', 'planning', 'growing', 'paused');
exception when duplicate_object then null; end $$;

do $$ begin
  create type listing_status as enum ('active', 'pending', 'claimed', 'expired', 'completed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type request_status as enum ('open', 'matched', 'closed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type claim_status as enum ('pending', 'confirmed', 'completed', 'cancelled', 'no_show');
exception when duplicate_object then null; end $$;

do $$ begin
  create type contact_preference as enum ('app_message', 'phone', 'knock');
exception when duplicate_object then null; end $$;

do $$ begin
  create type pickup_disclosure_policy as enum ('immediate', 'after_confirmed', 'after_accepted');
exception when duplicate_object then null; end $$;

do $$ begin
  create type rating_context as enum ('as_giver', 'as_receiver');
exception when duplicate_object then null; end $$;

do $$ begin
  create type report_reason as enum ('spam', 'inappropriate', 'safety_concern', 'other');
exception when duplicate_object then null; end $$;

do $$ begin
  create type report_status as enum ('pending', 'reviewed', 'resolved');
exception when duplicate_object then null; end $$;

-- Units for listings/requests: keep flexible as text for now.
-- If you want strictness, switch to enum later.
-- create type quantity_unit as enum ('bunch','lb','bag','each','unspecified');

-- ============================
-- Timestamp helper (optional)
-- ============================
-- You can add triggers later to maintain updated_at; starting simple here.

-- ============================
-- USERS
-- ============================
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email citext unique,
  display_name text,
  is_verified boolean not null default false,
  user_type text check (user_type in ('grower', 'gatherer')),
  onboarding_completed boolean not null default false,
  tier text not null default 'free' check (tier in ('free', 'pro')),
  subscription_status text not null default 'none' check (subscription_status in ('none', 'trialing', 'active', 'past_due', 'canceled')),
  pro_expires_at timestamptz,
  stripe_customer_id text,
  stripe_subscription_id text,
  stripe_last_event_created bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists idx_users_deleted_at on users(deleted_at);
create index if not exists idx_users_user_type on users(user_type) where user_type is not null;
create index if not exists idx_users_tier on users(tier);
create index if not exists idx_users_subscription_status on users(subscription_status);
create unique index if not exists idx_users_stripe_customer_id
  on users(stripe_customer_id)
  where stripe_customer_id is not null;
create unique index if not exists idx_users_stripe_subscription_id
  on users(stripe_subscription_id)
  where stripe_subscription_id is not null;

create table if not exists reminder_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null,
  reminder_type text not null check (reminder_type in ('watering', 'harvest', 'checkin', 'custom')),
  cadence_days integer not null check (cadence_days between 1 and 365),
  start_date date not null,
  timezone text not null default 'UTC',
  status text not null default 'active' check (status in ('active', 'paused')),
  next_run_at timestamptz not null,
  last_run_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists idx_reminder_rules_user_status_next
  on reminder_rules(user_id, status, next_run_at)
  where deleted_at is null;

create table if not exists reminder_dispatches (
  id bigserial primary key,
  reminder_rule_id uuid not null references reminder_rules(id) on delete cascade,
  scheduled_for timestamptz not null,
  dispatched_at timestamptz,
  delivery_status text not null default 'queued' check (delivery_status in ('queued', 'sent', 'failed')),
  created_at timestamptz not null default now()
);

create index if not exists idx_reminder_dispatches_rule_scheduled
  on reminder_dispatches(reminder_rule_id, scheduled_for desc);

create table if not exists agent_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  schedule_cron text not null,
  instruction text not null,
  status text not null default 'active' check (status in ('active', 'paused')),
  last_run_at timestamptz,
  next_run_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists idx_agent_tasks_user_status_next
  on agent_tasks(user_id, status, next_run_at)
  where deleted_at is null;

create table if not exists agent_task_runs (
  id bigserial primary key,
  agent_task_id uuid not null references agent_tasks(id) on delete cascade,
  run_status text not null check (run_status in ('queued', 'running', 'succeeded', 'failed')),
  output jsonb,
  error_message text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_agent_task_runs_task_created
  on agent_task_runs(agent_task_id, created_at desc);

create table if not exists ai_usage_events (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  feature_key text not null,
  model_id text not null,
  estimated_tokens integer not null default 0,
  estimated_cost_usd numeric(10, 4) not null default 0,
  status text not null check (status in ('allowed', 'blocked')),
  reason text,
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_usage_events_user_created
  on ai_usage_events(user_id, created_at desc);

create index if not exists idx_ai_usage_events_feature_created
  on ai_usage_events(feature_key, created_at desc);

create table if not exists pro_analytics_events (
  id bigserial primary key,
  user_id uuid references users(id) on delete set null,
  event_name text not null,
  event_source text not null default 'backend',
  metadata jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_pro_analytics_events_name_time
  on pro_analytics_events(event_name, occurred_at desc);

create index if not exists idx_pro_analytics_events_user_time
  on pro_analytics_events(user_id, occurred_at desc)
  where user_id is not null;

create table if not exists stripe_webhook_events (
  id text primary key,
  event_type text not null,
  created_unix bigint not null,
  processed_at timestamptz not null default now()
);

create table if not exists stripe_webhook_failures (
  id bigserial primary key,
  event_id text,
  event_type text,
  reason text not null,
  payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_stripe_webhook_failures_created_at
  on stripe_webhook_failures(created_at desc);

-- Cached rating summary (derived, but stored)
create table if not exists user_rating_summary (
  user_id uuid primary key references users(id) on delete cascade,
  avg_score numeric(3,2) not null default 0.00,
  rating_count integer not null default 0,
  updated_at timestamptz not null default now(),
  constraint user_rating_summary_nonneg check (rating_count >= 0),
  constraint user_rating_summary_avg_range check (avg_score >= 0 and avg_score <= 5)
);

-- ============================
-- GROWER PROFILES
-- ============================
create table if not exists grower_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  home_zone text, -- e.g. "8a"
  address text,
  geo_key text,   -- geohash
  lat double precision,
  lng double precision,
  share_radius_km double precision not null default 5.0,
  is_organization boolean not null default false,
  organization_name text,
  units units_system not null default 'imperial',
  locale text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint grower_profiles_radius_positive check (share_radius_km > 0),
  constraint grower_profiles_address_nonempty check (address is null or length(btrim(address)) > 0),
  constraint grower_profiles_organization_name_nonempty check (
    organization_name is null or length(btrim(organization_name)) > 0
  ),
  constraint grower_profiles_organization_requires_name check (
    is_organization = false or organization_name is not null
  ),
  constraint grower_profiles_lat_lng_pair check (
    (lat is null and lng is null) or (lat is not null and lng is not null)
  )
);

create index if not exists idx_grower_profiles_geo_key on grower_profiles(geo_key);

-- ============================
-- GATHERER PROFILES
-- ============================
create table if not exists gatherer_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  address text,
  geo_key text not null,
  lat double precision not null,
  lng double precision not null,
  search_radius_km double precision not null default 10.0,
  organization_affiliation text,
  units units_system not null default 'imperial',
  locale text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint gatherer_profiles_radius_positive check (search_radius_km > 0),
  constraint gatherer_profiles_address_nonempty check (address is null or length(btrim(address)) > 0),
  constraint gatherer_profiles_lat_range check (lat >= -90 and lat <= 90),
  constraint gatherer_profiles_lng_range check (lng >= -180 and lng <= 180)
);

create index if not exists idx_gatherer_profiles_geo_key on gatherer_profiles(geo_key);

-- ============================
-- CROP KNOWLEDGE BASE
-- ============================
create table if not exists crops (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,         -- "tomato"
  common_name text not null,         -- "Tomato"
  scientific_name text,
  category text,
  description text,
  -- Garden pyramid layer: 1=Foundation, 2=Workhorse, 3=Fresh, 4=Flavor,
  -- 5=Joy. NULL = not part of the food pyramid (e.g. ornamentals).
  pyramid_tier smallint check (pyramid_tier is null or pyramid_tier between 1 and 5),
  source_provider text not null default 'internal_seed',
  source_record_id text,
  source_url text,
  source_license text,
  attribution_text text,
  import_batch_id text,
  imported_at timestamptz,
  last_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_crops_source_provider on crops(source_provider);
create index if not exists idx_crops_pyramid_tier on crops(pyramid_tier);
create unique index if not exists idx_crops_source_record
  on crops(source_provider, source_record_id)
  where source_record_id is not null;

create table if not exists crop_varieties (
  id uuid primary key default gen_random_uuid(),
  crop_id uuid not null references crops(id) on delete cascade,
  slug text not null,
  name text not null,
  description text,
  source_provider text not null default 'internal_seed',
  source_record_id text,
  source_url text,
  source_license text,
  attribution_text text,
  import_batch_id text,
  imported_at timestamptz,
  last_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (crop_id, slug)
);

create index if not exists idx_crop_varieties_source_provider on crop_varieties(source_provider);
create unique index if not exists idx_crop_varieties_source_record
  on crop_varieties(crop_id, source_provider, source_record_id)
  where source_record_id is not null;

create table if not exists crop_profiles (
  id uuid primary key default gen_random_uuid(),
  crop_id uuid not null references crops(id) on delete cascade,
  variety_id uuid references crop_varieties(id) on delete cascade,

  seed_depth_mm integer,
  spacing_in_row_mm integer,
  row_spacing_mm integer,

  days_to_germination_min integer,
  days_to_germination_max integer,
  days_to_maturity_min integer,
  days_to_maturity_max integer,

  sun_requirement text,
  water_requirement text,
  sow_method text,

  attributes jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  unique (crop_id, variety_id),

  constraint crop_profiles_nonneg_mm check (
    (seed_depth_mm is null or seed_depth_mm >= 0) and
    (spacing_in_row_mm is null or spacing_in_row_mm >= 0) and
    (row_spacing_mm is null or row_spacing_mm >= 0)
  ),
  constraint crop_profiles_days_ranges check (
    (days_to_germination_min is null or days_to_germination_max is null or days_to_germination_min <= days_to_germination_max) and
    (days_to_maturity_min is null or days_to_maturity_max is null or days_to_maturity_min <= days_to_maturity_max)
  )
);

create index if not exists idx_crop_profiles_crop on crop_profiles(crop_id);
create index if not exists idx_crop_profiles_variety on crop_profiles(variety_id);
create unique index if not exists idx_crop_profiles_crop_null_variety
  on crop_profiles(crop_id)
  where variety_id is null;

create table if not exists crop_zone_suitability (
  id uuid primary key default gen_random_uuid(),
  crop_id uuid not null references crops(id) on delete cascade,
  variety_id uuid references crop_varieties(id) on delete cascade,
  system text not null default 'USDA',
  min_zone integer,
  min_subzone char(1),
  max_zone integer,
  max_subzone char(1),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  unique (crop_id, variety_id, system),

  constraint crop_zone_bounds_chk check (min_zone is not null or max_zone is not null),
  constraint crop_zone_subzone_chk check (
    (min_subzone is null or min_subzone in ('a','b')) and
    (max_subzone is null or max_subzone in ('a','b'))
  )
);

create index if not exists idx_crop_zone_suitability_crop on crop_zone_suitability(crop_id);
create unique index if not exists idx_crop_zone_suitability_crop_system_null_variety
  on crop_zone_suitability(crop_id, system)
  where variety_id is null;

-- ============================
-- GARDEN BEDS
-- ============================
create table if not exists garden_beds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  description text,
  sun_exposure text,
  soil_type text,
  length_inches integer,
  width_inches integer,
  location_notes text,
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Garden designer geometry (added in 0029_garden_layout.sql)
  bed_type text not null default 'raised',
  shape text not null default 'rect',
  position_x integer,
  position_y integer,
  rotation_deg integer not null default 0,
  points jsonb,
  color text,

  constraint garden_beds_name_not_empty check (length(trim(name)) > 0),
  constraint garden_beds_length_nonnegative check (length_inches is null or length_inches >= 0),
  constraint garden_beds_width_nonnegative check (width_inches is null or width_inches >= 0),
  constraint garden_beds_bed_type_allowed check (bed_type in ('in_ground', 'raised', 'mound')),
  constraint garden_beds_shape_allowed check (shape in ('rect', 'circle', 'polygon')),
  constraint garden_beds_rotation_range check (rotation_deg >= -360 and rotation_deg <= 360),
  constraint garden_beds_polygon_requires_points check (
    shape <> 'polygon' or (points is not null and jsonb_typeof(points) = 'array')
  )
);

create index if not exists idx_garden_beds_user
  on garden_beds(user_id)
  where archived_at is null;

-- ============================
-- GARDEN ANNOTATIONS (non-bed objects: trees, ponds, paths, sheds, etc.)
-- ============================
create table if not exists garden_annotations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  label text not null,
  icon text,
  shape text not null default 'rect',
  position_x integer,
  position_y integer,
  length_inches integer,
  width_inches integer,
  rotation_deg integer not null default 0,
  points jsonb,
  color text,
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint garden_annotations_label_not_empty check (length(trim(label)) > 0),
  constraint garden_annotations_shape_allowed check (shape in ('rect', 'circle', 'polygon', 'line')),
  constraint garden_annotations_rotation_range check (rotation_deg between -360 and 360),
  constraint garden_annotations_length_nonneg check (length_inches is null or length_inches >= 0),
  constraint garden_annotations_width_nonneg check (width_inches is null or width_inches >= 0),
  constraint garden_annotations_polygon_requires_points check (
    shape <> 'polygon' or (points is not null and jsonb_typeof(points) = 'array')
  ),
  constraint garden_annotations_line_requires_points check (
    shape <> 'line' or (points is not null and jsonb_typeof(points) = 'array')
  )
);

create index if not exists idx_garden_annotations_user
  on garden_annotations(user_id)
  where archived_at is null;

-- ============================
-- GARDEN CANVAS (single per user in v1; UNIQUE drops when multi-garden ships)
-- ============================
create table if not exists garden_canvases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id) on delete cascade,
  width_inches integer not null default 360,
  height_inches integer not null default 240,
  background_image_key text,
  background_opacity smallint not null default 60,
  north_offset_deg smallint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint garden_canvases_width_positive check (width_inches > 0),
  constraint garden_canvases_height_positive check (height_inches > 0),
  constraint garden_canvases_opacity_range check (background_opacity between 0 and 100),
  constraint garden_canvases_north_range check (north_offset_deg between -360 and 360)
);

-- ============================
-- GROWER CROP LIBRARY
-- ============================
create table if not exists grower_crop_library (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  canonical_id uuid references crops(id) on delete restrict,  -- nullable: links to catalog crop when available
  crop_name text not null,                                   -- required: user-defined or catalog crop name
  variety_id uuid references crop_varieties(id) on delete restrict,

  status grower_crop_status not null default 'interested',

  visibility visibility_scope not null default 'local',
  surplus_enabled boolean not null default false,

  nickname text,
  default_unit text, -- e.g. "lb", "bunch", "bag", "each"
  notes text,

  -- Planting details (all optional)
  bed_id uuid references garden_beds(id) on delete set null,
  planting_date date,
  expected_harvest_date date,
  plant_count integer,
  spacing_inches integer,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  unique (user_id, canonical_id, variety_id),  -- updated: canonical_id can be null
  constraint grower_crop_library_crop_link_check check (
    (canonical_id is null and crop_name is not null) or  -- user-defined crop
    (canonical_id is not null)                           -- catalog crop (crop_name will be populated from catalog)
  ),
  constraint grower_crop_library_plant_count_positive
    check (plant_count is null or plant_count > 0),
  constraint grower_crop_library_spacing_nonnegative
    check (spacing_inches is null or spacing_inches >= 0),
  constraint grower_crop_library_harvest_after_planting
    check (
      planting_date is null
      or expected_harvest_date is null
      or expected_harvest_date >= planting_date
    )
);

create index if not exists idx_grower_crop_library_user on grower_crop_library(user_id);
create index if not exists idx_grower_crop_library_canonical on grower_crop_library(canonical_id) where canonical_id is not null;
create index if not exists idx_grower_crop_library_bed on grower_crop_library(bed_id) where bed_id is not null;

-- ============================
-- CROP HARVESTS (private bookkeeping)
-- ============================
-- Personal harvest log per grower crop. Separate from surplus_listings:
-- this records how much a grower has brought in, not what they are sharing.
create table if not exists crop_harvests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  grower_crop_id uuid not null references grower_crop_library(id) on delete cascade,
  amount double precision not null,
  unit text,                                   -- falls back to the crop's default_unit when omitted
  harvested_on date not null default current_date,
  notes text,
  created_at timestamptz not null default now(),

  constraint crop_harvests_amount_positive check (amount > 0)
);

create index if not exists idx_crop_harvests_grower_crop on crop_harvests(grower_crop_id, harvested_on desc);
create index if not exists idx_crop_harvests_user on crop_harvests(user_id);

-- ============================
-- REMINDER COMPLETIONS (private immutable facts)
-- ============================
create table if not exists reminder_completions (
  id uuid primary key,
  reminder_id uuid not null references reminder_rules(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  -- Copied from the reminder at completion time; unlinked if the crop is deleted.
  grower_crop_id uuid references grower_crop_library(id) on delete set null,
  completed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_reminder_completions_user_season
  on reminder_completions(user_id, completed_at desc, id desc);

create index if not exists idx_reminder_completions_user_crop
  on reminder_completions(user_id, grower_crop_id, completed_at desc, id desc)
  where grower_crop_id is not null;

-- Optional crop link for care reminders (reminder_rules is declared before the
-- crop library). Deleting the crop unlinks the reminder instead of deleting it.
alter table reminder_rules
  add column if not exists grower_crop_id uuid
    references grower_crop_library(id) on delete set null;

create index if not exists idx_reminder_rules_crop
  on reminder_rules(grower_crop_id)
  where grower_crop_id is not null;

-- ============================
-- GARDEN JOURNAL NOTES (private)
-- ============================
-- The full journal is a deterministic read projection over existing garden
-- records. This table stores only optional gardener-authored notes/photos.
create table if not exists garden_journal_notes (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  occurred_on date not null,
  title text not null,
  body text,
  photo_key text,
  -- Optional crop link; null means a garden-wide note. Unlinked on crop deletion.
  grower_crop_id uuid references grower_crop_library(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint garden_journal_notes_title_not_empty check (length(trim(title)) > 0),
  constraint garden_journal_notes_title_length check (length(title) <= 120),
  constraint garden_journal_notes_body_length check (body is null or length(body) <= 2000),
  constraint garden_journal_notes_photo_key_scope check (photo_key is null or photo_key like 'journal-photos/%')
);

create index if not exists idx_garden_journal_notes_user_season
  on garden_journal_notes(user_id, occurred_on desc, id desc)
  where deleted_at is null;

create index if not exists idx_garden_journal_notes_user_crop
  on garden_journal_notes(user_id, grower_crop_id, occurred_on desc, id desc)
  where deleted_at is null and grower_crop_id is not null;

-- ============================
-- SURPLUS LISTINGS
-- ============================
create table if not exists surplus_listings (
  id uuid primary key default gen_random_uuid(),

  user_id uuid not null references users(id) on delete cascade,
  grower_crop_id uuid references grower_crop_library(id) on delete set null,

  crop_id uuid not null references crops(id) on delete restrict,
  variety_id uuid references crop_varieties(id) on delete restrict,

  title text,

  unit text, -- allow null/unspecified; app can normalize
  quantity_total numeric(12,3),
  quantity_remaining numeric(12,3),

  available_start timestamptz,
  available_end timestamptz,

  status listing_status not null default 'active',

  pickup_location_text text,
  pickup_address text,
  effective_pickup_address text,
  pickup_disclosure_policy pickup_disclosure_policy not null default 'after_confirmed',
  pickup_notes text,
  contact_pref contact_preference not null default 'app_message',

  geo_key text,
  lat double precision,
  lng double precision,

  created_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint surplus_listings_soft_delete_consistent check (
    (deleted_at is null) or (deleted_at is not null)
  ),
  constraint surplus_listings_lat_lng_pair check (
    (lat is null and lng is null) or (lat is not null and lng is not null)
  ),
  constraint surplus_listings_qty_nonneg check (
    (quantity_total is null or quantity_total >= 0) and
    (quantity_remaining is null or quantity_remaining >= 0)
  ),
  constraint surplus_listings_qty_remaining_le_total check (
    (quantity_total is null or quantity_remaining is null) or (quantity_remaining <= quantity_total)
  ),
  constraint surplus_listings_window_check check (
    (available_start is null or available_end is null) or (available_start <= available_end)
  )
);

create index if not exists idx_surplus_listings_geo on surplus_listings(geo_key);
create index if not exists idx_surplus_listings_status on surplus_listings(status);
create index if not exists idx_surplus_listings_user on surplus_listings(user_id);
create index if not exists idx_surplus_listings_available on surplus_listings(available_start, available_end);
create index if not exists idx_surplus_listings_active_geo_created_crop
  on surplus_listings (geo_key text_pattern_ops, created_at desc, crop_id)
  where deleted_at is null and status in ('active', 'pending', 'claimed');

-- Listing images
create table if not exists listing_images (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references surplus_listings(id) on delete cascade,
  url text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (listing_id, url)
);

create index if not exists idx_listing_images_listing on listing_images(listing_id);

-- ============================
-- REQUESTS
-- ============================
create table if not exists requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  crop_id uuid not null references crops(id) on delete restrict,
  variety_id uuid references crop_varieties(id) on delete restrict,

  unit text,
  quantity numeric(12,3),
  needed_by timestamptz,
  notes text,

  geo_key text,
  lat double precision,
  lng double precision,

  status request_status not null default 'open',
  created_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint requests_lat_lng_pair check (
    (lat is null and lng is null) or (lat is not null and lng is not null)
  ),
  constraint requests_qty_nonneg check (quantity is null or quantity >= 0)
);

create index if not exists idx_requests_geo on requests(geo_key);
create index if not exists idx_requests_status on requests(status);
create index if not exists idx_requests_user on requests(user_id);
create index if not exists idx_requests_open_geo_created_crop
  on requests (geo_key text_pattern_ops, created_at desc, crop_id)
  where deleted_at is null and status = 'open';

-- ============================
-- CLAIMS
-- ============================
create table if not exists claims (
  id uuid primary key default gen_random_uuid(),

  listing_id uuid not null references surplus_listings(id) on delete cascade,
  request_id uuid references requests(id) on delete set null,

  claimer_id uuid not null references users(id) on delete cascade,

  quantity_claimed numeric(12,3) not null,
  status claim_status not null default 'pending',
  notes text,

  claimed_at timestamptz not null default now(),
  confirmed_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,

  constraint claims_qty_positive check (quantity_claimed > 0)
);

create index if not exists idx_claims_listing on claims(listing_id);
create index if not exists idx_claims_request on claims(request_id);
create index if not exists idx_claims_claimer on claims(claimer_id);
create index if not exists idx_claims_status on claims(status);

-- ============================
-- RATINGS
-- ============================
create table if not exists ratings (
  id uuid primary key default gen_random_uuid(),

  claim_id uuid not null references claims(id) on delete cascade,
  rater_id uuid not null references users(id) on delete cascade,
  rated_id uuid not null references users(id) on delete cascade,

  score integer not null,
  comment text,
  context rating_context not null,

  created_at timestamptz not null default now(),

  constraint ratings_score_range check (score between 1 and 5),
  constraint ratings_unique_per_claim_context unique (claim_id, rater_id, context)
);

create index if not exists idx_ratings_rated on ratings(rated_id);
create index if not exists idx_ratings_rater on ratings(rater_id);

-- ============================
-- REPORTS
-- ============================
create table if not exists reports (
  id uuid primary key default gen_random_uuid(),

  reporter_id uuid not null references users(id) on delete cascade,
  reported_user_id uuid references users(id) on delete set null,
  listing_id uuid references surplus_listings(id) on delete set null,
  claim_id uuid references claims(id) on delete set null,

  reason report_reason not null,
  description text,
  status report_status not null default 'pending',

  created_at timestamptz not null default now(),
  resolved_at timestamptz,

  constraint reports_target_present check (
    reported_user_id is not null or listing_id is not null or claim_id is not null
  )
);

create index if not exists idx_reports_status on reports(status);
create index if not exists idx_reports_listing on reports(listing_id);
create index if not exists idx_reports_user on reports(reported_user_id);

-- ============================
-- DERIVED SUPPLY SIGNALS
-- ============================
create table if not exists derived_supply_signals (
  id bigserial primary key,
  schema_version integer not null default 1,
  geo_boundary_key text not null,
  geo_precision smallint not null,
  window_days smallint not null,
  bucket_start timestamptz not null,
  crop_id uuid references crops(id) on delete cascade,
  crop_scope_id uuid generated always as (
    coalesce(crop_id, '00000000-0000-0000-0000-000000000000'::uuid)
  ) stored,
  listing_count integer not null default 0,
  request_count integer not null default 0,
  supply_quantity numeric(12,3) not null default 0,
  demand_quantity numeric(12,3) not null default 0,
  scarcity_score numeric(8,4) not null default 0,
  abundance_score numeric(8,4) not null default 0,
  signal_payload jsonb not null default '{}'::jsonb,
  computed_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint derived_supply_signals_schema_version_positive check (schema_version > 0),
  constraint derived_supply_signals_geo_precision_range check (geo_precision between 1 and 12),
  constraint derived_supply_signals_geo_precision_matches_key check (
    geo_precision = char_length(geo_boundary_key)
  ),
  constraint derived_supply_signals_geo_boundary_format check (
    geo_boundary_key ~ '^[0-9b-hjkmnp-z]{1,12}$'
  ),
  constraint derived_supply_signals_geo_boundary_normalized check (
    geo_boundary_key = lower(geo_boundary_key)
    and geo_boundary_key = btrim(geo_boundary_key)
  ),
  constraint derived_supply_signals_window_days_allowed check (window_days in (7, 14, 30)),
  constraint derived_supply_signals_counts_nonnegative check (
    listing_count >= 0 and request_count >= 0
  ),
  constraint derived_supply_signals_quantities_nonnegative check (
    supply_quantity >= 0 and demand_quantity >= 0
  ),
  constraint derived_supply_signals_scores_nonnegative check (
    scarcity_score >= 0 and abundance_score >= 0
  ),
  constraint derived_supply_signals_expiry_check check (expires_at > computed_at)
);

create unique index if not exists idx_derived_supply_signals_identity
  on derived_supply_signals (
    schema_version,
    geo_boundary_key,
    window_days,
    bucket_start,
    crop_scope_id
  );

create index if not exists idx_derived_supply_signals_geo_window_latest
  on derived_supply_signals (
    schema_version,
    window_days,
    geo_boundary_key text_pattern_ops,
    crop_scope_id,
    computed_at desc,
    id desc
  );

create index if not exists idx_derived_supply_signals_expires_at
  on derived_supply_signals (expires_at);

create or replace function upsert_derived_supply_signal(
  p_schema_version integer,
  p_geo_boundary_key text,
  p_window_days integer,
  p_bucket_start timestamptz,
  p_crop_id uuid,
  p_listing_count integer,
  p_request_count integer,
  p_supply_quantity numeric,
  p_demand_quantity numeric,
  p_scarcity_score numeric,
  p_abundance_score numeric,
  p_signal_payload jsonb,
  p_computed_at timestamptz,
  p_expires_at timestamptz
)
returns derived_supply_signals
language plpgsql
as $$
declare
  normalized_geo_key text;
  normalized_precision smallint;
  signal_row derived_supply_signals;
begin
  normalized_geo_key := lower(btrim(p_geo_boundary_key));

  if normalized_geo_key is null or normalized_geo_key = '' then
    raise exception 'geo_boundary_key is required';
  end if;

  normalized_precision := char_length(normalized_geo_key)::smallint;

  if normalized_precision < 1 or normalized_precision > 12 then
    raise exception 'geo_boundary_key must be 1-12 chars';
  end if;

  if normalized_geo_key !~ '^[0-9b-hjkmnp-z]{1,12}$' then
    raise exception 'geo_boundary_key must be a valid geohash prefix';
  end if;

  insert into derived_supply_signals (
    schema_version,
    geo_boundary_key,
    geo_precision,
    window_days,
    bucket_start,
    crop_id,
    listing_count,
    request_count,
    supply_quantity,
    demand_quantity,
    scarcity_score,
    abundance_score,
    signal_payload,
    computed_at,
    expires_at,
    created_at,
    updated_at
  )
  values (
    p_schema_version,
    normalized_geo_key,
    normalized_precision,
    p_window_days::smallint,
    p_bucket_start,
    p_crop_id,
    p_listing_count,
    p_request_count,
    p_supply_quantity,
    p_demand_quantity,
    p_scarcity_score,
    p_abundance_score,
    coalesce(p_signal_payload, '{}'::jsonb),
    p_computed_at,
    p_expires_at,
    now(),
    now()
  )
  on conflict (schema_version, geo_boundary_key, window_days, bucket_start, crop_scope_id)
  do update
    set listing_count = excluded.listing_count,
        request_count = excluded.request_count,
        supply_quantity = excluded.supply_quantity,
        demand_quantity = excluded.demand_quantity,
        scarcity_score = excluded.scarcity_score,
        abundance_score = excluded.abundance_score,
        signal_payload = excluded.signal_payload,
        computed_at = excluded.computed_at,
        expires_at = excluded.expires_at,
        updated_at = now()
  returning * into signal_row;

  return signal_row;
end;
$$;

create or replace function list_latest_derived_supply_signals(
  p_geo_boundary_prefix text,
  p_window_days integer,
  p_schema_version integer default 1,
  p_limit integer default 50,
  p_as_of timestamptz default now()
)
returns setof derived_supply_signals
language sql
stable
as $$
  select distinct on (d.geo_boundary_key, d.crop_scope_id)
    d.*
  from derived_supply_signals d
  where d.schema_version = p_schema_version
    and d.window_days = p_window_days::smallint
    and d.geo_boundary_key like lower(btrim(p_geo_boundary_prefix)) || '%'
    and d.expires_at > p_as_of
  order by
    d.geo_boundary_key,
    d.crop_scope_id,
    d.computed_at desc,
    d.id desc
  limit greatest(p_limit, 1);
$$;

-- ============================
-- Transaction-safe decrement pattern (example)
-- ============================
-- When confirming a claim, do this in a single transaction:
-- 1) lock listing row FOR UPDATE
-- 2) ensure quantity_remaining is sufficient
-- 3) update quantity_remaining
-- 4) mark claim confirmed
--
-- This logic is typically in app code, but here's a safe SQL sketch:
--
-- begin;
--   select quantity_remaining from surplus_listings where id = $listing_id for update;
--   update surplus_listings
--     set quantity_remaining = quantity_remaining - $qty
--   where id = $listing_id and (quantity_remaining is null or quantity_remaining >= $qty);
--   -- check rowcount == 1
--   update claims set status='confirmed', confirmed_at=now()
--     where id = $claim_id and status='pending';
-- commit;

-- ============================
-- BADGE EVIDENCE PIPELINE
-- ============================
do $$
begin
  create type badge_evidence_status as enum (
    'pending',
    'auto_approved',
    'needs_review',
    'rejected'
  );
exception
  when duplicate_object then null;
end $$;

create table if not exists badge_evidence_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  grower_crop_id uuid references grower_crop_library(id) on delete set null,

  badge_key text not null,
  photo_url text not null,

  captured_at timestamptz,
  exif_taken_at timestamptz,
  exif_lat double precision,
  exif_lng double precision,
  exif_device_make text,
  exif_device_model text,

  sha256_hash text,
  perceptual_hash text,

  ai_crop_label text,
  ai_crop_confidence numeric(5,4),
  ai_stage_label text,
  ai_stage_confidence numeric(5,4),

  duplicate_or_near_duplicate boolean not null default false,
  metadata_mismatch_flag boolean not null default false,

  trust_score integer not null default 0,
  score_breakdown jsonb not null default '{}'::jsonb,
  score_factors jsonb not null default '{}'::jsonb,

  status badge_evidence_status not null default 'pending',
  reviewer_user_id uuid references users(id) on delete set null,
  review_notes text,
  reviewed_at timestamptz,

  created_at timestamptz not null default now(),

  constraint badge_evidence_score_bounds check (trust_score between 0 and 100),
  constraint badge_evidence_confidence_bounds check (
    (ai_crop_confidence is null or (ai_crop_confidence >= 0 and ai_crop_confidence <= 1)) and
    (ai_stage_confidence is null or (ai_stage_confidence >= 0 and ai_stage_confidence <= 1))
  ),
  constraint badge_evidence_exif_lat_lng_pair check (
    (exif_lat is null and exif_lng is null) or (exif_lat is not null and exif_lng is not null)
  )
);

create index if not exists idx_badge_evidence_user_badge
  on badge_evidence_submissions(user_id, badge_key, created_at desc);

create index if not exists idx_badge_evidence_status_created
  on badge_evidence_submissions(status, created_at desc);

create index if not exists idx_badge_evidence_crop
  on badge_evidence_submissions(grower_crop_id)
  where grower_crop_id is not null;

create unique index if not exists idx_badge_evidence_user_photo_hash
  on badge_evidence_submissions(user_id, sha256_hash)
  where sha256_hash is not null;

create table if not exists badge_award_audit (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  badge_key text not null,
  awarded_at timestamptz not null default now(),

  trust_score_snapshot integer,
  decision_reason text,
  evidence_submission_ids jsonb not null default '[]'::jsonb,
  award_snapshot jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),

  constraint badge_award_trust_score_bounds check (
    trust_score_snapshot is null or (trust_score_snapshot between 0 and 100)
  )
);

create index if not exists idx_badge_award_user_badge
  on badge_award_audit(user_id, badge_key, awarded_at desc);

create unique index if not exists idx_badge_award_first_harvest_once
  on badge_award_audit(user_id, badge_key)
  where badge_key = 'first_harvest';

create unique index if not exists idx_badge_award_flower_power_once
  on badge_award_audit(user_id, badge_key)
  where badge_key in ('flower_power_bronze', 'flower_power_silver', 'flower_power_gold');

create table if not exists badge_season_criteria (
  criteria_key text primary key,
  min_activity_weeks integer not null check (min_activity_weeks >= 1),
  min_crop_completions integer not null check (min_crop_completions >= 1),
  min_evidence_count integer not null check (min_evidence_count >= 1),
  updated_at timestamptz not null default now()
);

insert into badge_season_criteria (
  criteria_key,
  min_activity_weeks,
  min_crop_completions,
  min_evidence_count
)
values ('gardener_season_v1', 10, 3, 6)
on conflict (criteria_key) do nothing;

create unique index if not exists idx_badge_award_gardener_season_year_once
  on badge_award_audit (user_id, ((award_snapshot->>'seasonYear')::int))
  where badge_key like 'gardener_season_%' and (award_snapshot->>'seasonYear') is not null;

-- Gardener type tier ladder (Novice/Intermediate/Pro/Master)
do $$
begin
  create type gardener_tier as enum ('novice', 'intermediate', 'pro', 'master');
exception
  when duplicate_object then null;
end $$;

create table if not exists gardener_tier_promotions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  tier gardener_tier not null,
  total_score integer not null,
  explanation text not null,
  score_breakdown jsonb not null default '{}'::jsonb,
  promoted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint gardener_tier_score_bounds check (total_score between 0 and 100)
);

create index if not exists idx_gardener_tier_promotions_user
  on gardener_tier_promotions(user_id, promoted_at desc);
-- Public read-only sharing for the garden masterplan. One link per user;
-- revoking keeps the row (so analytics/history survive) and re-sharing
-- mints a fresh token rather than resurrecting the leaked one.

create table if not exists garden_share_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint garden_share_links_user_unique unique (user_id),
  constraint garden_share_links_token_unique unique (token)
);

create index if not exists idx_garden_share_links_token
  on garden_share_links (token)
  where revoked_at is null;

-- ============================
-- API KEYS (personal programmatic access)
-- ============================
-- Per-user API keys. When presented (Authorization: Bearer <key>) the key
-- authenticates as its owning user. Only a SHA-256 hash is stored; the secret
-- is shown once at creation. Revocation is a soft delete.
create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  key_prefix text not null,          -- non-secret display prefix, e.g. "grnk_1a2b3c4d"
  key_hash text not null,            -- sha256 hex of the full presented key
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,

  constraint api_keys_name_not_empty check (length(trim(name)) > 0),
  constraint api_keys_key_hash_unique unique (key_hash)
);

create index if not exists idx_api_keys_user on api_keys(user_id) where revoked_at is null;
create index if not exists idx_api_keys_hash_active on api_keys(key_hash) where revoked_at is null;
