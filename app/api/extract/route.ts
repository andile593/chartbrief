import { NextRequest, NextResponse } from "next/server";
import { callJSON, Part, VISION_MODELS } from "@/lib/llm";
import { ChartExtraction } from "@/lib/schemas";

export const maxDuration = 60;

const SYSTEM = `You read trading chart screenshots. You receive one or more images, each preceded by its label.
Return ONLY one JSON object whose keys are EXACTLY the labels given. Each value has this shape:
{symbol, timeframe, lastPrice, swings:[{type,price}], zones:[{kind,low,high}], confidence: high|medium|low, notes}

lastPrice: the current price, from the highlighted price label on the right-hand axis.
swings: the swing highs and swing lows, OLDEST FIRST (left to right on the chart). type is "H" or "L".
  If the chart marks swings with small "H" and "L" labels and dotted lines, use exactly those marks and read
  each price from where its dotted line meets the right-hand price axis.
  Otherwise list the clear pivot highs and lows. Give 6 to 12 swings.
  They normally alternate high, low, high, low, but two highs in a row is fine when no low was marked between them.
zones: shaded rectangles. kind is "FVG" for a box labelled FVG, otherwise "OB". Read low and high from the right-hand axis.
Rules: read prices ONLY from the right-hand price axis. If a value is not legible, leave it out and set confidence to low. Never guess.
All prices must be JSON numbers with a dot for decimals and NO thousands separators or quotes: 4072.59, not "4,072.59".
Use empty arrays [] when nothing is visible. Never use null for arrays. Read each image independently.
  Dotted horizontal lines with an "x", "H", "L", "CHoCH" or "BOS" label are marked swings or breaks. Use their price as a swing.
  On lower timeframes, a grey box is an "OB" and a green box is an "FVG". Read each box's top and bottom from the axis.`;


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