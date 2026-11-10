import { z } from "zod";

export const SLOTS = ["DXY", "US10Y", "BRENT", "XAUUSD", "US30"] as const;
export const TFS = ["1D", "4H", "1H", "30M", "15M"] as const;

// ---------- helpers ----------
// "4,072.59", " 4072.59 ", "$4072.59" or 4072.59 -> number; anything else -> null
const toNum = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = parseFloat(v.replace(/[,\s$]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const num = z.preprocess(toNum, z.number());

const numList = z.preprocess(
  v => (Array.isArray(v) ? v.map(toNum).filter((n): n is number => n !== null) : []),
  z.array(z.number())
);

const looseEnum = <T extends string>(values: readonly T[], fallback: T) =>
  z.preprocess(v => {
    const s = String(v ?? "").toLowerCase().trim();
    return (values as readonly string[]).includes(s) ? s : fallback;
  }, z.enum(values as [T, ...T[]]));

const text = z.string().nullish().transform(v => v ?? "");

// ---------- chart extraction ----------
export const ChartExtraction = z.object({
  symbol: text,
  timeframe: text,
  lastPrice: z.preprocess(toNum, z.number().nullable()),
  trend: looseEnum(["up", "down", "range", "unclear"] as const, "unclear"),
  supports: numList,
  resistances: numList,
  drawnZones: z.preprocess(
    v =>
      Array.isArray(v)
        ? v
          .map((z: any) => ({ ...z, low: toNum(z?.low), high: toNum(z?.high) }))
          .filter((z: any) => z.low !== null && z.high !== null)
        : [],
    z.array(z.object({ low: z.number(), high: z.number(), label: z.string().nullish() }))
  ),
  confidence: looseEnum(["high", "medium", "low"] as const, "low"),
  notes: z.string().nullish().transform(v => v ?? undefined),
  swings: z.preprocess(
    v => Array.isArray(v)
      ? v.map((x: any) => {
        const t = String(x?.type ?? "").trim().toUpperCase();
        return {
          type: ["H", "HH", "LH"].includes(t) ? "H"
            : ["L", "LL", "HL"].includes(t) ? "L"
              : t.startsWith("H") ? "H" : t.startsWith("L") ? "L" : "",
          price: toNum(x?.price),
        };
      }).filter(x => x.type && x.price !== null)
      : [],
    z.array(z.object({ type: z.enum(["H", "L"]), price: z.number() }))
  ),
  zones: z.preprocess(
    v => Array.isArray(v)
      ? v.map((x: any) => ({
        kind: /fvg|gap/i.test(String(x?.kind ?? x?.label ?? "")) ? "FVG" : "OB",
        low: toNum(x?.low),
        high: toNum(x?.high),
      })).filter(x => x.low !== null && x.high !== null)
      : [],
    z.array(z.object({ kind: z.enum(["FVG", "OB"]), low: z.number(), high: z.number() }))
  ),
});
export type ChartExtraction = z.infer<typeof ChartExtraction>;

// ---------- brief ----------
const instrument = z.preprocess(v => {
  const s = String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.includes("XAU") || s.includes("GOLD")) return "XAUUSD";
  if (s.includes("US30") || s.includes("DOW")) return "US30";
  if (s.includes("BRENT") || s.includes("UKOIL")) return "BRENT";
  return s;
}, z.enum(["US30", "XAUUSD", "BRENT"]));

const direction = z.preprocess(v => {
  const s = String(v ?? "").toLowerCase();
  if (/short|sell|bear/.test(s)) return "short";
  if (/long|buy|bull/.test(s)) return "long";
  return s;
}, z.enum(["long", "short"]));

export const Setup = z.object({
  instrument,
  direction,
  zone: z.object({ low: num, high: num }),
  trigger: text,
  entry: num,
  stop: num,
  targets: numList.refine(a => a.length >= 1, "At least one target is required"),
  rationale: text,
});

const overall = z.preprocess(v => {
  const s = String(v ?? "").toLowerCase().trim();
  if (/off|bear/.test(s)) return "risk-off";
  if (/^(risk[- ]?on|bull)/.test(s)) return "risk-on";
  return "mixed";
}, z.enum(["risk-on", "risk-off", "mixed"]));

const bias = z.preprocess(v => {
  const s = String(v ?? "").toLowerCase().trim();
  if (/bull|^up|long/.test(s)) return "bullish";
  if (/bear|^down|short/.test(s)) return "bearish";
  return "neutral";
}, z.enum(["bullish", "bearish", "neutral"]));

export const Brief = z.object({
  bias: z.object({
    overall,
    summary: text,
    perInstrument: z.record(z.string(), bias).nullish().transform(v => v ?? {}),
  }),
  newsDrivers: z.array(z.string()).nullish().transform(v => v ?? []),
  setups: z.array(Setup).nullish().transform(v => v ?? []),
  noTradeReason: z.string().nullish().transform(v => v || undefined),
});


export type Brief = z.infer<typeof Brief>;

const verdict = z.preprocess(
  v => (/^\s*(skip|no\b|avoid|pass|do not|don't)/i.test(String(v ?? "")) ? "skip" : "take"),
  z.enum(["take", "skip"])
);

export const BriefV2 = z.object({
  bias: z.object({
    overall,
    summary: text,
    perInstrument: z.record(z.string(), bias).nullish().transform(v => v ?? {}),
  }),
  newsDrivers: z.array(z.string()).nullish().transform(v => v ?? []),
  verdicts: z
    .array(z.object({ id: z.string(), verdict, reason: text }))
    .nullish()
    .transform(v => v ?? []),
  noTradeReason: z.string().nullish().transform(v => v || undefined),
});
export type BriefV2 = z.infer<typeof BriefV2>;

export const BriefV3 = z.object({
  overall,
  summary: text,
  newsDrivers: z.array(z.string()).nullish().transform(v => v ?? []),
  dayPlan: z.array(z.object({ instrument: z.string(), view: text })).nullish().transform(v => v ?? []),
});
export type BriefV3 = z.infer<typeof BriefV3>;