const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const list = (v: string | undefined, d: string) =>
  (v || d).split(",").map(s => s.trim()).filter(Boolean);

// Reading charts: many calls, simple task -> light model first (500 per day on free tier)
export const VISION_MODELS = list(
  process.env.GEMINI_VISION_MODELS,
  "gemini-3.1-flash-lite,gemini-3.6-flash"
);
// The brief: one call per analysis -> strongest model first (20 per day on free tier)
export const ANALYSIS_MODELS = list(
  process.env.GEMINI_ANALYSIS_MODELS,
  "gemini-3.8-flash,gemini-3.6-flash,gemini-3.1-flash-lite"
);

export type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

const CALL_TIMEOUT_MS = 25000;   // one model gets up to 25s
const TOTAL_BUDGET_MS = 52000;   // Vercel kills the function at 60s

async function attempt(model: string, system: string, parts: Part[], timeoutMs: number) {
  return fetch(`${BASE}/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.2,
        ...(model.startsWith("gemini-3.8")
          ? { thinkingConfig: { thinkingLevel: "low" } }
          : {}),
      },
    }),
  });
}

export async function callJSON(
  system: string,
  parts: Part[],
  models: string[] = ANALYSIS_MODELS
): Promise<unknown> {
  const started = Date.now();
  const errors: string[] = [];

  for (const model of models) {
    const left = TOTAL_BUDGET_MS - (Date.now() - started);
    if (left < 5000) { errors.push(`${model}: skipped (out of time)`); break; }

    const t0 = Date.now();
    try {
      const res = await attempt(model, system, parts, Math.min(CALL_TIMEOUT_MS, left));
      if (!res.ok) {
        const body = await res.text();
        const kind =
          res.status === 429
            ? /PerDay/i.test(body) ? " daily limit" : /PerMinute/i.test(body) ? " per-minute limit" : " quota"
            : "";
        errors.push(`${model}: HTTP ${res.status}${kind} ${body.slice(0, 120).replace(/\s+/g, " ")}`);
        console.log(`LLM fail ${model} HTTP ${res.status}${kind} after ${Date.now() - t0}ms`);
        continue;
      }
      const data = await res.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      const parsed = JSON.parse(text.replace(/```json|```/g, "").trim());
      console.log(`LLM ok ${model} in ${Date.now() - t0}ms`);
      return parsed;
    } catch (e) {
      const why = /timeout|aborted/i.test(String(e)) ? "timeout" : String(e).slice(0, 100);
      errors.push(`${model}: ${why}`);
      console.log(`LLM fail ${model} ${why} after ${Date.now() - t0}ms`);
    }
  }
  throw new Error("All models failed -> " + errors.join(" | "));
}