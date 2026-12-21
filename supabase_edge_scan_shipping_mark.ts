// Supabase Edge Function: scan-shipping-mark (v3)
// Auto-decouverte du modele Gemini actif via ListModels + reponse ultra-rapide
// Secret requis : GEMINI_API_KEY (dans Edge Functions -> Secrets)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PROMPT = `Tu es un assistant expert en logistique Chine -> Afrique (RDC, Afrique Centrale/Est/Ouest).
Analyse cette image de shipping mark (etiquette imprimee OU ecrite au stylo/marqueur).
Formats possibles :
- Format court : "Billy Butembo +243819482397"
- Format structure : Name, Post-name, Contact/Tel/WhatsApp, Country/Pays, City/Ville, Product/Produit
- Ecriture manuscrite, inclinee ou partiellement floue

Si aucun texte de client/shipping mark n'est lisible dans l'image, retourne toutes les chaines vides.
Sinon, extrais UNIQUEMENT les informations visibles et retourne un JSON STRICT (sans markdown) avec exactement ces cles :
{
  "name": "Nom complet du client (Name + Post-name si presents, sinon chaine vide)",
  "phone": "Numero WhatsApp/telephone nettoye avec indicatif si visible (sinon chaine vide)",
  "city": "Ville de destination (sinon chaine vide)",
  "country": "Pays de destination si visible (sinon chaine vide)",
  "description": "Produit/contenu du colis si indique (sinon chaine vide)",
  "raw_text": "Resume court du texte lu (max 100 caracteres)"
}`;

let cachedWorkingModel: string | null = null;

function extractJson(text: string): Record<string, string> {
  const cleaned = String(text || "").replace(/```json|```/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start) {
    return JSON.parse(cleaned.slice(start, end + 1));
  }
  return JSON.parse(cleaned || "{}");
}

async function discoverGeminiModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
      headers: { "x-goog-api-key": apiKey },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.models) ? data.models : [];
    const supported = list
      .filter((m: any) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes("generateContent") &&
        typeof m.name === "string"
      )
      .map((m: any) => m.name.replace(/^models\//, ""))
      .filter((n: string) => /gemini/i.test(n) && !/embedding|imagen|veo|tts|audio|live|aqa/i.test(n));

    // Prefer fastest Flash models first
    supported.sort((a: string, b: string) => {
      const score = (n: string) => {
        if (/2\.5-flash-lite/i.test(n)) return 1;
        if (/2\.5-flash$/i.test(n)) return 0;
        if (/2\.5-flash/i.test(n)) return 2;
        if (/flash-latest/i.test(n)) return 3;
        if (/flash/i.test(n)) return 4;
        return 5;
      };
      return score(a) - score(b);
    });
    return supported.slice(0, 6);
  } catch {
    return [];
  }
}

async function callModel(
  model: string,
  apiKey: string,
  imageBase64: string,
  mimeType: string
): Promise<{ ok: boolean; status: number; err: string; data?: any }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const genConfig: Record<string, unknown> = {
    temperature: 0.1,
    maxOutputTokens: 250,
    responseMimeType: "application/json",
  };
  if (/2\.5-flash/i.test(model)) {
    genConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const gemRes = await fetch(url, {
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
  });

  if (gemRes.ok) {
    const gemData = await gemRes.json();
    const rawOut = gemData?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    let parsed: Record<string, string> = {};
    try {
      parsed = extractJson(rawOut);
    } catch {
      parsed = {};
    }
    return { ok: true, status: 200, err: "", data: parsed };
  }

  const errBody = await gemRes.text();
  let errMsg = errBody.slice(0, 200);
  try {
    const j = JSON.parse(errBody);
    errMsg = j?.error?.message || errMsg;
  } catch {
    // keep raw snippet
  }
  return { ok: false, status: gemRes.status, err: errMsg };
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const apiKey = (Deno.env.get("GEMINI_API_KEY") || "").trim();
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "Cle GEMINI_API_KEY manquante dans Supabase -> Edge Functions -> Secrets." }),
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

    // 1. Try cached model first, then fast defaults
    const tried = new Set<string>();
    const initialCandidates = [
      ...(cachedWorkingModel ? [cachedWorkingModel] : []),
      "gemini-2.5-flash",
      "gemini-flash-latest",
      "gemini-2.5-flash-lite",
      "gemini-2.0-flash",
    ];
    const errors: string[] = [];
    let lastStatus = 502;

    for (const model of initialCandidates) {
      if (tried.has(model)) continue;
      tried.add(model);
      const r = await callModel(model, apiKey, imageBase64, mimeType);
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
      errors.push(`${model}: ${r.status} ${r.err.slice(0, 90)}`);
      if (r.status === 401 || r.status === 403) {
        return new Response(
          JSON.stringify({ error: `Cle Gemini invalide (${r.status}) : ${r.err}` }),
          { status: 502, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }
    }

    // 2. Dynamic auto-discovery via ListModels (guaranteed to find active models for this key)
    const discovered = await discoverGeminiModels(apiKey);
    for (const model of discovered) {
      if (tried.has(model)) continue;
      tried.add(model);
      const r = await callModel(model, apiKey, imageBase64, mimeType);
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
      errors.push(`${model}: ${r.status} ${r.err.slice(0, 90)}`);
    }

    return new Response(
      JSON.stringify({
        error: `Gemini (${lastStatus}) : ${errors[0] || "Aucun modele disponible."}`,
      }),
      { status: 502, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err?.message || err) }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  }
});