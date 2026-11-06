import { NextRequest, NextResponse } from "next/server";
import { MongoClient } from "mongodb";
import rules from "@/lib/rules.json";
import { callJSON } from "@/lib/llm";
import { Brief } from "@/lib/schemas";
import { sizeTrade } from "@/lib/risk";
import { nowSAST } from "@/lib/tz";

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
    const headlines = news.map(n => `- [${n.tags.join(",")}] ${n.title} (${n.source})`).join("\n");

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
- The entry must sit inside the zone, and the trigger must refer to a level that appears in the supports or resistances of CONFIRMED CHARTS.`;

    const raw = await callJSON(system, [{
      text: `Time (SAST): ${nowSAST().toISO()}\nCONFIRMED CHARTS:\n${JSON.stringify(charts)}\n\nHEADLINES:\n${headlines}`,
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

      return {
        ...s,
        last,
        distancePct,
        warnings,
        risk: sizeTrade({ ...s, lots: account.lots, balance: account.balance, usdZar: account.usdZar }),
      };
    });

    const entry = { createdAt: new Date(), charts, brief, sized, outcome: null };
    const { insertedId } = await db.collection("journal").insertOne(entry);
    return NextResponse.json({ id: insertedId, brief, sized, disclaimer: "Not financial advice." });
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