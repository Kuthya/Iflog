// Supabase Edge Function: scan-shipping-mark (v2)
// Deploiement : Supabase Dashboard -> Edge Functions -> scan-shipping-mark -> remplacer index.ts -> Deploy
// Secret requis : GEMINI_API_KEY (dans Edge Functions -> Secrets)
// Rapidite : thinkingBudget=0 sur gemini-2.5-flash + fallback automatique vers gemini-2.0-flash / gemini-1.5-flash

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

const MODELS = [
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-2.0-flash-lite",
  "gemini-1.5-flash",
];

function extractJson(text: string): Record<string, string> {
  const cleaned = String(text || "").replace(/```json|```/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start) {
    return JSON.parse(cleaned.slice(start, end + 1));
  }
  return JSON.parse(cleaned || "{}");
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

    let lastErr = "Aucun modele Gemini disponible";
    let lastStatus = 502;

    for (const model of MODELS) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const genConfig: Record<string, unknown> = {
        temperature: 0.1,
        maxOutputTokens: 250,
        responseMimeType: "application/json",
      };
      if (model.startsWith("gemini-2.5")) {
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

        return new Response(
          JSON.stringify({
            name: String(parsed.name || "").trim(),
            phone: String(parsed.phone || "").trim(),
            city: String(parsed.city || "").trim(),
            country: String(parsed.country || "").trim(),
            description: String(parsed.description || "").trim(),
            raw_text: String(parsed.raw_text || "").trim(),
            model,
          }),
          { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
        );
      }

      lastStatus = gemRes.status;
      const errBody = await gemRes.text();
      try {
        const errJson = JSON.parse(errBody);
        lastErr = errJson?.error?.message || errBody.slice(0, 220);
      } catch {
        lastErr = errBody.slice(0, 220);
      }

      // If key itself is invalid (401/403), stop trying other models immediately
      if (gemRes.status === 401 || gemRes.status === 403) {
        break;
      }
    }

    return new Response(
      JSON.stringify({ error: `Gemini (${lastStatus}) : ${lastErr}` }),
      { status: 502, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err?.message || err) }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  }
});