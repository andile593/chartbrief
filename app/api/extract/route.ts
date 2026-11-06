import { NextRequest, NextResponse } from "next/server";
import { callJSON } from "@/lib/llm";
import { ChartExtraction } from "@/lib/schemas";

const SYSTEM = `You read trading chart screenshots. Return ONLY JSON:
{symbol, timeframe, lastPrice, trend: up|down|range|unclear, supports:[], resistances:[],
 drawnZones:[{low,high,label}], confidence: high|medium|low, notes}
Rules: read prices ONLY from the right-hand price axis or labels visible on the chart.
If a value is not legible use null or omit it and set confidence to low. Never guess.
All prices must be JSON numbers with a dot for decimals and NO thousands separators or quotes: 4072.59, not "4,072.59".
supports, resistances and drawnZones low/high are numbers too. Use empty arrays [] if none are visible.
Never use null for arrays.`;

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const results: Record<string, unknown> = {};
  const entries = [...form.entries()].filter(
    (e): e is [string, File] => e[1] instanceof File
  );

  await Promise.all(
    entries.map(async ([slot, file]) => {
      const data = Buffer.from(await file.arrayBuffer()).toString("base64");
      try {
        const raw = await callJSON(SYSTEM, [
          { text: `Slot label: ${slot}. Extract this chart.` },
          { inlineData: { mimeType: file.type || "image/png", data } },
        ]);
        results[slot] = ChartExtraction.parse(raw);
      } catch (e) {
        results[slot] = { error: String(e) };
      }
    })
  );
  return NextResponse.json(results);
}