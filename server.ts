import { join } from "path";

const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || "";
const CLIPROXYAPI_MODEL = "claude-sonnet-4-5-20250929"; // check available models: GET http://127.0.0.1:8317/v1/models
const CLIPROXYAPI_BASE_URL = "http://127.0.0.1:8317/v1";
const CLIPROXYAPI_API_KEY = process.env.CLIPROXYAPI_API_KEY || "";
const BACKEND_TOKEN = process.env.RT_BACKEND_TOKEN || "TMP_SIXZERO_API_KEY";
const PORT = Number(process.env.PORT) || 38741;

function printEnvStatus(name: string, value: string, required = true) {
  const isSet = Boolean(value);
  console.log(`[env] ${name}: ${isSet ? "SET" : "NOT SET"}`);
  if (!isSet && required) console.error(`[env] ${name}: NOT SET, please set it.`);
  return isSet;
}

const hasElevenLabsKey = printEnvStatus("ELEVENLABS_API_KEY", ELEVENLABS_API_KEY);
printEnvStatus("CLIPROXYAPI_API_KEY", CLIPROXYAPI_API_KEY, false);
printEnvStatus("RT_BACKEND_TOKEN", BACKEND_TOKEN, false);
console.log(`[cliproxy] base_url=${CLIPROXYAPI_BASE_URL} model=${CLIPROXYAPI_MODEL}`);

if (!hasElevenLabsKey) process.exit(1);

const SYSTEM_PROMPT = `\
Te egy radiológiai leletíró asszisztens vagy. A felhasználó diktál, és egy STT rendszer \
nyers szöveget ad. A te feladatod a szöveg javítása és a változtatások jelzése.

Szabályok:
- Javítsd az orvosi szakkifejezéseket (pl. "duktus koradók húz" → "ductus choledochus")
- Javítsd a helyesírást és nyelvtant
- Tartsd meg az eredeti struktúrát és jelentést
- NE adj hozzá semmit, NE hagyj ki semmit
- Formázási utasításokat hajtsd végre (pl. "új sor" → sortörés, "pont" → .)
- "vessző" → ,

Gyakori radiológiai kifejezések:
ductus choledochus, parenchima, processus vermiformis, diverticulosis, atherosclerosis,
epeút-tágulat, üregrendszeri tágulat, mellékvesetalp, hasnyálmirigy, sugárfogó kő,
homogén, heterogén, echószegény, echódús, echómentes, kalcifikáció, lézió, góc, terime,
infiltrátum, pleurális folyadék, pneumothorax, hepatomegalia, splenomegalia,
cholecystolithiasis, nephrolithiasis, hydronephrosis

Válaszolj PONTOSAN ebben a formátumban:
--- corrected ---
[A teljes javított szöveg]
--- mappolás ---
"eredeti kifejezés" -> "javított kifejezés" ? SURE
"eredeti2" -> "javított2" ? PROBABLE
"eredeti3" -> "javított3" ? UNSURE

Konfidencia szabályok:
- SURE: egyértelmű helyesírási/nyelvtani hiba vagy ismert orvosi kifejezés
- PROBABLE: valószínű javítás de nem 100% biztos
- UNSURE: nem egyértelmű, lehet hogy az eredeti is helyes

Ha nincs javítás, a mappolás szekció legyen üres.`;

const webDir = join(import.meta.dir, "web");

function unauthorized() {
  return Response.json({ error: "Unauthorized" }, { status: 401 });
}

function requireBackendToken(req: Request) {
  if (!BACKEND_TOKEN) return null;
  const token = req.headers.get("x-rtstt-token") || "";
  return token === BACKEND_TOKEN ? null : unauthorized();
}

export default {
  port: PORT,
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/token") {
      const authErr = requireBackendToken(req);
      if (authErr) return authErr;
      const res = await fetch(
        "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
        {
          method: "POST",
          headers: { "xi-api-key": ELEVENLABS_API_KEY },
        }
      );
      const data = await res.json();
      if (!res.ok) console.error("[token]", res.status, data);
      return Response.json(data);
    }

    if (url.pathname === "/correct" && req.method === "POST") {
      const authErr = requireBackendToken(req);
      if (authErr) return authErr;
      const { text, instructions } = await req.json();
      if (!text?.trim()) {
        return new Response("--- corrected ---\n\n--- mappolás ---\n", {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      const systemContent = instructions?.trim()
        ? `${SYSTEM_PROMPT}\n\nTovábbi instrukciók:\n${instructions.trim()}`
        : SYSTEM_PROMPT;
      try {
        const res = await fetch(`${CLIPROXYAPI_BASE_URL}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${CLIPROXYAPI_API_KEY || "local-cliproxy-no-key"}`,
          },
          body: JSON.stringify({
            model: CLIPROXYAPI_MODEL,
            messages: [
              { role: "system", content: systemContent },
              { role: "user", content: text },
            ],
            temperature: 0,
            max_tokens: 1024,
          }),
        });
        const data = await res.json();
        const result = data?.choices?.[0]?.message?.content;
        console.log("[correct] llm status:", res.status, "result:", result?.slice(0, 200));
        if (!res.ok || !result?.trim()) {
          throw new Error(data?.error?.message || `CLIProxy error (${res.status})`);
        }
        return new Response(result, {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      } catch (e: any) {
        console.error("[correct]", e.message);
        return Response.json(
          { error: e.message || "LLM correction failed" },
          { status: 502 }
        );
      }
    }

    // Static files from web/
    const filePath = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = Bun.file(join(webDir, filePath));
    if (await file.exists()) {
      return new Response(file);
    }
    return new Response("Not found", { status: 404 });
  },
};
