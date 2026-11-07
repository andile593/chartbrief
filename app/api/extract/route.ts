import { NextRequest, NextResponse } from "next/server";
import { callJSON, Part, VISION_MODELS } from "@/lib/llm";
import { ChartExtraction } from "@/lib/schemas";

export const maxDuration = 60;

const SYSTEM = `You read trading chart screenshots. You receive one or more images, each preceded by its label.
Return ONLY one JSON object whose keys are EXACTLY the labels given. Each value has this shape:
{symbol, timeframe, lastPrice, trend: up|down|range|unclear, supports:[], resistances:[],
 drawnZones:[{low,high,label}], confidence: high|medium|low, notes}
Rules: read prices ONLY from the right-hand price axis or labels visible on the chart.
If a value is not legible use null or omit it and set confidence to low. Never guess.
All prices must be JSON numbers with a dot for decimals and NO thousands separators or quotes: 4072.59, not "4,072.59".
supports, resistances and drawnZones low/high are numbers too. Use empty arrays [] if none are visible.
Never use null for arrays. Read each image independently.`;

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const entries = [...form.entries()].filter((e): e is [string, File] => e[1] instanceof File);
  const results: Record<string, unknown> = {};
  if (!entries.length) return NextResponse.json(results);

  const parts: Part[] = [{ text: `Labels in order: ${entries.map(([s]) => s).join(", ")}` }];
  for (const [slot, file] of entries) {
    const data = Buffer.from(await file.arrayBuffer()).toString("base64");
    parts.push({ text: `Image label: ${slot}` });
    parts.push({ inlineData: { mimeType: file.type || "image/jpeg", data } });
  }

  try {
    const raw = (await callJSON(SYSTEM, parts, VISION_MODELS)) as Record<string, unknown>;
    for (const [slot] of entries) {
      try {
        results[slot] = ChartExtraction.parse(raw?.[slot]);
      } catch {
        results[slot] = { error: "The AI returned an unreadable result for this chart." };
      }
    }
  } catch (e) {
    for (const [slot] of entries) results[slot] = { error: String(e) };
  }
  return NextResponse.json(results);
}