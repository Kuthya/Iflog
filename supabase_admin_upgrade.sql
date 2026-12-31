-- =====================================================================
-- IFLOG - Espace Super Administrateur (securise RLS)
-- Executez ce script dans Supabase -> SQL Editor -> New query -> Run
-- =====================================================================

-- 1. Ajouter la colonne is_admin sur profiles (false par defaut pour tous)
alter table public.profiles
  add column if not exists is_admin boolean not null default false;

-- 2. Fonction securisee verifiant si l'utilisateur connecte est Admin IFLOG
create or replace function public.is_iflog_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and is_admin = true
  );
$$;

-- 3. Politiques RLS permettant a l'Admin IFLOG de gerer la plateforme
-- PROFILES : lecture de tous les comptes
drop policy if exists "profiles_select_admin" on public.profiles;
create policy "profiles_select_admin" on public.profiles
  for select using (public.is_iflog_admin());

-- AGENCIES : lecture, modification (badge Verifie) et suppression
drop policy if exists "agencies_update_admin" on public.agencies;
create policy "agencies_update_admin" on public.agencies
  for update using (public.is_iflog_admin());

drop policy if exists "agencies_delete_admin" on public.agencies;
create policy "agencies_delete_admin" on public.agencies
  for delete using (public.is_iflog_admin());

-- PARCELS : supervision globale en lecture
drop policy if exists "parcels_select_admin" on public.parcels;
create policy "parcels_select_admin" on public.parcels
  for select using (public.is_iflog_admin());

-- RESERVATIONS : supervision globale en lecture
drop policy if exists "reservations_select_admin" on public.reservations;
create policy "reservations_select_admin" on public.reservations
  for select using (public.is_iflog_admin());

-- REVIEWS : moderation (suppression des avis abusifs)
drop policy if exists "reviews_delete_admin" on public.reviews;
create policy "reviews_delete_admin" on public.reviews
  for delete using (public.is_iflog_admin());

-- NOTIFICATIONS : envoi de notifications officielles IFLOG
drop policy if exists "notifications_select_admin" on public.notifications;
create policy "notifications_select_admin" on public.notifications
  for select using (public.is_iflog_admin());

-- 4. ACTIVER VOTRE COMPTE ADMIN
-- Remplacez l'email ci-dessous par l'email de VOTRE compte IFLOG, puis cliquez sur Run :
-- update public.profiles set is_admin = true where lower(email) = lower('VOTRE_EMAIL@GMAIL.COM');
