-- One admin-managed announcement shown across the public foundation site
-- (for example "we're getting more seed requests than usual"). Written by
-- admin-api, read publicly by web-api from the shared database. A single row:
-- turning it off keeps the text so it can be turned back on.

create table if not exists site_announcement (
  id smallint primary key default 1 check (id = 1),
  enabled boolean not null default false,
  message text not null default '',
  link_url text,
  link_label text,
  updated_by text,
  updated_at timestamptz not null default now()
);
