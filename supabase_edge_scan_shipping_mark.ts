// Supabase Edge Function: scan-shipping-mark
// Deploiement : Supabase Dashboard -> Edge Functions -> Deploy a new function -> "scan-shipping-mark"
// Secret requis : GEMINI_API_KEY (dans Edge Functions -> Secrets)
// Modele : Gemini 2.5 Flash Vision (rapide, lit l'ecriture manuscrite et tous les formats)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PROMPT = `Tu es un assistant expert en logistique Chine -> Afrique (RDC, Afrique de l'Est/Centrale/Ouest).
Analyse cette photo de shipping mark (etiquette imprimee OU ecrite au stylo/marqueur).
Formats possibles :
- Format court : "Billy Butembo +243819482397"
- Format structure : Name, Post-name, Contact/Tel/WhatsApp, Country/Pays, City/Ville, Product/Produit
- Ecriture manuscrite ou partiellement inclinee/floue

Extrais UNIQUEMENT les informations visibles et retourne un JSON STRICT (sans markdown, sans texte autour) avec exactement ces cles :
{
  "name": "Nom complet du client (Name + Post-name si presents, sinon chaine vide)",
  "phone": "Numero WhatsApp/telephone nettoye avec indicatif si visible (sinon chaine vide)",
  "city": "Ville de destination (sinon chaine vide)",
  "country": "Pays de destination si visible (sinon chaine vide)",
  "description": "Produit/contenu du colis si indique (sinon chaine vide)",
  "raw_text": "Resume court du texte lu sur l'etiquette (max 120 caracteres)"
}`;

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "GEMINI_API_KEY manquant dans les secrets Supabase." }),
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

    const geminiUrl =
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;

    const gemRes = await fetch(geminiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: PROMPT },
              {
                inlineData: {
                  mimeType,
                  data: imageBase64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!gemRes.ok) {
      const errTxt = await gemRes.text();
      return new Response(
        JSON.stringify({ error: "Erreur Gemini Vision", details: errTxt.slice(0, 300) }),
        { status: 502, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    const gemData = await gemRes.json();
    const rawOut = gemData?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    let parsed: Record<string, string> = {};
    try {
      parsed = JSON.parse(rawOut);
    } catch {
      const cleaned = rawOut.replace(/```json|```/gi, "").trim();
      parsed = JSON.parse(cleaned || "{}");
    }

    return new Response(
      JSON.stringify({
        name: String(parsed.name || "").trim(),
        phone: String(parsed.phone || "").trim(),
        city: String(parsed.city || "").trim(),
        country: String(parsed.country || "").trim(),
        description: String(parsed.description || "").trim(),
        raw_text: String(parsed.raw_text || "").trim(),
      }),
      { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err?.message || err) }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  }
});
