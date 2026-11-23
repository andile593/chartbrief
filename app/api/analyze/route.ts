import { NextRequest, NextResponse } from "next/server";
import { MongoClient } from "mongodb";
import rules from "@/lib/rules.json";
import { callJSON } from "@/lib/llm";
import { BriefV3 } from "@/lib/schemas";
import { nowSAST } from "@/lib/tz";
import { getCalendar, WINDOW_AFTER_H } from "@/lib/calendar";
import { crossCheck } from "@/lib/crosscheck";
import { viewFor, verdictLine, BreakMode } from "@/lib/structure";
import { getDrivers } from "@/lib/drivers";
import { planFor } from "@/lib/plan";

const client = new MongoClient(process.env.MONGODB_URI!);
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const { charts, mode: rawMode } = await req.json();
    const mode: BreakMode = rawMode === "wick" ? "wick" : "close";

    await client.connect();
    const db = client.db("chartbrief");

    // headlines: context only, never the deciding input
    const news = await db.collection("news")
      .find({ published: { $gte: new Date(Date.now() - 36 * 3600 * 1000) } })
      .sort({ score: -1 }).limit(12).toArray();
    const headlines = news.map(n => {
      const ageH = Math.round((Date.now() - new Date(n.published).getTime()) / 36e5);
      return `- [${n.tags.join(",")}] ${n.title} (${n.source}, ${ageH}h ago)`;
    }).join("\n");

    const cal = await getCalendar();
    const calText = cal.events.length
      ? cal.events.map(e => `- [${e.impact.toUpperCase()}] ${e.name}, ${e.label} SAST (in ${e.hoursAway}h)`).join("\n")
      : `No major scheduled US releases or FOMC events in the next ${WINDOW_AFTER_H} hours.`;
    const calNote = cal.error ? `\nNOTE: calendar may be incomplete (${cal.error}). Say so in the summary.` : "";

    const checks = await crossCheck(charts);
    const checkText = checks.length
      ? checks.map(c => `- [${c.status.toUpperCase()}] ${c.instrument}: ${c.message}`).join("\n")
      : "No independent data checks were possible.";

    const drivers = await getDrivers(charts, mode, cal.events);
    const has = (i: string) => Object.keys(charts).some(k => k.startsWith(`${i}_`));
    drivers.tilt = Object.fromEntries(Object.entries(drivers.tilt).filter(([k]) => has(k)));
    const driverText = drivers.rows.length
      ? drivers.rows.map(r => `- ${r.name}: ${r.text} -> ${r.dir}`).join("\n") +
      "\nLEAN TODAY:\n" + Object.entries(drivers.tilt).map(([k, t]) => `- ${k}: ${t.text}`).join("\n")
      : "No driver data available.";
    const releaseText = drivers.releases.length ? drivers.releases.map(r => `- ${r}`).join("\n") : "No release data available.";

    // the structure call, computed by code, then combined with the economic data
    const views = ["XAUUSD", "US30", "BRENT"].filter(has).map(i => {
      const v = viewFor(i, charts, mode);
      const t = drivers.tilt[i]?.label;
      v.macro = !t ? "unknown"
        : (t === "mixed" || v.action === "wait") ? "mixed"
          : (v.action === "buy") === (t === "up") ? "supports" : "against";
      for (const e of cal.events.filter(e => e.impact === "high" && e.hoursAway >= -1 && e.hoursAway <= 24))
        v.cautions.push(`${e.name} is due ${e.label} SAST (in ${e.hoursAway}h). Spreads and price can jump.${e.hoursAway < 4 ? " Stand aside until it is out." : ""}`);
      for (const k of checks.filter(k => k.status === "bad" || k.status === "warn"))
        v.cautions.push(`Data check (${k.instrument}): ${k.message}`);
      if (v.macro === "against") v.cautions.push("Today's economic drivers lean against this direction.");
      v.line = verdictLine(v);
      return v;
    });

    const plans = ["XAUUSD", "US30", "BRENT"].filter(has).map(i => {
      const p = planFor(i, charts, mode);
      if (p.main) {
        const t = drivers.tilt[i]?.label;
        p.macro = !t ? "unknown" : t === "mixed" ? "mixed"
          : (p.main.direction === "buy") === (t === "up") ? "supports" : "against";
        if (p.macro === "against") p.cautions.push("Today's economic drivers lean against this direction.");
        for (const e of cal.events.filter(e => e.impact === "high" && e.hoursAway >= -1 && e.hoursAway <= 24))
          p.cautions.push(`${e.name} is due ${e.label} SAST (in ${e.hoursAway}h). Spreads and price can jump.`);
      }
      return p;
    });

    const ctx = ["DXY", "US10Y"].filter(has).map(i => {
      const v = viewFor(i, charts, mode);
      return v.bias ? `${i}: ${v.bias} (${v.confidence} confidence, led by the ${v.primary})` : `${i}: no clear structure`;
    }).join("\n") || "No DXY or US10Y charts were read.";

    const viewJson = JSON.stringify(views.map(v => ({
      instrument: v.instrument, call: v.action, bias: v.bias, confidence: v.confidence, status: v.status,
      statusText: v.statusText, levelsToLookFrom: v.from.map(l => l.price), targets: v.targets.map(l => l.price),
      biasBreaksAt: v.invalidation, economicData: v.macro, cautions: v.cautions,
    })), null, 1);

    const system = `You are a senior macro analyst helping a trader. Code has ALREADY read the market structure and produced the VIEWS.
You never create, change or contradict a price level, a bias or a buy/sell call. Return ONLY JSON:
{overall, summary, newsDrivers:[], dayPlan:[{instrument, view}]}
Intermarket rules:\n${rules.intermarket.join("\n")}
- overall: "risk-on" | "risk-off" | "mixed", from DRIVERS and CONTEXT.
- summary: 3 to 4 sentences. For each instrument say what the structure says to look for (buy or sell), then how the economic drivers, releases and calendar fit or conflict with it.
- newsDrivers: up to 4 short bullets, the economic drivers that matter today (from DRIVERS, RELEASES and the calendar). Headlines only explain a move or flag a shock.
- dayPlan: one entry per instrument in VIEWS. Say where it is likely to go TODAY (up, down or range) from its LEAN TODAY and the context charts, whether that helps or hurts the structural call, and what would change the view. Say clearly if a release today can flip it.
Weight DRIVERS and the calendar above headlines. Rows marked STALE never count. Use ONLY the UPCOMING EVENTS list for dates. If two headlines conflict, trust the newer one. A geopolitical shock can lift gold and oil together. Never use null; use "" or [].`;

    let brief: BriefV3;
    let aiNote = "";
    try {
      const raw = await callJSON(system, [{
        text: `Time (SAST): ${nowSAST().toISO()}
UPCOMING EVENTS (SAST):\n${calText}${calNote}

DRIVERS:\n${driverText}${drivers.error ? `\n(some driver data is missing: ${drivers.error})` : ""}

LATEST RELEASES (actual vs previous, no consensus available):\n${releaseText}

DATA CHECKS:\n${checkText}

CONTEXT (DXY and US10Y structure):\n${ctx}

VIEWS (computed by code):\n${viewJson}

HEADLINES:\n${headlines}`,
      }]);
      brief = BriefV3.parse(raw);
    } catch (e) {
      aiNote = `The written summary could not be generated (${String(e).slice(0, 160)}). The structure call, drivers and calendar below are not affected.`;
      brief = { overall: "mixed", summary: views.map(v => `${v.instrument}: ${v.line}`).join(" "), newsDrivers: [], dayPlan: [] };
    }
    if (!brief.dayPlan.length)
      brief.dayPlan = views.map(v => ({
        instrument: v.instrument,
        view: `${v.statusText} ${drivers.tilt[v.instrument]?.text ?? ""}`.trim(),
      }));

    const entry = {
      createdAt: new Date(), mode, charts, views, plans, brief, drivers, calendar: cal.events, sized: [], outcome: null,
    };
    const { insertedId } = await db.collection("journal").insertOne(entry);
    return NextResponse.json({
      id: insertedId, views, plans, brief, drivers, aiNote,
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