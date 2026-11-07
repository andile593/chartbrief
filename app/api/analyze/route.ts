import { NextRequest, NextResponse } from "next/server";
import { MongoClient } from "mongodb";
import rules from "@/lib/rules.json";
import { callJSON } from "@/lib/llm";
import { BriefV2 } from "@/lib/schemas";
import { sizeTrade } from "@/lib/risk";
import { nowSAST } from "@/lib/tz";
import { getCalendar, WINDOW_AFTER_H } from "@/lib/calendar";
import { crossCheck } from "@/lib/crosscheck";
import { playbook, topDownFor, BreakMode } from "@/lib/structure";

const client = new MongoClient(process.env.MONGODB_URI!);
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const { charts, account, mode: rawMode } = await req.json();
    const mode: BreakMode = rawMode === "wick" ? "wick" : "close";

    await client.connect();
    const db = client.db("chartbrief");

    // News (last 36h, with age so the model can trust the newer headline)
    const news = await db.collection("news")
      .find({ published: { $gte: new Date(Date.now() - 36 * 3600 * 1000) } })
      .sort({ score: -1 }).limit(15).toArray();
    const headlines = news.map(n => {
      const ageH = Math.round((Date.now() - new Date(n.published).getTime()) / 36e5);
      return `- [${n.tags.join(",")}] ${n.title} (${n.source}, ${ageH}h ago)`;
    }).join("\n");

    // Calendar
    const cal = await getCalendar();
    const calText = cal.events.length
      ? cal.events.map(e => `- [${e.impact.toUpperCase()}] ${e.name}, ${e.label} SAST (in ${e.hoursAway}h)`).join("\n")
      : `No major scheduled US releases or FOMC events in the next ${WINDOW_AFTER_H} hours.`;
    const calNote = cal.error ? `\nNOTE: calendar may be incomplete (${cal.error}). Say so in the summary.` : "";
    const nextHigh = cal.events
      .filter(e => e.impact === "high" && e.hoursAway >= -1)
      .sort((a, b) => a.hoursAway - b.hoursAway)[0];
    const highH = nextHigh ? nextHigh.hoursAway : null;

    // Data checks against official data
    const checks = await crossCheck(charts);
    const checkText = checks.length
      ? checks.map(c => `- [${c.status.toUpperCase()}] ${c.instrument}: ${c.message}`).join("\n")
      : "No independent data checks were possible.";

    // Structure, computed by code
    const has = (i: string) => Object.keys(charts).some(k => k.startsWith(`${i}_`));
    const tradable = ["XAUUSD", "US30", "BRENT"].filter(has);
    const books = tradable.map(i => playbook(i, charts, mode, { highImpactSoonH: highH }));
    const ctx = ["DXY", "US10Y"].filter(has).map(i => {
      const td = topDownFor(i, charts, mode);
      return td.bias ? `${i}: ${td.bias} (${td.confidence} confidence, led by ${td.primary})` : `${i}: no clear structure`;
    }).join("\n") || "No DXY or US10Y charts were read.";

    const bookJson = JSON.stringify(books.map(b => ({
      instrument: b.instrument, bias: b.bias, confidence: b.confidence,
      phase: b.phase, phaseText: b.phaseText,
      zone: b.zone ? { tf: b.zone.tf, kind: b.zone.kind, low: b.zone.low, high: b.zone.high } : null,
      candidates: b.candidates.map(c => ({
        id: c.id, kind: c.kind, direction: c.direction, confidence: c.confidence,
        entry: c.entry, stop: c.stop, targets: c.targets, rr: c.rr, trigger: c.trigger,
      })),
      watch: b.watch,
    })), null, 1);

    const system = `You are a senior macro and technical analyst. Market structure has ALREADY been analysed by code (the PLAYBOOK).
You never create, change or invent a price level. Return ONLY JSON:
{bias:{overall,summary,perInstrument},newsDrivers:[],verdicts:[{id,verdict,reason}],noTradeReason}
Intermarket rules:\n${rules.intermarket.join("\n")}
The trader's method:
- Trade with the higher-timeframe structure (1D/4H). Lower highs and lower lows are bearish. Higher highs and higher lows are bullish.
- After a new low (or high) is made, a pullback to an FVG or OB is due. Trend trades wait for the zone, then look for the trend to continue on the 30M/15M.
- Counter-trend trades are rare. They only appear in the PLAYBOOK when code found them valid with at least medium confidence.
Your job:
1. bias.overall is the macro mood from CONTEXT, headlines and calendar: "risk-on" | "risk-off" | "mixed". perInstrument values: "bullish" | "bearish" | "neutral" for each tradable instrument, matching the PLAYBOOK bias unless the summary explains why not.
2. summary: 3 to 4 sentences. Say each instrument's phase in plain words, then how DXY, US10Y, the news and the calendar fit.
3. verdicts: exactly one per candidate id, "take" or "skip", with a short reason. Skip only when macro, news, data checks or the calendar clearly argue against it. Mixed macro alone is a reason to mention, not to skip.
4. If there are no candidates, verdicts is [] and noTradeReason says what the trader must wait for, using the PLAYBOOK phaseText and watch notes.
5. If any DATA CHECK is BAD, do not take any trade and name the chart to re-check in noTradeReason.
6. Use ONLY the UPCOMING EVENTS list for scheduled releases. Never invent dates. If two headlines conflict, trust the newer one.
7. Never use null. Use "" or [] when empty.
8. If a DATA CHECK is WARN, do not repeat any claim it contradicts. State the conflict in the summary.`;

    const raw = await callJSON(system, [{
      text: `Time (SAST): ${nowSAST().toISO()}
UPCOMING EVENTS (SAST):\n${calText}${calNote}

DATA CHECKS:\n${checkText}

CONTEXT (DXY and US10Y structure):\n${ctx}

PLAYBOOK (computed by code):\n${bookJson}

HEADLINES:\n${headlines}`,
    }]);

    const brief = BriefV2.parse(raw);
    const charted = new Set(Object.keys(charts).map((k: string) => k.split("_")[0]));
    brief.bias.perInstrument = Object.fromEntries(
      Object.entries(brief.bias.perInstrument).filter(([k]) => charted.has(k))
    );

    // Combine code candidates with the AI's verdicts
    const vmap = new Map(brief.verdicts.map(v => [v.id, v]));
    const all = books.flatMap(b => b.candidates);
    const taken = all.filter(c => vmap.get(c.id)?.verdict !== "skip");
    const skipped = all
      .filter(c => vmap.get(c.id)?.verdict === "skip")
      .map(c => ({ id: c.id, instrument: c.instrument, direction: c.direction, reason: vmap.get(c.id)?.reason ?? "" }));

    const soon = cal.events.filter(e => e.impact === "high" && e.hoursAway >= -1 && e.hoursAway <= 24);
    const sized = taken.map(c => {
      const warnings: string[] = [];
      for (const e of soon)
        warnings.push(`High-impact event: ${e.name} at ${e.label} SAST (in ${e.hoursAway}h). Spreads and price can jump.`);
      for (const k of checks.filter(k => k.status === "bad" || k.status === "warn"))
        warnings.push(`Data check (${k.instrument}): ${k.message}`);
      if (c.kind === "counter-trend")
        warnings.push("Counter-trend trade: take profit at the zone and do not hold through it.");
      return {
        instrument: c.instrument, direction: c.direction, kind: c.kind, confidence: c.confidence,
        zone: { low: c.zone.low, high: c.zone.high }, trigger: c.trigger,
        entry: c.entry, stop: c.stop, targets: c.targets,
        rationale: [vmap.get(c.id)?.reason, ...c.reasons].filter(Boolean).join(" "),
        last: c.entry, distancePct: 0, warnings,
        risk: sizeTrade({
          instrument: c.instrument as "US30" | "XAUUSD" | "BRENT",
          direction: c.direction, entry: c.entry, stop: c.stop, targets: c.targets,
          lots: account.lots, balance: account.balance, usdZar: account.usdZar,
        }),
      };
    });

    if (!sized.length) {
      brief.noTradeReason =
        brief.noTradeReason ||
        (books.length
          ? books.map(b => `${b.instrument}: ${b.phaseText} ${b.watch.join(" ")}`).join(" ")
          : "No XAUUSD, US30 or BRENT charts were read.");
    } else {
      brief.noTradeReason = undefined;
    }

    const playbooks = books.map(b => ({
      instrument: b.instrument, bias: b.bias, confidence: b.confidence,
      phase: b.phase, phaseText: b.phaseText, watch: b.watch,
    }));

    const entry = { createdAt: new Date(), mode, charts, brief, sized, skipped, playbooks, calendar: cal.events, outcome: null };
    const { insertedId } = await db.collection("journal").insertOne(entry);
    return NextResponse.json({
      id: insertedId, brief, sized, skipped, playbooks,
      calendar: { ...cal, windowHours: WINDOW_AFTER_H },
      disclaimer: "Not financial advice.",
    });
  } catch (e: any) {
    console.error(e);
    return NextResponse.json(
      { error: e?.issues ? "AI returned an unexpected format: " + JSON.stringify(e.issues[0]) : String(e) },
      { status: 500 }
    );
  }
}