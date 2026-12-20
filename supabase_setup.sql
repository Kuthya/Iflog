-- =====================================================================
-- IFLOG - Schema PostgreSQL complet + Securite RLS (Supabase)
-- Executez ce script dans Supabase -> SQL Editor -> New query -> Run
-- =====================================================================

create extension if not exists "pgcrypto";

-- 1. TABLES PRINCIPALES
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('client', 'forwarder')),
  full_name text not null,
  whatsapp text not null,
  email text,
  city text,
  country text,
  bio text,
  avatar_url text,
  created_at timestamptz default now()
);

create table if not exists public.agencies (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references public.profiles(id) on delete set null,
  name text not null,
  city text not null,
  country text not null,
  whatsapp text not null,
  verified boolean default false,
  rate_air_normal_delay text default '12 - 14 jours',
  rate_air_normal_price text default '19 $/kg',
  rate_air_express_delay text default '3 - 7 jours',
  rate_air_express_price text default '22 $/kg',
  rate_sea_delay text default '45 - 60 jours',
  rate_sea_price text default '450 $/CBM',
  created_at timestamptz default now()
);

create table if not exists public.warehouses (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies(id) on delete cascade,
  name text not null,
  tag text default 'Aerien & Maritime',
  address_en text not null,
  address_cn text not null,
  recipient text not null,
  phone text not null,
  active boolean default true,
  created_at timestamptz default now()
);

create table if not exists public.reservations (
  id uuid primary key default gen_random_uuid(),
  ref_code text unique not null,
  agency_id uuid not null references public.agencies(id) on delete cascade,
  client_id uuid references public.profiles(id) on delete set null,
  client_name text not null,
  whatsapp text not null,
  tracking_number text unique not null,
  destination text not null,
  mode text not null,
  description text,
  status text default 'En attente' check (status in ('En attente', 'Acceptee', 'Refusee', 'Acceptée', 'Refusée')),
  created_at timestamptz default now()
);

create table if not exists public.parcels (
  id uuid primary key default gen_random_uuid(),
  tracking_number text unique not null,
  agency_id uuid references public.agencies(id) on delete cascade,
  agency_name text,
  client_id uuid references public.profiles(id) on delete set null,
  owner_name text not null,
  whatsapp text not null,
  destination text not null,
  mode text default 'Non précisé',
  description text,
  weight numeric default 0,
  status text not null check (status in (
    'Reçu à l''entrepôt en Chine',
    'Chargé pour expédition',
    'Prêt pour retrait',
    'Livré'
  )),
  history jsonb default '[]'::jsonb,
  incidents jsonb default '[]'::jsonb,
  reviewed boolean default false,
  created_at timestamptz default now()
);

create table if not exists public.favorites (
  client_id uuid not null references public.profiles(id) on delete cascade,
  agency_id uuid not null references public.agencies(id) on delete cascade,
  primary key (client_id, agency_id)
);

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies(id) on delete cascade,
  client_id uuid references public.profiles(id) on delete set null,
  parcel_id uuid references public.parcels(id) on delete set null,
  rating int not null check (rating between 1 and 5),
  comment text,
  created_at timestamptz default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  role text not null check (role in ('client', 'forwarder')),
  title text not null,
  body text not null,
  action_type text,
  action_target text,
  is_read boolean default false,
  created_at timestamptz default now()
);

-- 2. INDEX POUR RECHERCHES RAPIDES (SCAN & VILLE/PAYS)
create index if not exists idx_agencies_city_country on public.agencies(city, country);
create index if not exists idx_parcels_tracking on public.parcels(tracking_number);
create index if not exists idx_reservations_tracking on public.reservations(tracking_number);
create index if not exists idx_notifications_user_read on public.notifications(user_id, is_read);

-- 3. ACTIVATION DE ROW LEVEL SECURITY (RLS)
alter table public.profiles enable row level security;
alter table public.agencies enable row level security;
alter table public.warehouses enable row level security;
alter table public.reservations enable row level security;
alter table public.parcels enable row level security;
alter table public.favorites enable row level security;
alter table public.reviews enable row level security;
alter table public.notifications enable row level security;

-- 4. POLITIQUES RLS : PROFILES
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id);

-- 5. POLITIQUES RLS : AGENCIES (lecture publique, edition par proprietaire)
drop policy if exists "agencies_read_all" on public.agencies;
create policy "agencies_read_all" on public.agencies
  for select using (true);

drop policy if exists "agencies_insert_owner" on public.agencies;
create policy "agencies_insert_owner" on public.agencies
  for insert with check (auth.uid() = owner_id);

drop policy if exists "agencies_update_owner" on public.agencies;
create policy "agencies_update_owner" on public.agencies
  for update using (auth.uid() = owner_id);

-- 6. POLITIQUES RLS : WAREHOUSES (lecture publique si actif, gestion par agence)
drop policy if exists "warehouses_read_all" on public.warehouses;
create policy "warehouses_read_all" on public.warehouses
  for select using (active = true or exists (
    select 1 from public.agencies a where a.id = agency_id and a.owner_id = auth.uid()
  ));

drop policy if exists "warehouses_manage_owner" on public.warehouses;
create policy "warehouses_manage_owner" on public.warehouses
  for all using (exists (
    select 1 from public.agencies a where a.id = agency_id and a.owner_id = auth.uid()
  )) with check (exists (
    select 1 from public.agencies a where a.id = agency_id and a.owner_id = auth.uid()
  ));

-- 7. POLITIQUES RLS : RESERVATIONS (client voit les siennes, transitaire voit celles de son agence)
drop policy if exists "reservations_select_scoped" on public.reservations;
create policy "reservations_select_scoped" on public.reservations
  for select using (
    client_id = auth.uid()
    or exists (select 1 from public.agencies a where a.id = agency_id and a.owner_id = auth.uid())
  );

drop policy if exists "reservations_insert_client" on public.reservations;
create policy "reservations_insert_client" on public.reservations
  for insert with check (client_id = auth.uid());

drop policy if exists "reservations_update_agency" on public.reservations;
create policy "reservations_update_agency" on public.reservations
  for update using (exists (
    select 1 from public.agencies a where a.id = agency_id and a.owner_id = auth.uid()
  ));

-- 8. POLITIQUES RLS : PARCELS (client voit ses colis, transitaire gere ceux de son agence)
drop policy if exists "parcels_select_scoped" on public.parcels;
create policy "parcels_select_scoped" on public.parcels
  for select using (
    client_id = auth.uid()
    or exists (select 1 from public.agencies a where a.id = agency_id and a.owner_id = auth.uid())
  );

drop policy if exists "parcels_manage_agency" on public.parcels;
create policy "parcels_manage_agency" on public.parcels
  for all using (exists (
    select 1 from public.agencies a where a.id = agency_id and a.owner_id = auth.uid()
  )) with check (exists (
    select 1 from public.agencies a where a.id = agency_id and a.owner_id = auth.uid()
  ));

-- 9. POLITIQUES RLS : FAVORITES
drop policy if exists "favorites_own_all" on public.favorites;
create policy "favorites_own_all" on public.favorites
  for all using (client_id = auth.uid()) with check (client_id = auth.uid());

-- 10. POLITIQUES RLS : REVIEWS (lecture publique, creation par client connecte)
drop policy if exists "reviews_read_all" on public.reviews;
create policy "reviews_read_all" on public.reviews
  for select using (true);

drop policy if exists "reviews_insert_client" on public.reviews;
create policy "reviews_insert_client" on public.reviews
  for insert with check (client_id = auth.uid());

-- 11. POLITIQUES RLS : NOTIFICATIONS
drop policy if exists "notifications_select_own" on public.notifications;
create policy "notifications_select_own" on public.notifications
  for select using (user_id = auth.uid());

drop policy if exists "notifications_update_own" on public.notifications;
create policy "notifications_update_own" on public.notifications
  for update using (user_id = auth.uid());

drop policy if exists "notifications_insert_auth" on public.notifications;
create policy "notifications_insert_auth" on public.notifications
  for insert with check (auth.uid() is not null);

-- 12. STORAGE BUCKET PUBLIC : AVATARS (photos de profil galerie)
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do nothing;

drop policy if exists "avatars_public_read" on storage.objects;
create policy "avatars_public_read" on storage.objects
  for select using (bucket_id = 'avatars');

drop policy if exists "avatars_auth_upload" on storage.objects;
create policy "avatars_auth_upload" on storage.objects
  for insert with check (bucket_id = 'avatars' and auth.uid() is not null);