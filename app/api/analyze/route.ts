import { NextRequest, NextResponse } from "next/server";
import { MongoClient } from "mongodb";
import rules from "@/lib/rules.json";
import { callJSON } from "@/lib/llm";
import { Brief } from "@/lib/schemas";
import { sizeTrade } from "@/lib/risk";
import { nowSAST } from "@/lib/tz";
import { getCalendar, WINDOW_AFTER_H } from "@/lib/calendar";
import { crossCheck } from "@/lib/crosscheck";

const client = new MongoClient(process.env.MONGODB_URI!);
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const { charts, account } = await req.json(); // charts = CONFIRMED levels
    await client.connect();
    const db = client.db("chartbrief");
    const news = await db
      .collection("news")
      .find({ published: { $gte: new Date(Date.now() - 36 * 3600 * 1000) } })
      .sort({ score: -1 })
      .limit(15)
      .toArray();
    const headlines = news
      .map(n => {
        const ageH = Math.round((Date.now() - new Date(n.published).getTime()) / 36e5);
        return `- [${n.tags.join(",")}] ${n.title} (${n.source}, ${ageH}h ago)`;
      })
      .join("\n");
    const cal = await getCalendar();
    const calText = cal.events.length
      ? cal.events.map(e => `- [${e.impact.toUpperCase()}] ${e.name}, ${e.label} SAST (in ${e.hoursAway}h)`).join("\n")
      : `No major scheduled US releases or FOMC events in the next ${WINDOW_AFTER_H} hours.`;
    const calNote = cal.error ? `\nNOTE: calendar may be incomplete (${cal.error}). Say so in the summary.` : "";
    const checks = await crossCheck(charts);
    const checkText = checks.length
      ? checks.map(c => `- [${c.status.toUpperCase()}] ${c.instrument}: ${c.message}`).join("\n")
      : "No independent data checks were possible.";

    const system = `You are a macro/technical analyst. Return ONLY JSON matching this shape:
{bias:{overall,summary,perInstrument},newsDrivers:[],setups:[{instrument,direction,zone:{low,high},trigger,entry,stop,targets:[],rationale}],noTradeReason?}
Intermarket rules:\n${rules.intermarket.join("\n")}\nMethod:\n${rules.method.join("\n")}
Use only the headlines and levels given. Do not do position-size maths.
Allowed values (use EXACTLY these words):
- bias.overall: "risk-on" | "risk-off" | "mixed"
- perInstrument values: "bullish" | "bearish" | "neutral"
- setups[].direction: "long" | "short"
- setups[].instrument: "US30" | "XAUUSD" | "BRENT"
- Entry must be within 1% of the current price, or the trigger must say it is a pending limit order.
- Use ONE level for the zone, not a range across two levels. Keep the stop just beyond the zone.
- If fewer than 3 instruments have charts, say the macro view is based on limited data.
- If there is no good trade, return "setups": [] and fill "noTradeReason".
- Never use null. Use an empty string "" or an empty array [] when there is nothing to say.
- Only propose setups for instruments that have their own charts in CONFIRMED CHARTS (XAUUSD, US30 or BRENT). DXY and US10Y are context only, never trade setups.
- All prices (zone, entry, stop, targets) must be plain JSON numbers with a dot for decimals, no commas or quotes: 4072.5, not "4,072.5".
- If bias.overall is "mixed", or the instrument's own bias is "neutral", return "setups": [] and explain in noTradeReason. Only propose a setup when the higher-timeframe trend, the DXY and US10Y charts and the news all point the same way.
- The entry must sit inside the zone, and the trigger must refer to a level that appears in the supports or resistances of CONFIRMED CHARTS.
- Use ONLY the UPCOMING EVENTS list for scheduled releases. Never invent event dates or times.
- If a HIGH impact event is less than 4 hours away, return "setups": [] and name the event in noTradeReason.
- If a HIGH impact event is within 24 hours, mention it in newsDrivers and keep stops wider than the usual news spike.
- Headlines include their age. If two headlines conflict, trust the newer one and say that the older one may be outdated.
- DATA CHECKS compare chart readings with official data. If any check is BAD, treat that chart reading as unreliable, return "setups": [], and say which chart must be re-checked in noTradeReason.
- If a check is WARN, mention it in newsDrivers.`;

    const raw = await callJSON(system, [{
      text: `Time (SAST): ${nowSAST().toISO()}\nUPCOMING EVENTS (SAST):\n${calText}${calNote}\n\nDATA CHECKS:\n${checkText}\n\nCONFIRMED CHARTS:\n${JSON.stringify(charts)}\n\nHEADLINES:\n${headlines}`,
    }]);
    const brief = Brief.parse(raw);
    // Only show a bias for instruments you actually uploaded charts for
    const charted = new Set(Object.keys(charts).map((k: string) => k.split("_")[0]));
    brief.bias.perInstrument = Object.fromEntries(
      Object.entries(brief.bias.perInstrument).filter(([k]) => charted.has(k))
    );

    const sized = brief.setups.map(s => {
      // 1. Declare everything first
      const warnings: string[] = [];
      const last: number | undefined =
        charts[`${s.instrument}_4H`]?.lastPrice ??
        charts[`${s.instrument}_1H`]?.lastPrice ??
        charts[`${s.instrument}_1D`]?.lastPrice;

      // 2. Entry distance from current price
      const distancePct = last ? Math.round((Math.abs(s.entry - last) / last) * 10000) / 100 : null;
      if (distancePct !== null && distancePct > 1)
        warnings.push(`Entry is ${distancePct}% away from the current price (${last}). This is a pending order and may never trigger.`);

      // 3. Entry must sit inside the zone
      const lo = Math.min(s.zone.low, s.zone.high);
      const hi = Math.max(s.zone.low, s.zone.high);
      const tol = (last ?? s.entry) * 0.0005;
      if (s.entry < lo - tol || s.entry > hi + tol)
        warnings.push(`Entry ${s.entry} is outside the zone ${lo}–${hi}. The entry and the trigger do not match.`);

      // 4. Setup must agree with the brief's own bias
      const ib = (brief.bias.perInstrument as Record<string, string>)?.[s.instrument];
      if (ib === "neutral" || (ib === "bullish" && s.direction === "short") || (ib === "bearish" && s.direction === "long"))
        warnings.push(`This is a ${s.direction} setup, but the brief's own bias for ${s.instrument} is ${ib}.`);

      if (brief.bias.overall === "mixed")
        warnings.push("Macro is mixed. Your rules say stand aside when signals conflict.");

      const soon = cal.events.filter(e => e.impact === "high" && e.hoursAway >= -1 && e.hoursAway <= 24);
      for (const e of soon)
        warnings.push(`High-impact event: ${e.name} at ${e.label} SAST (in ${e.hoursAway}h). Spreads and price can jump.`);

      for (const c of checks.filter(c => c.status === "bad" || c.status === "warn"))
        warnings.push(`Data check (${c.instrument}): ${c.message}`);

      return {
        ...s,
        last,
        distancePct,
        warnings,
        risk: sizeTrade({ ...s, lots: account.lots, balance: account.balance, usdZar: account.usdZar }),
      };
    });

    const entry = { createdAt: new Date(), charts, brief, sized, calendar: cal.events, outcome: null };
    const { insertedId } = await db.collection("journal").insertOne(entry);
    return NextResponse.json({ id: insertedId, brief, sized, calendar: { ...cal, windowHours: WINDOW_AFTER_H }, disclaimer: "Not financial advice." });
  } catch (e: any) {
    console.error(e);
    return NextResponse.json(
      {
        error: e?.issues
          ? "AI returned an unexpected format: " + JSON.stringify(e.issues[0])
          : String(e),
      },
      { status: 500 }
    );
  }
}