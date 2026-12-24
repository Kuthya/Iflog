-- =====================================================================
-- IFLOG - Attribution automatique des colis par numero WhatsApp
-- Executez ce script dans Supabase -> SQL Editor -> New query -> Run
-- =====================================================================

-- 1. Normalisation universelle des numeros WhatsApp (garde les 9 derniers chiffres)
-- Ex: '+243 819 482 397', '00243819482397', '0819482397' -> '819482397'
create or replace function public.normalize_phone_digits(p_phone text)
returns text
language plpgsql
immutable
as $$
declare
  v_digits text;
begin
  v_digits := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if length(v_digits) >= 9 then
    return right(v_digits, 9);
  end if;
  return v_digits;
end;
$$;

-- 2. Index rapide sur les colis sans compte client associe
create index if not exists idx_parcels_unowned on public.parcels(id) where client_id is null;
create index if not exists idx_reservations_unowned on public.reservations(id) where client_id is null;

-- 3. Fonction interne securisee: rattache les colis et genere les notifications passees
create or replace function public._claim_unowned_for_profile(p_user_id uuid, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_norm text;
  v_rec record;
  v_hist jsonb;
  v_title text;
  v_body text;
  v_claimed text[] := array[]::text[];
  v_count int := 0;
  v_res_count int := 0;
begin
  v_norm := public.normalize_phone_digits(p_phone);
  if v_norm is null or length(v_norm) < 8 then
    return jsonb_build_object('claimed_count', 0, 'reservations_count', 0, 'tracking_numbers', to_jsonb(v_claimed));
  end if;

  -- A) Colis sans client_id dont le WhatsApp correspond
  for v_rec in
    select *
    from public.parcels
    where client_id is null
      and public.normalize_phone_digits(whatsapp) = v_norm
  loop
    update public.parcels
    set client_id = p_user_id
    where id = v_rec.id
      and client_id is null;

    if found then
      v_count := v_count + 1;
      v_claimed := array_append(v_claimed, v_rec.tracking_number);

      -- Notification principale de bienvenue / colis retrouve
      v_title := 'Colis retrouvé : ' || v_rec.tracking_number;
      v_body := 'Votre colis (' || coalesce(v_rec.agency_name, 'Agence partenaire') || ') est actuellement "' || v_rec.status || '". Il a été ajouté automatiquement à votre espace Mes colis.';

      if not exists (
        select 1 from public.notifications
        where user_id = p_user_id
          and action_target = v_rec.tracking_number
          and title = v_title
      ) then
        insert into public.notifications (user_id, role, title, body, action_type, action_target, is_read)
        values (p_user_id, 'client', v_title, v_body, 'open_parcel', v_rec.tracking_number, false);
      end if;

      -- Reprise de l'historique existant en notifications lisibles
      if jsonb_typeof(v_rec.history) = 'array' then
        for v_hist in select * from jsonb_array_elements(v_rec.history)
        loop
          v_title := coalesce(v_hist->>'label', v_hist->>'status', 'Mise à jour colis') || ' · ' || v_rec.tracking_number;
          v_body := coalesce(v_hist->>'note', 'Étape enregistrée par ' || coalesce(v_rec.agency_name, 'l''agence'))
                    || case when coalesce(v_hist->>'date', '') <> '' then ' (' || (v_hist->>'date') || ')' else '' end;

          if not exists (
            select 1 from public.notifications
            where user_id = p_user_id
              and action_target = v_rec.tracking_number
              and title = v_title
          ) then
            insert into public.notifications (user_id, role, title, body, action_type, action_target, is_read)
            values (p_user_id, 'client', v_title, v_body, 'open_parcel', v_rec.tracking_number, false);
          end if;
        end loop;
      end if;
    end if;
  end loop;

  -- B) Reservations sans client_id dont le WhatsApp correspond
  update public.reservations
  set client_id = p_user_id
  where client_id is null
    and public.normalize_phone_digits(whatsapp) = v_norm;
  get diagnostics v_res_count = row_count;

  return jsonb_build_object(
    'claimed_count', v_count,
    'reservations_count', v_res_count,
    'tracking_numbers', to_jsonb(v_claimed)
  );
end;
$$;

-- 4. RPC publique callable par l'utilisateur client connecte
create or replace function public.claim_my_parcels_by_whatsapp()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  v_role text;
  v_phone text;
begin
  v_uid := auth.uid();
  if v_uid is null then
    return jsonb_build_object('claimed_count', 0, 'reservations_count', 0, 'tracking_numbers', '[]'::jsonb);
  end if;

  select role, whatsapp into v_role, v_phone
  from public.profiles
  where id = v_uid;

  if v_role is distinct from 'client' or v_phone is null or length(trim(v_phone)) = 0 then
    return jsonb_build_object('claimed_count', 0, 'reservations_count', 0, 'tracking_numbers', '[]'::jsonb);
  end if;

  return public._claim_unowned_for_profile(v_uid, v_phone);
end;
$$;

revoke all on function public.claim_my_parcels_by_whatsapp() from public;
grant execute on function public.claim_my_parcels_by_whatsapp() to authenticated;

-- 5. Trigger automatique des la creation ou la mise a jour du numero WhatsApp du profil client
create or replace function public.trg_fn_claim_parcels_on_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role = 'client' and coalesce(trim(new.whatsapp), '') <> '' then
    perform public._claim_unowned_for_profile(new.id, new.whatsapp);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_claim_parcels_on_profile_save on public.profiles;
create trigger trg_claim_parcels_on_profile_save
  after insert or update of whatsapp on public.profiles
  for each row
  execute function public.trg_fn_claim_parcels_on_profile();
