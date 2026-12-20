-- IFLOG - Mise a jour optionnelle de la table agencies
-- Permet de partager le logo, la couleur de marque et les details publics avec tous les clients
alter table public.agencies add column if not exists logo_url text;
alter table public.agencies add column if not exists brand_color text default '#0f2532';
alter table public.agencies add column if not exists description text;
alter table public.agencies add column if not exists cities_served text[];
alter table public.agencies add column if not exists countries_served text[];
alter table public.agencies add column if not exists routes text[];
