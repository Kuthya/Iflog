// Supabase Edge Function: scan-shipping-mark (v5 - Zero Spam, 1 Requete = 1-3s)
// Deploiement : Supabase Dashboard -> Edge Functions -> scan-shipping-mark -> remplacer index.ts -> Deploy
// Secret requis : GEMINI_API_KEY (dans Edge Functions -> Secrets)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PROMPT = `Tu lis un shipping mark logistique Chine -> Afrique (imprime OU manuscrit au stylo/marqueur).
Exemples:
- "Billy Butembo +243819482397" -> name="Billy", city="Butembo", phone="+243819482397"
- "Name: Kabamba / Post-name: Jean / Tel: 0991234567 / Kinshasa / Chaussures" -> name="Kabamba Jean", phone="0991234567", city="Kinshasa", description="Chaussures"

Retourne UNIQUEMENT un JSON valide (aucun texte autour):
{"name":"","phone":"","city":"","country":"","description":"","raw_text":""}`;

let cachedModel: string | null = null;

function extractJson(text: string): Record<string, string> {
  const cleaned = String(text || "").replace(/```json|```/gi, "").trim();
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  if (s !== -1 && e > s) return JSON.parse(cleaned.slice(s, e + 1));
  return JSON.parse(cleaned || "{}");
}

async function callGeminiOnce(
  model: string,
  apiKey: string,
  imageBase64: string,
  mimeType: string,
  timeoutMs = 8000
): Promise<{ ok: boolean; status: number; err: string; data?: any }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const genConfig: Record<string, unknown> = {
      temperature: 0,
      maxOutputTokens: 180,
      responseMimeType: "application/json",
    };
    if (/2\.5-flash/i.test(model)) {
      genConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: PROMPT },
                { inlineData: { mimeType, data: imageBase64 } },
              ],
            },
          ],
          generationConfig: genConfig,
        }),
        signal: ac.signal,
      }
    );

    if (res.ok) {
      const json = await res.json();
      const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
      let parsed: Record<string, string> = {};
      try { parsed = extractJson(raw); } catch { parsed = {}; }
      return { ok: true, status: 200, err: "", data: parsed };
    }

    const txt = await res.text();
    let msg = txt.slice(0, 180);
    try { msg = JSON.parse(txt)?.error?.message || msg; } catch {}
    return { ok: false, status: res.status, err: msg };
  } catch (e: any) {
    return { ok: false, status: 504, err: e?.name === "AbortError" ? "Timeout 8s" : String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const startedAt = Date.now();
  try {
    const apiKey = (Deno.env.get("GEMINI_API_KEY") || "").trim();
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "Cle GEMINI_API_KEY manquante dans Supabase Secrets." }),
        { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    const body = await req.json();
    const imageBase64 = String(body?.imageBase64 || "").replace(/^data:image\/[a-zA-Z0-9+]+;base64,/, "");
    const mimeType = String(body?.mimeType || "image/jpeg");

    if (!imageBase64) {
      return new Response(
        JSON.stringify({ error: "Image manquante." }),
        { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    // 1 requete directe sur le modele le plus rapide connu, 1 seul fallback si 404/503
    const candidates = cachedModel
      ? [cachedModel, "gemini-2.5-flash-lite", "gemini-2.5-flash"]
      : ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"];
    const unique = [...new Set(candidates)];
    let lastErr = "";
    let lastStatus = 502;

    for (const model of unique) {
      const r = await callGeminiOnce(model, apiKey, imageBase64, mimeType, 8000);
      if (r.ok) {
        cachedModel = model;
        return new Response(
          JSON.stringify({
            name: String(r.data.name || "").trim(),
            phone: String(r.data.phone || "").trim(),
            city: String(r.data.city || "").trim(),
            country: String(r.data.country || "").trim(),
            description: String(r.data.description || "").trim(),
            raw_text: String(r.data.raw_text || "").trim(),
            model,
            ms: Date.now() - startedAt,
          }),
          { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }
      lastStatus = r.status;
      lastErr = `${model} (${r.status}): ${r.err}`;
      // Ne jamais retenter si erreur de cle (401/403) ou quota (429)
      if (r.status === 401 || r.status === 403 || r.status === 429) break;
    }

    return new Response(
      JSON.stringify({ error: lastErr || `Erreur Gemini (${lastStatus})`, ms: Date.now() - startedAt }),
      { status: lastStatus === 429 ? 429 : 502, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err?.message || err) }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  }
});