-- VIN Cycle Count — Supabase schema (hardened for server-only secret key)
-- Run this in your Supabase project's SQL Editor.

create table if not exists public.vin_scans (
  id text primary key,
  loc text not null check (loc in ('ALABANG', 'CDO', 'DAVAO', 'CEBU', 'PAGADIAN')),
  model text not null default '',
  color text not null default '',
  type text not null default '',
  status text not null default '',
  checks jsonb not null default '{}'::jsonb,
  wh text not null default '',
  lot text not null default '',
  rem text not null default '',
  scanned_by text not null,
  at bigint not null,
  sync text not null default 'synced' check (sync in ('pending', 'synced', 'failed'))
);

-- Idempotent migration for existing databases: add type, status, and checks to vin_scans
alter table public.vin_scans add column if not exists type text not null default '';
alter table public.vin_scans add column if not exists status text not null default '';
alter table public.vin_scans add column if not exists checks jsonb not null default '{}'::jsonb;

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

-- Enable Row Level Security on every table (no anon or authenticated policies)
alter table public.vin_scans enable row level security;
alter table public.vin_refs enable row level security;
alter table public.vin_dups enable row level security;
alter table public.vin_logs enable row level security;
alter table public.vin_app_config enable row level security;

-- Remove any legacy permissive policies if previously created
drop policy if exists "vin_scans_all" on public.vin_scans;
drop policy if exists "vin_refs_all" on public.vin_refs;
drop policy if exists "vin_dups_all" on public.vin_dups;
drop policy if exists "vin_logs_all" on public.vin_logs;
drop policy if exists "vin_app_config_all" on public.vin_app_config;

-- Explicitly revoke direct client access from anon and authenticated roles
revoke all on table public.vin_scans from anon, authenticated;
revoke all on table public.vin_refs from anon, authenticated;
revoke all on table public.vin_dups from anon, authenticated;
revoke all on table public.vin_logs from anon, authenticated;
revoke all on table public.vin_app_config from anon, authenticated;

-- Grant only the table permissions needed by the server-side service_role
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.vin_scans to service_role;
grant select, insert, update, delete on table public.vin_refs to service_role;
grant select, insert, update, delete on table public.vin_dups to service_role;
grant select, insert, update, delete on table public.vin_logs to service_role;
grant select, insert, update, delete on table public.vin_app_config to service_role;
