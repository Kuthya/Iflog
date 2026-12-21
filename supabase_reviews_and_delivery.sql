-- ============================================================
-- IFLOG - Mise a jour Avis Clients (photo/video) & Historique Livraison
-- Collez ce bloc dans Supabase -> SQL Editor -> Run
-- ============================================================

-- 1. Autoriser le client a confirmer la reception de SON propre colis
-- (afin que le statut "Livré", tout l'historique et "reviewed" restent sauvegardes pour toujours)
drop policy if exists "parcels_client_confirm_delivery" on public.parcels;
create policy "parcels_client_confirm_delivery" on public.parcels
  for update
  using (client_id = auth.uid())
  with check (client_id = auth.uid());

-- 2. Ajouter les colonnes optionnelles photo / video sur les avis clients
alter table public.reviews
  add column if not exists media_url text,
  add column if not exists media_type text;
