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
import { getDrivers } from "@/lib/drivers";

const client = new MongoClient(process.env.MONGODB_URI!);
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const { charts, account, mode: rawMode } = await req.json();
    const mode: BreakMode = rawMode === "wick" ? "wick" : "close";

    await client.connect();
    const db = client.db("chartbrief");

    const news = await db.collection("news")
      .find({ published: { $gte: new Date(Date.now() - 36 * 3600 * 1000) } })
      .sort({ score: -1 }).limit(15).toArray();
    const headlines = news.map(n => {
      const ageH = Math.round((Date.now() - new Date(n.published).getTime()) / 36e5);
      return `- [${n.tags.join(",")}] ${n.title} (${n.source}, ${ageH}h ago)`;
    }).join("\n");

    const cal = await getCalendar();
    const calText = cal.events.length
      ? cal.events.map(e => `- [${e.impact.toUpperCase()}] ${e.name}, ${e.label} SAST (in ${e.hoursAway}h)`).join("\n")
      : `No major scheduled US releases or FOMC events in the next ${WINDOW_AFTER_H} hours.`;
    const calNote = cal.error ? `\nNOTE: calendar may be incomplete (${cal.error}). Say so in the summary.` : "";
    const nextHigh = cal.events.filter(e => e.impact === "high" && e.hoursAway >= -1).sort((a, b) => a.hoursAway - b.hoursAway)[0];
    const highH = nextHigh ? nextHigh.hoursAway : null;

    const checks = await crossCheck(charts);
    const checkText = checks.length
      ? checks.map(c => `- [${c.status.toUpperCase()}] ${c.instrument}: ${c.message}`).join("\n")
      : "No independent data checks were possible.";

    // Economic drivers, then structure computed by code
    const drivers = await getDrivers(charts, mode, cal.events);
    const driverText = drivers.rows.length
      ? drivers.rows.map(r => `- ${r.name}: ${r.text} -> ${r.dir}`).join("\n") +
        "\nLEAN TODAY:\n" + Object.entries(drivers.tilt).map(([k, t]) => `- ${k}: ${t.text}`).join("\n")
      : "No driver data available.";
    const releaseText = drivers.releases.length ? drivers.releases.map(r => `- ${r}`).join("\n") : "No release data available.";

    const has = (i: string) => Object.keys(charts).some(k => k.startsWith(`${i}_`));
    const tradable = ["XAUUSD", "US30", "BRENT"].filter(has);
    const books = tradable.map(i =>
      playbook(i, charts, mode, { highImpactSoonH: highH, tilt: drivers.tilt[i]?.label }));
    const ctx = ["DXY", "US10Y"].filter(has).map(i => {
      const td = topDownFor(i, charts, mode);
      return td.bias ? `${i}: ${td.bias} (${td.confidence} confidence, led by ${td.primary})` : `${i}: no clear structure`;
    }).join("\n") || "No DXY or US10Y charts were read.";

    const bookJson = JSON.stringify(books.map(b => ({
      instrument: b.instrument, bias: b.bias, confidence: b.confidence, phase: b.phase, phaseText: b.phaseText,
      zone: b.zone ? { tf: b.zone.tf, kind: b.zone.kind, low: b.zone.low, high: b.zone.high } : null,
      candidates: b.candidates.map(c => ({
        id: c.id, kind: c.kind, entryKind: c.entryKind, direction: c.direction, confidence: c.confidence, macro: c.macro,
        entry: c.entry, stop: c.stop, targets: c.targets, rr: c.rr, atNow: c.atNow, trigger: c.trigger,
      })),
      legs: b.legs, watch: b.watch,
    })), null, 1);

    const system = `You are a senior macro and technical analyst. Market structure has ALREADY been analysed by code (the PLAYBOOK).
You never create, change or invent a price level. Return ONLY JSON:
{bias:{overall,summary,perInstrument},newsDrivers:[],dayPlan:[{instrument,view}],verdicts:[{id,verdict,reason}],noTradeReason}
Intermarket rules:\n${rules.intermarket.join("\n")}
The trader's method:
- Trade with higher-timeframe structure (1D/4H). Lower highs and lows are bearish. Higher highs and lows are bullish.
- After a new low (or high) a pullback to an FVG or OB is due. On the lower timeframes a CHoCH then higher highs and higher lows (or the mirror) carry price to the zone. That pullback trade targets the zone's near edge only.
- At the zone the trend resumes. If a 4H candle closes beyond the last LH (or HL), the bias is broken and the new direction is traded.
Weight of evidence: 1) DRIVERS, RELEASES and the calendar, 2) the DXY and US10Y context, 3) headlines. Headlines only explain a move or flag a shock. They never decide a trade alone.
Your job:
1. bias.overall: "risk-on" | "risk-off" | "mixed", from DRIVERS and CONTEXT. perInstrument: "bullish" | "bearish" | "neutral" for each tradable instrument.
2. summary: 3 to 4 sentences. State each instrument's phase in plain words, then how the drivers fit.
3. dayPlan: one entry per tradable instrument. Say where it is likely to go TODAY (up, down or range) from its LEAN TODAY and the context charts, whether that helps or hurts the pullback or continuation leg in the PLAYBOOK, and what would change the view. Say clearly if a release today can flip it.
4. verdicts: exactly one per candidate id: "take" or "skip", with a short reason. Candidates with macro "against" were already downgraded by code. Skip one only if drivers, data checks or the calendar clearly argue against it.
5. If there are no candidates, verdicts is [] and noTradeReason says what the trader must wait for, using the PLAYBOOK phaseText and watch notes.
6. If any DATA CHECK is BAD, take no trade and name the chart to re-check.
7. Use ONLY the UPCOMING EVENTS list for scheduled releases. If two headlines conflict, trust the newer one. A geopolitical shock can make gold rise together with oil; say so when the headlines show one.
8. Never use null. Use "" or [] when empty.`;

    const raw = await callJSON(system, [{
      text: `Time (SAST): ${nowSAST().toISO()}
UPCOMING EVENTS (SAST):\n${calText}${calNote}

DRIVERS:\n${driverText}${drivers.error ? `\n(some driver data is missing: ${drivers.error})` : ""}

LATEST RELEASES (actual vs previous, no consensus available):\n${releaseText}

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

    const vmap = new Map(brief.verdicts.map(v => [v.id, v]));
    const all = books.flatMap(b => b.candidates);
    const taken = all.filter(c => vmap.get(c.id)?.verdict !== "skip");
    const skipped: { id: string; instrument: string; direction: string; reason: string }[] = all
      .filter(c => vmap.get(c.id)?.verdict === "skip")
      .map(c => ({ id: c.id, instrument: c.instrument, direction: c.direction, reason: vmap.get(c.id)?.reason ?? "" }));

    const cap = Number(account.maxRiskPct) > 0 ? Number(account.maxRiskPct) : 2;
    const soon = cal.events.filter(e => e.impact === "high" && e.hoursAway >= -1 && e.hoursAway <= 24);

    const built = taken.map(c => {
      const warnings: string[] = [];
      for (const e of soon)
        warnings.push(`High-impact event: ${e.name} at ${e.label} SAST (in ${e.hoursAway}h). Spreads and price can jump.`);
      for (const k of checks.filter(k => k.status === "bad" || k.status === "warn"))
        warnings.push(`Data check (${k.instrument}): ${k.message}`);
      if (c.kind === "counter-trend")
        warnings.push("Counter-trend trade: take profit at the zone's near edge and do not hold into the zone.");
      if (!c.atNow) warnings.push(`This is a pending order at ${c.entry}. Cancel it if the structure changes first.`);
      if (c.macro === "against") warnings.push("Today's economic drivers lean against this direction.");
      return {
        id: c.id, instrument: c.instrument, direction: c.direction, kind: c.kind, entryKind: c.entryKind,
        confidence: c.confidence, macro: c.macro, atNow: c.atNow,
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

    const sized = built.filter(s => !(s.risk.valid && s.risk.riskPct > cap));
    for (const s of built.filter(s => s.risk.valid && s.risk.riskPct > cap)) {
      skipped.push({
        id: s.id, instrument: s.instrument, direction: s.direction,
        reason: `Too large for your account: if the stop hits you lose R${(s.risk as any).riskAmount} (${(s.risk as any).riskPct}% of R${account.balance}) at ${account.lots} lots. Your cap is ${cap}%.`,
      });
    }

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
      phase: b.phase, phaseText: b.phaseText, watch: b.watch, legs: b.legs,
    }));

    const entry = { createdAt: new Date(), mode, charts, brief, sized, skipped, playbooks, drivers, calendar: cal.events, outcome: null };
    const { insertedId } = await db.collection("journal").insertOne(entry);
    return NextResponse.json({
      id: insertedId, brief, sized, skipped, playbooks, drivers,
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