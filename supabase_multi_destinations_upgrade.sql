-- =====================================================================
-- IFLOG - Multi-pays, multi-villes et tarifs personnalises par destination
-- Executez ce script dans Supabase -> SQL Editor -> New query -> Run
-- =====================================================================

alter table public.agencies add column if not exists logo_url text;
alter table public.agencies add column if not exists brand_color text default '#0f2532';
alter table public.agencies add column if not exists description text;
alter table public.agencies add column if not exists cities_served text[];
alter table public.agencies add column if not exists countries_served text[];
alter table public.agencies add column if not exists routes text[];
alter table public.agencies add column if not exists destination_rates jsonb not null default '[]'::jsonb;
