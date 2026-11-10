import { topDownFor, BreakMode } from "./structure";
import type { CalEvent } from "./calendar";

type Dir = "up" | "down" | "flat";
type Inst = "XAUUSD" | "US30" | "BRENT";
const INSTS: Inst[] = ["XAUUSD", "US30", "BRENT"];

// FRED data older than this many days is shown but does not vote.
// FRED lags by a business day, and weekends add two more, so 5 is the shortest cutoff that works on a Monday.
const MAX_AGE_DAYS = 5;

export type DriverRow = {
  id: string; name: string; text: string; dir: Dir; source: "data" | "chart";
  stale?: boolean; votes: Record<Inst, number>;
};
export type Tilt = { score: number; label: "up" | "mixed" | "down"; text: string };
export type Drivers = { rows: DriverRow[]; releases: string[]; tilt: Record<string, Tilt>; error?: string };

// What a RISING driver does to each instrument (-1 hurts, +1 helps). Edit these to match your own view.
const EFFECT: Record<string, Record<Inst, number>> = {
  realYield: { XAUUSD: -1, US30: -1, BRENT: 0 },
  twoYear:   { XAUUSD: -1, US30: -1, BRENT: 0 },
  dollar:    { XAUUSD: -1, US30: -1, BRENT: -1 },
  brent:     { XAUUSD: -1, US30: -1, BRENT: 1 },   // your rule: oil up = inflation fear = gold and stocks down
  us10y:     { XAUUSD: -1, US30: -1, BRENT: 0 },
};

const ZERO: Record<Inst, number> = { XAUUSD: 0, US30: 0, BRENT: 0 };

async function obs(id: string, n: number): Promise<{ date: string; value: number }[]> {
  const key = process.env.FRED_API_KEY;
  if (!key) throw new Error("FRED_API_KEY is not set");
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${key}&file_type=json&sort_order=desc&limit=${n}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), next: { revalidate: 1800 } });
  if (!res.ok) throw new Error(`${id}: FRED ${res.status}`);
  const data = await res.json();
  return (data.observations ?? [])
    .map((o: any) => ({ date: o.date as string, value: parseFloat(o.value) }))
    .filter((o: { value: number }) => Number.isFinite(o.value));
}

export async function getDrivers(charts: Record<string, any>, mode: BreakMode, events: CalEvent[]): Promise<Drivers> {
  const rows: DriverRow[] = [];
  const releases: string[] = [];
  const errors: string[] = [];

  const vote = (key: string, dir: Dir): Record<Inst, number> => {
    const s = dir === "up" ? 1 : dir === "down" ? -1 : 0;
    return { XAUUSD: EFFECT[key].XAUUSD * s, US30: EFFECT[key].US30 * s, BRENT: EFFECT[key].BRENT * s };
  };

  // 1. market drivers from FRED (last 5 sessions)
  const market = async (key: string, id: string, name: string, unit: "bp" | "pct", flat: number) => {
    try {
      const o = await obs(id, 14);
      if (o.length < 6) throw new Error(`${id}: not enough data`);
      const chg = unit === "bp" ? (o[0].value - o[5].value) * 100 : (o[0].value / o[5].value - 1) * 100;
      const dir: Dir = chg > flat ? "up" : chg < -flat ? "down" : "flat";
      const shown = unit === "bp"
        ? `${o[0].value.toFixed(2)}%, ${chg >= 0 ? "+" : ""}${Math.round(chg)} bp over 5 sessions`
        : `${o[0].value.toFixed(2)}, ${chg >= 0 ? "+" : ""}${chg.toFixed(1)}% over 5 sessions`;
      const ageDays = (Date.now() - new Date(o[0].date).getTime()) / 86400000;
      const stale = ageDays > MAX_AGE_DAYS;
      rows.push({
        id: key, name, source: "data", dir, stale,
        text: `${shown} (to ${o[0].date})${stale ? " - STALE, not counted" : ""}`,
        votes: stale ? { ...ZERO } : vote(key, dir),
      });
    } catch (e) { errors.push(String(e)); }
  };

  // 2. latest data releases (actual vs previous; no consensus is available for free)
  const releaseInfo = async () => {
    try {
      const cpi = await obs("CPIAUCSL", 15);
      if (cpi.length >= 14) {
        const now = (cpi[0].value / cpi[12].value - 1) * 100;
        const prev = (cpi[1].value / cpi[13].value - 1) * 100;
        releases.push(`US CPI: ${now.toFixed(1)}% y/y in ${cpi[0].date.slice(0, 7)}, previous month ${prev.toFixed(1)}%.`);
      }
    } catch (e) { errors.push(String(e)); }
    try {
      const un = await obs("UNRATE", 3);
      if (un.length >= 2) releases.push(`Unemployment rate: ${un[0].value}% in ${un[0].date.slice(0, 7)}, previous ${un[1].value}%.`);
    } catch (e) { errors.push(String(e)); }
    try {
      const pay = await obs("PAYEMS", 4);
      if (pay.length >= 3)
        releases.push(`Nonfarm payrolls: ${Math.round(pay[0].value - pay[1].value)}k in ${pay[0].date.slice(0, 7)}, previous ${Math.round(pay[1].value - pay[2].value)}k (revised figures).`);
    } catch (e) { errors.push(String(e)); }
  };

  await Promise.all([
    market("realYield", "DFII10", "10-year real yield", "bp", 8),
    market("twoYear", "DGS2", "2-year yield (Fed expectations)", "bp", 8),
    market("dollar", "DTWEXBGS", "Broad dollar index", "pct", 0.3),
    market("brent", "DCOILBRENTEU", "Brent crude", "pct", 2.5),
    releaseInfo(),
  ]);

  // 3. your own DXY / US10Y / BRENT charts (always current)
  for (const [inst, key] of [["DXY", "dollar"], ["US10Y", "us10y"], ["BRENT", "brent"]] as const) {
    if (!Object.keys(charts).some(k => k.startsWith(`${inst}_`))) continue;
    const td = topDownFor(inst, charts, mode);
    if (!td.bias) continue;
    const dir: Dir = td.bias === "bullish" ? "up" : "down";
    rows.push({
      id: `${key}-chart`, name: `${inst} chart`, text: `${td.bias}, led by the ${td.primary}`,
      dir, source: "chart", stale: false, votes: vote(key, dir),
    });
  }

  // 4. today's lean per instrument (stale rows are shown but never counted)
  const highSoon = events.find(e => e.impact === "high" && e.hoursAway >= -1 && e.hoursAway <= 24);
  const voting = rows.filter(r => !r.stale);
  const tilt: Record<string, Tilt> = {};
  for (const i of INSTS) {
    const score = voting.reduce((a, r) => a + r.votes[i], 0);
    let label: Tilt["label"] = score >= 2 ? "up" : score <= -2 ? "down" : "mixed";
    if (voting.length < 3) label = "mixed";
    tilt[i] = {
      score, label,
      text: `${voting.length} current drivers (${rows.length - voting.length} stale, not counted), net ${score >= 0 ? "+" : ""}${score}: ${label === "up" ? "leans up" : label === "down" ? "leans down" : "no clear lean"} today.${highSoon ? ` ${highSoon.name} is due ${highSoon.label} SAST and can flip it.` : ""}${voting.length < 3 ? " Too few current drivers to call. Upload the DXY, US10Y and Brent charts." : ""}`,
    };
  }
  return { rows, releases, tilt, error: errors.length ? errors.join("; ") : undefined };
}