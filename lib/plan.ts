import { analyseStructure, Swing, BreakMode } from "./structure";

export const PLAN_CFG = {
  minRR: 1.5, fallbackRR: 2, maxRR: 8,
  bufferOfLeg: 0.1, bufferMinPct: 0.03,
  maxStopPct: 2, zoneTouchPct: 0.3,
};

export type EntryTF = "1H" | "30M" | "15M";
const ENTRY_TFS: EntryTF[] = ["1H", "30M", "15M"];
const PRICE_ORDER = ["15M", "30M", "1H", "4H", "1D"];
const TARGET_TFS = ["4H", "1D"];

export type PlanLine = {
  tf: EntryTF; kind: "counter" | "trend"; direction: "buy" | "sell";
  entry: number; stop: number; target: number; targetNote: string; rr: number;
  broke: number; zone: "marked" | "unmarked" | "n/a"; wait: string;
};
export type Plan = {
  instrument: string; status: "setup" | "none";
  strength: "high" | "medium" | "low" | null;
  main?: PlanLine; others: PlanLine[]; reasons: string[]; cautions: string[];
  summary: string; macro: "supports" | "mixed" | "against" | "unknown";
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const chartOf = (charts: Record<string, any>, inst: string, tf: string) => {
  const c = charts[`${inst}_${tf}`];
  return c && !c.error && !c.loading && Array.isArray(c.swings) && c.swings.length >= 3 ? c : null;
};

export function planFor(inst: string, charts: Record<string, any>, mode: BreakMode = "close"): Plan {
  const plan: Plan = { instrument: inst, status: "none", strength: null, others: [], reasons: [], cautions: [], summary: "", macro: "unknown" };
  const none = (msg: string): Plan => { plan.summary = msg; return plan; };
  const cfg = PLAN_CFG;
  const read = (tf: string) => {
    const c = chartOf(charts, inst, tf);
    if (!c) return null;
    const p = typeof c.lastPrice === "number" && Number.isFinite(c.lastPrice) ? c.lastPrice : null;
    return { c, p, st: analyseStructure(c.swings as Swing[], p, { mode, closedBeyond: !!c.confirmedBreak }) };
  };

  // 1. bias: 1D and 4H must both be clear and agree
  const d1 = read("1D"), h4 = read("4H");
  if (!d1 || !h4) return none("Needs a 1D and a 4H chart with at least 3 marked swings each to set the bias.");
  if (d1.st.trend === "unclear" || h4.st.trend === "unclear")
    return none("The 1D or 4H structure is unclear (needs HH/HL or LH/LL). No bias, no plan.");
  if (d1.st.trend !== h4.st.trend)
    return none(`The 1D is ${d1.st.trend === "up" ? "bullish" : "bearish"} but the 4H is ${h4.st.trend === "up" ? "bullish" : "bearish"}. Your rule needs them to agree, so no plan.`);
  const bias = d1.st.trend as "up" | "down";

  let price: number | null = null;
  for (const tf of PRICE_ORDER) {
    const c = chartOf(charts, inst, tf);
    if (c && typeof c.lastPrice === "number" && Number.isFinite(c.lastPrice)) { price = c.lastPrice; break; }
  }
  if (price === null) return none("No last price was read. Type the current price on a chart card.");
  const px = price;

  // 2. each entry timeframe: a structure shift after a fresh extreme
  const lines: PlanLine[] = [];
  const skipped: string[] = [];
  const zones: { low: number; high: number }[] = chartOf(charts, inst, "4H")?.zones ?? [];
  let anyEntryChart = false;

  for (const tf of ENTRY_TFS) {
    const r = read(tf);
    if (!r) continue;
    anyEntryChart = true;
    const { st } = r;
    if (st.trend === "unclear") { skipped.push(`${tf}: structure unclear`); continue; }
    const ev = st.events.find(e =>
      e.type === "CHoCH" && (e.live ? e.confirmed : (e.direction === "bullish") === (st.trend === "up")));
    if (!ev) { skipped.push(`${tf}: no structure shift yet`); continue; }

    const buy = ev.direction === "bullish";
    const brokenType = buy ? "H" : "L";
    const legType = buy ? "L" : "H";
    let idx = -1;
    st.labeled.forEach((l, i) => { if (l.type === brokenType && l.price === ev.level) idx = i; });
    if (idx < 0) { skipped.push(`${tf}: could not locate the broken swing`); continue; }
    const after = st.labeled.slice(idx + 1).filter(l => l.type === legType).map(l => l.price);
    if (!after.length) { skipped.push(`${tf}: no ${buy ? "low" : "high"} marked after the broken ${buy ? "high" : "low"}, so no stop level`); continue; }
    const anchor = buy ? Math.min(...after) : Math.max(...after);
    const before = st.labeled.slice(0, idx).filter(l => l.type === legType).map(l => l.price);
    const prevExtreme = before.length ? before[before.length - 1] : undefined;
    if (prevExtreme !== undefined && (buy ? anchor >= prevExtreme : anchor <= prevExtreme)) {
      skipped.push(`${tf}: the shift did not follow a fresh ${buy ? "low" : "high"}`); continue;
    }

    const kind: PlanLine["kind"] = (buy && bias === "up") || (!buy && bias === "down") ? "trend" : "counter";
    let zone: PlanLine["zone"] = "n/a";
    if (kind === "trend") {
      if (!zones.length) zone = "unmarked";
      else {
        const k = cfg.zoneTouchPct / 100;
        const hit = zones.some(z => anchor >= z.low * (1 - k) && anchor <= z.high * (1 + k));
        if (!hit) { skipped.push(`${tf}: trend setup, but the leg ${buy ? "low" : "high"} ${anchor} is not at a marked 4H zone`); continue; }
        zone = "marked";
      }
    }

    const entry = ev.level;
    const leg = Math.abs(entry - anchor);
    const buffer = Math.max(leg * cfg.bufferOfLeg, px * cfg.bufferMinPct / 100);
    const stop = buy ? anchor - buffer : anchor + buffer;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) { skipped.push(`${tf}: zero risk distance`); continue; }
    if ((risk / px) * 100 > cfg.maxStopPct) { skipped.push(`${tf}: stop would be ${r2((risk / px) * 100)}% of price, check the swing prices`); continue; }
    if (buy ? px <= stop : px >= stop) { skipped.push(`${tf}: price is already through the stop`); continue; }

    const pool: number[] = [];
    for (const t of TARGET_TFS) {
      const c = chartOf(charts, inst, t);
      for (const s of (c?.swings ?? []) as Swing[])
        if (buy ? s.type === "H" && s.price >= entry + risk * cfg.minRR : s.type === "L" && s.price <= entry - risk * cfg.minRR) pool.push(s.price);
    }
    let target: number, targetNote: string;
    if (pool.length) {
      target = buy ? Math.min(...pool) : Math.max(...pool);
      targetNote = "nearest marked 4H/1D level";
      const cap = buy ? entry + risk * cfg.maxRR : entry - risk * cfg.maxRR;
      if (buy ? target > cap : target < cap) { target = cap; targetNote = `capped at ${cfg.maxRR}R`; }
    } else {
      target = buy ? entry + risk * cfg.fallbackRR : entry - risk * cfg.fallbackRR;
      targetNote = `no marked level far enough, used ${cfg.fallbackRR}R`;
    }
    if (buy ? px >= target : px <= target) { skipped.push(`${tf}: price is already past the target`); continue; }

    const atEntry = buy ? px <= entry : px >= entry;
    lines.push({
      tf, kind, direction: buy ? "buy" : "sell",
      entry: r2(entry), stop: r2(stop), target: r2(target), targetNote,
      rr: r2(Math.abs(target - entry) / risk), broke: r2(ev.level), zone,
      wait: atEntry ? "Price is at or past the entry level. The pullback has happened, so check the lower timeframe now."
        : `Wait for price to pull ${buy ? "down" : "up"} to ${r2(entry)}.`,
    });
  }

  if (!lines.length) {
    return none(anyEntryChart
      ? `No setup. ${skipped.join("; ")}.`
      : "Add a 1H, 30M or 15M chart with marked swings to look for an entry.");
  }

  const score = (d: "buy" | "sell") => {
    const l = lines.filter(x => x.direction === d);
    return l.length * 10 + (l.some(x => x.kind === "trend") ? 1 : 0);
  };
  const dir: "buy" | "sell" = score("buy") >= score("sell") ? "buy" : "sell";
  const chosen = lines.filter(l => l.direction === dir).sort((a, b) => ENTRY_TFS.indexOf(a.tf) - ENTRY_TFS.indexOf(b.tf));
  const main = chosen[0];
  plan.main = main;
  plan.others = chosen.slice(1).filter(o => Math.abs(o.entry - main.entry) > main.entry * 0.001);
  plan.status = "setup";

  const steps = ["low", "medium", "high"] as const;
  let si = Math.min(chosen.length, 3) - 1;
  if (main.zone === "unmarked") si = Math.max(0, si - 1);
  plan.strength = steps[si];

  const word = bias === "up" ? "bullish" : "bearish";
  plan.reasons.push(`1D and 4H are both ${word}.`);
  plan.reasons.push(`${chosen.map(c => c.tf).join(" and ")} broke ${r2(main.broke)} after a fresh ${dir === "buy" ? "low" : "high"}, ${main.kind === "counter" ? "against" : "back with"} the bias.`);
  if (main.kind === "trend") plan.reasons.push(main.zone === "marked" ? "The leg extreme is at a marked 4H zone." : "No 4H zone is marked, so the zone condition is unchecked.");
  if (main.zone === "unmarked") plan.cautions.push("Mark your 4H FVG/OB on the 4H chart to confirm this trend setup.");
  if (skipped.length) plan.cautions.push(`Not used: ${skipped.join("; ")}.`);
  plan.summary = `${dir.toUpperCase()} ${inst}: ${main.wait} Stop ${main.stop}, target ${main.target} (1 : ${main.rr}).`;
  return plan;
}