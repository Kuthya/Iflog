-- ============================================================
-- IFLOG - Gestion des employes d'agence (Equipe & Permissions)
-- Collez ce script dans Supabase -> SQL Editor -> Run
-- ============================================================

-- 1. Table des employes rattaches a une agence
create table if not exists public.agency_employees (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies(id) on delete cascade,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  full_name text not null,
  job_title text not null default 'Agent entrepôt',
  email text not null,
  whatsapp text default '',
  avatar_url text default '',
  avatar_id text default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_agency_employees_agency on public.agency_employees(agency_id);
create index if not exists idx_agency_employees_user on public.agency_employees(user_id);

alter table public.agency_employees enable row level security;

-- 2. Politiques RLS pour agency_employees
drop policy if exists "employees_select_owner_or_self" on public.agency_employees;
create policy "employees_select_owner_or_self" on public.agency_employees
  for select using (
    user_id = auth.uid()
    or exists (
      select 1 from public.agencies a
      where a.id = agency_employees.agency_id and a.owner_id = auth.uid()
    )
  );

drop policy if exists "employees_update_self_or_owner" on public.agency_employees;
create policy "employees_update_self_or_owner" on public.agency_employees
  for update using (
    user_id = auth.uid()
    or exists (
      select 1 from public.agencies a
      where a.id = agency_employees.agency_id and a.owner_id = auth.uid()
    )
  );

drop policy if exists "employees_delete_owner" on public.agency_employees;
create policy "employees_delete_owner" on public.agency_employees
  for delete using (
    exists (
      select 1 from public.agencies a
      where a.id = agency_employees.agency_id and a.owner_id = auth.uid()
    )
  );

-- 3. Autoriser les employes actifs a consulter et gerer les COLIS de leur agence
drop policy if exists "parcels_select_employee" on public.parcels;
create policy "parcels_select_employee" on public.parcels
  for select using (
    exists (
      select 1 from public.agency_employees e
      where e.agency_id = parcels.agency_id
        and e.user_id = auth.uid()
        and e.active = true
    )
  );

drop policy if exists "parcels_insert_employee" on public.parcels;
create policy "parcels_insert_employee" on public.parcels
  for insert with check (
    exists (
      select 1 from public.agency_employees e
      where e.agency_id = parcels.agency_id
        and e.user_id = auth.uid()
        and e.active = true
    )
  );

drop policy if exists "parcels_update_employee" on public.parcels;
create policy "parcels_update_employee" on public.parcels
  for update using (
    exists (
      select 1 from public.agency_employees e
      where e.agency_id = parcels.agency_id
        and e.user_id = auth.uid()
        and e.active = true
    )
  );

-- 4. Autoriser les employes actifs a consulter et valider les RESERVATIONS de leur agence
drop policy if exists "reservations_select_employee" on public.reservations;
create policy "reservations_select_employee" on public.reservations
  for select using (
    exists (
      select 1 from public.agency_employees e
      where e.agency_id = reservations.agency_id
        and e.user_id = auth.uid()
        and e.active = true
    )
  );

drop policy if exists "reservations_update_employee" on public.reservations;
create policy "reservations_update_employee" on public.reservations
  for update using (
    exists (
      select 1 from public.agency_employees e
      where e.agency_id = reservations.agency_id
        and e.user_id = auth.uid()
        and e.active = true
    )
  );
