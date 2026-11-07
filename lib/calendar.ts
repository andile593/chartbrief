import { DateTime } from "luxon";
import rules from "./rules.json";

export type CalEvent = {
  name: string;
  impact: "high" | "medium";
  whenSAST: string;   // ISO string in SAST
  label: string;      // e.g. "Fri 4 Dec 15:30"
  hoursAway: number;
};

type Rule = { match: RegExp; label: string; impact: "high" | "medium"; etTime: string };

// FRED gives dates only, so these are the USUAL release times (US Eastern)
const RULES: Rule[] = [
  { match: /^employment situation/i, label: "US jobs report (NFP)", impact: "high", etTime: "08:30" },
  { match: /^consumer price index/i, label: "US CPI inflation", impact: "high", etTime: "08:30" },
  { match: /^personal income and outlays/i, label: "US PCE inflation", impact: "high", etTime: "08:30" },
  { match: /^gross domestic product/i, label: "US GDP", impact: "high", etTime: "08:30" },
  { match: /^producer price index/i, label: "US PPI", impact: "medium", etTime: "08:30" },
  { match: /advance monthly sales for retail/i, label: "US retail sales", impact: "medium", etTime: "08:30" },
  { match: /^job openings and labor turnover/i, label: "US JOLTS job openings", impact: "medium", etTime: "10:00" },
  { match: /^unemployment insurance weekly claims/i, label: "US jobless claims", impact: "medium", etTime: "08:30" },
];
const EXCLUDE = /county|state|metropolitan|industry|regional|\bby \b/i;

const WINDOW_BEFORE_H = -3;
export const WINDOW_AFTER_H = Number(process.env.CAL_WINDOW_H) || 96;

function toEvent(label: string, impact: "high" | "medium", dateISO: string, etTime: string, now: DateTime): CalEvent | null {
  const dt = DateTime.fromISO(`${dateISO}T${etTime}`, { zone: "America/New_York" });
  if (!dt.isValid) return null;
  const hoursAway = dt.diff(now, "hours").hours;
  if (hoursAway < WINDOW_BEFORE_H || hoursAway > WINDOW_AFTER_H) return null;
  const sast = dt.setZone("Africa/Johannesburg");
  return {
    name: label,
    impact,
    whenSAST: sast.toISO()!,
    label: sast.setLocale("en").toFormat("ccc d LLL HH:mm"),
    hoursAway: Math.round(hoursAway * 10) / 10,
  };
}

export async function getCalendar(): Promise<{ events: CalEvent[]; error?: string }> {
  const now = DateTime.now();
  const events: CalEvent[] = [];

  // FOMC (from rules.json)
  for (const d of rules.fomc.decisionDates) {
    const e = toEvent("FOMC rate decision", "high", d, rules.fomc.etTime, now);
    if (e) events.push(e);
  }
  for (const d of rules.fomc.minutesDates) {
    const e = toEvent("FOMC minutes", "medium", d, rules.fomc.etTime, now);
    if (e) events.push(e);
  }

  // Everything else from FRED
  const key = process.env.FRED_API_KEY;
  if (!key) return { events: sortEvents(events), error: "FRED_API_KEY is not set (FOMC dates only)" };

    try {
    // Ask only for the dates we need, oldest first
    const start = now.minus({ days: 1 }).toISODate();
    const end = now.plus({ hours: WINDOW_AFTER_H + 24 }).toISODate();
    const base =
      "https://api.stlouisfed.org/fred/releases/dates" +
      `?api_key=${key}&file_type=json&include_release_dates_with_no_data=true` +
      `&realtime_start=${start}&realtime_end=${end}` +
      "&order_by=release_date&sort_order=asc&limit=1000";

    const rows: any[] = [];
    let total = 0;
    for (let page = 0; page < 5; page++) {
      const res = await fetch(`${base}&offset=${page * 1000}`, {
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`FRED responded ${res.status}`);
      const data = await res.json();
      total = data.count ?? 0;
      rows.push(...(data.release_dates ?? []));
      if (rows.length >= total || (data.release_dates ?? []).length === 0) break;
    }

    
    const seen = new Set<string>();
    for (const r of rows) {
      const name = String(r.release_name ?? "");
      if (EXCLUDE.test(name)) continue;
      const rule = RULES.find(x => x.match.test(name));
      if (!rule) continue;
      const e = toEvent(rule.label, rule.impact, r.date, rule.etTime, now);
      if (!e) continue;
      const k = `${rule.label}|${r.date}`;
      if (seen.has(k)) continue;
      seen.add(k);
      events.push(e);
    }
    return { events: sortEvents(events) };
  } catch (e) {
    return { events: sortEvents(events), error: `Calendar fetch failed: ${String(e)}` };
  }
}

const sortEvents = (a: CalEvent[]) => a.sort((x, y) => x.whenSAST.localeCompare(y.whenSAST));