// Supabase Edge Function: scan-shipping-mark (v4 - Ultra Rapide 1-2s)
// Deploiement : Supabase Dashboard -> Edge Functions -> scan-shipping-mark -> remplacer index.ts -> Deploy
// Secret requis : GEMINI_API_KEY (dans Edge Functions -> Secrets)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Prompt court = moins de tokens = reponse beaucoup plus rapide (1 a 2 secondes)
const PROMPT = `Lis ce shipping mark (imprime ou manuscrit). Retourne UNIQUEMENT un JSON strict:
{"name":"","phone":"","city":"","country":"","description":"","raw_text":""}
Regles: name=nom client, phone=numero tel/WhatsApp avec indicatif si visible, city=ville, country=pays si visible, description=produit si visible, raw_text=resume court (max 80 car). Vide si illisible.`;

let cachedWorkingModel: string | null = null;

function extractJson(text: string): Record<string, string> {
  const cleaned = String(text || "").replace(/```json|```/gi, "").trim();
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  if (s !== -1 && e > s) return JSON.parse(cleaned.slice(s, e + 1));
  return JSON.parse(cleaned || "{}");
}

async function fetchWithTimeout(url: string, opts: RequestInit, ms = 5500): Promise<Response> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ac.signal });
  } finally {
    clearTimeout(t);
  }
}

async function discoverFastModel(apiKey: string): Promise<string | null> {
  try {
    const res = await fetchWithTimeout(
      "https://generativelanguage.googleapis.com/v1beta/models",
      { headers: { "x-goog-api-key": apiKey } },
      4000
    );
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data?.models) ? data.models : [];
    const usable = list
      .filter((m: any) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes("generateContent") &&
        typeof m.name === "string"
      )
      .map((m: any) => m.name.replace(/^models\//, ""))
      .filter((n: string) => /gemini/i.test(n) && /flash/i.test(n) && !/embedding|imagen|veo|tts|audio|live|aqa|thinking/i.test(n));

    if (!usable.length) return null;
    // Priorite absolute aux modeles "flash-lite" et "flash" (les plus rapides)
    usable.sort((a: string, b: string) => {
      const sc = (n: string) => {
        if (/2\.5-flash-lite/i.test(n)) return 0;
        if (/2\.0-flash-lite/i.test(n)) return 1;
        if (/2\.5-flash$/i.test(n)) return 2;
        if (/2\.0-flash$/i.test(n)) return 3;
        if (/flash-latest/i.test(n)) return 4;
        return 5;
      };
      return sc(a) - sc(b);
    });
    return usable[0];
  } catch {
    return null;
  }
}

async function callModelFast(
  model: string,
  apiKey: string,
  imageBase64: string,
  mimeType: string
): Promise<{ ok: boolean; status: number; err: string; data?: any }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const genConfig: Record<string, unknown> = {
    temperature: 0,
    maxOutputTokens: 160,
    responseMimeType: "application/json",
  };
  if (/2\.5-flash/i.test(model)) {
    genConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  try {
    const gemRes = await fetchWithTimeout(
      url,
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
      },
      5500
    );

    if (gemRes.ok) {
      const gemData = await gemRes.json();
      const rawOut = gemData?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
      let parsed: Record<string, string> = {};
      try { parsed = extractJson(rawOut); } catch { parsed = {}; }
      return { ok: true, status: 200, err: "", data: parsed };
    }

    const errBody = await gemRes.text();
    let errMsg = errBody.slice(0, 180);
    try { errMsg = JSON.parse(errBody)?.error?.message || errMsg; } catch {}
    return { ok: false, status: gemRes.status, err: errMsg };
  } catch (e: any) {
    return { ok: false, status: 504, err: e?.name === "AbortError" ? "Timeout 5.5s" : String(e?.message || e) };
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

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

    // 1. Si un modele a deja marche, l'appeler directement en priorite (0 latence)
    const tried = new Set<string>();
    const fastList = [
      ...(cachedWorkingModel ? [cachedWorkingModel] : []),
      "gemini-2.5-flash-lite",
      "gemini-2.5-flash",
      "gemini-2.0-flash-lite",
      "gemini-2.0-flash",
    ];
    let lastErr = "";
    let lastStatus = 502;

    for (const model of fastList) {
      if (tried.has(model)) continue;
      tried.add(model);
      const r = await callModelFast(model, apiKey, imageBase64, mimeType);
      if (r.ok) {
        cachedWorkingModel = model;
        return new Response(
          JSON.stringify({
            name: String(r.data.name || "").trim(),
            phone: String(r.data.phone || "").trim(),
            city: String(r.data.city || "").trim(),
            country: String(r.data.country || "").trim(),
            description: String(r.data.description || "").trim(),
            raw_text: String(r.data.raw_text || "").trim(),
            model,
          }),
          { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }
      lastStatus = r.status;
      lastErr = `${model}: ${r.err}`;
      if (r.status === 401 || r.status === 403) {
        return new Response(
          JSON.stringify({ error: `Cle Gemini invalide (${r.status}) : ${r.err}` }),
          { status: 502, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }
    }

    // 2. Ultime fallback rapide : 1 seul modele trouve via ListModels
    const disc = await discoverFastModel(apiKey);
    if (disc && !tried.has(disc)) {
      const r = await callModelFast(disc, apiKey, imageBase64, mimeType);
      if (r.ok) {
        cachedWorkingModel = disc;
        return new Response(
          JSON.stringify({
            name: String(r.data.name || "").trim(),
            phone: String(r.data.phone || "").trim(),
            city: String(r.data.city || "").trim(),
            country: String(r.data.country || "").trim(),
            description: String(r.data.description || "").trim(),
            raw_text: String(r.data.raw_text || "").trim(),
            model: disc,
          }),
          { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }
      lastErr = `${disc}: ${r.err}`;
    }

    return new Response(
      JSON.stringify({ error: `Gemini (${lastStatus}) : ${lastErr || "Timeout"}` }),
      { status: 502, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err?.message || err) }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  }
});