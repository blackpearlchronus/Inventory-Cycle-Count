-- VIN Cycle Count — Supabase schema
-- Run this once in your Supabase project's SQL Editor.

create table if not exists public.vin_scans (
  id text primary key,
  loc text not null check (loc in ('ALABANG', 'CDO', 'DAVAO', 'CEBU', 'PAGADIAN')),
  model text not null default '',
  color text not null default '',
  wh text not null default '',
  lot text not null default '',
  rem text not null default '',
  scanned_by text not null,
  at bigint not null,
  sync text not null default 'synced' check (sync in ('pending', 'synced', 'failed'))
);

create index if not exists idx_vin_scans_loc on public.vin_scans (loc);
create index if not exists idx_vin_scans_at on public.vin_scans (at desc);

create table if not exists public.vin_refs (
  loc text not null check (loc in ('ALABANG', 'CDO', 'DAVAO', 'CEBU', 'PAGADIAN')),
  id text not null,
  model text not null default '',
  color text not null default '',
  primary key (loc, id)
);

create table if not exists public.vin_dups (
  id text primary key,
  vin text not null,
  attempted_by text not null,
  at bigint not null,
  loc text not null check (loc in ('ALABANG', 'CDO', 'DAVAO', 'CEBU', 'PAGADIAN'))
);

create index if not exists idx_vin_dups_at on public.vin_dups (at desc);

create table if not exists public.vin_logs (
  id text primary key,
  actor text not null,
  act text not null,
  vin text not null default '',
  status text not null check (status in ('OK', 'BLOCKED', 'WARN', 'ERROR')),
  at bigint not null
);

create index if not exists idx_vin_logs_at on public.vin_logs (at desc);

create table if not exists public.vin_app_config (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Enable Row Level Security
alter table public.vin_scans enable row level security;
alter table public.vin_refs enable row level security;
alter table public.vin_dups enable row level security;
alter table public.vin_logs enable row level security;
alter table public.vin_app_config enable row level security;

-- Policies for server-side access via the project's anon key.
-- Note: For production multi-tenant isolation, switch to Supabase Auth or a server-only service role key and tighten these policies.
drop policy if exists "vin_scans_all" on public.vin_scans;
create policy "vin_scans_all" on public.vin_scans for all to anon, authenticated using (true) with check (true);

drop policy if exists "vin_refs_all" on public.vin_refs;
create policy "vin_refs_all" on public.vin_refs for all to anon, authenticated using (true) with check (true);

drop policy if exists "vin_dups_all" on public.vin_dups;
create policy "vin_dups_all" on public.vin_dups for all to anon, authenticated using (true) with check (true);

drop policy if exists "vin_logs_all" on public.vin_logs;
create policy "vin_logs_all" on public.vin_logs for all to anon, authenticated using (true) with check (true);

drop policy if exists "vin_app_config_all" on public.vin_app_config;
create policy "vin_app_config_all" on public.vin_app_config for all to anon, authenticated using (true) with check (true);
