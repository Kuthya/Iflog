// Supabase Edge Function: manage-employee
// Deploiement : Supabase Dashboard -> Edge Functions -> Create new edge function -> nom: "manage-employee"
// Aucun secret manuel requis : SUPABASE_URL, SUPABASE_ANON_KEY et SUPABASE_SERVICE_ROLE_KEY sont fournis automatiquement par Supabase.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const authHeader = req.headers.get("Authorization") || "";

    if (!supabaseUrl || !serviceKey) {
      return new Response(
        JSON.stringify({ error: "Configuration serveur Supabase manquante." }),
        { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Verifier l'utilisateur connecte (proprietaire de l'agence)
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const { data: userData, error: userErr } = await admin.auth.getUser(token);
    if (userErr || !userData?.user) {
      return new Response(
        JSON.stringify({ error: "Session invalide. Reconnectez-vous." }),
        { status: 401, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }
    const ownerId = userData.user.id;

    // Recuperer l'agence possedee par cet utilisateur
    const { data: agency, error: agErr } = await admin
      .from("agencies")
      .select("id, name, city, country")
      .eq("owner_id", ownerId)
      .maybeSingle();

    if (agErr || !agency) {
      return new Response(
        JSON.stringify({ error: "Seul le propriétaire d'une agence peut gérer les employés." }),
        { status: 403, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    const body = await req.json();
    const action = String(body?.action || "").trim();

    if (action === "create") {
      const fullName = String(body?.full_name || "").trim();
      const jobTitle = String(body?.job_title || "Agent entrepôt").trim();
      const email = String(body?.email || "").trim().toLowerCase();
      const password = String(body?.password || "");
      const whatsapp = String(body?.whatsapp || "").trim();

      if (!fullName || !email || password.length < 6) {
        return new Response(
          JSON.stringify({ error: "Nom, e-mail et mot de passe (6 caractères minimum) sont requis." }),
          { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          role: "employee",
          full_name: fullName,
          job_title: jobTitle,
          whatsapp,
          agency_id: agency.id,
          agency_name: agency.name,
        },
      });

      if (createErr || !created?.user) {
        return new Response(
          JSON.stringify({ error: createErr?.message || "Impossible de créer le compte employé." }),
          { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      const newUserId = created.user.id;

      // Creer aussi la fiche profil (role forwarder pour compatibilite)
      await admin.from("profiles").upsert({
        id: newUserId,
        role: "forwarder",
        full_name: fullName,
        whatsapp,
        email,
      });

      const { data: empRow, error: empErr } = await admin
        .from("agency_employees")
        .insert({
          agency_id: agency.id,
          user_id: newUserId,
          full_name: fullName,
          job_title: jobTitle,
          email,
          whatsapp,
          active: true,
        })
        .select()
        .single();

      if (empErr) {
        await admin.auth.admin.deleteUser(newUserId).catch(() => {});
        return new Response(
          JSON.stringify({ error: empErr.message }),
          { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify({ ok: true, employee: empRow }),
        { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    if (action === "update_password") {
      const empUserId = String(body?.user_id || "").trim();
      const newPassword = String(body?.password || "");
      if (!empUserId || newPassword.length < 6) {
        return new Response(
          JSON.stringify({ error: "Identifiant employé et nouveau mot de passe (6+ caractères) requis." }),
          { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      const { data: checkEmp } = await admin
        .from("agency_employees")
        .select("id")
        .eq("agency_id", agency.id)
        .eq("user_id", empUserId)
        .maybeSingle();

      if (!checkEmp) {
        return new Response(
          JSON.stringify({ error: "Employé introuvable dans votre agence." }),
          { status: 404, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      const { error: updErr } = await admin.auth.admin.updateUserById(empUserId, {
        password: newPassword,
      });

      if (updErr) {
        return new Response(
          JSON.stringify({ error: updErr.message }),
          { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify({ ok: true }),
        { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    if (action === "delete") {
      const empUserId = String(body?.user_id || "").trim();
      if (!empUserId) {
        return new Response(
          JSON.stringify({ error: "Identifiant employé manquant." }),
          { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      const { data: checkEmp } = await admin
        .from("agency_employees")
        .select("id")
        .eq("agency_id", agency.id)
        .eq("user_id", empUserId)
        .maybeSingle();

      if (!checkEmp) {
        return new Response(
          JSON.stringify({ error: "Employé introuvable dans votre agence." }),
          { status: 404, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      await admin.from("agency_employees").delete().eq("id", checkEmp.id);
      await admin.from("profiles").delete().eq("id", empUserId);
      await admin.auth.admin.deleteUser(empUserId).catch(() => {});

      return new Response(
        JSON.stringify({ ok: true }),
        { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({ error: "Action inconnue." }),
      { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err?.message || err) }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  }
});
