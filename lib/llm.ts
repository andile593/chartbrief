const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const MODELS = [
  process.env.GEMINI_MODEL || "gemini-3.8-flash",
  ...(process.env.GEMINI_FALLBACK_MODELS?.split(",").map(s => s.trim()).filter(Boolean) ?? []),
];

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function attempt(model: string, system: string, parts: Part[]) {
  return fetch(`${BASE}/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(25000),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.2,
        // Only the 3.8 model gets the thinking setting; older ones may reject it
        ...(model.startsWith("gemini-3.8")
          ? { thinkingConfig: { thinkingLevel: "low" } }
          : {}),
      },
    }),
  });
}

export async function callJSON(system: string, parts: Part[]): Promise<unknown> {
  const started = Date.now();
  let lastErr = "";

  for (const model of MODELS) {
    for (let i = 0; i < 2; i++) {
      if (Date.now() - started > 40000) throw new Error(lastErr || "Out of time budget");
      let res: Response;
      try {
        res = await attempt(model, system, parts);
      } catch (e) {
        lastErr = `${model} network/timeout: ${String(e)}`;
        break; // move on to the next model
      }

      if (res.ok) {
        const data = await res.json();
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
        return JSON.parse(text.replace(/```json|```/g, "").trim());
      }

      lastErr = `LLM ${res.status} (${model}): ${await res.text()}`;

      // Busy or rate-limited: wait and retry this model, then fall through to the next
      if (res.status === 503 || res.status === 429) {
        await sleep(2000 * 2 ** i); // 2s, then 4s
        continue;
      }
      break; // any other error: skip to the next model instead of giving up
    }
  }
  throw new Error(lastErr);
}