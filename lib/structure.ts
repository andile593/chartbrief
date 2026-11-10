export type Swing = { type: "H" | "L"; price: number };
export type Label = "HH" | "LH" | "EQH" | "HL" | "LL" | "EQL" | "H" | "L";
export type Labeled = Swing & { label: Label };
export type BreakMode = "close" | "wick";
export type TF = "1D" | "4H" | "1H";
export const TF_ORDER: TF[] = ["1D", "4H", "1H"];

export type StructEvent = {
  type: "BOS" | "CHoCH";
  direction: "bullish" | "bearish";
  level: number;
  live: boolean;       // price is beyond the level right now
  confirmed: boolean;  // counts as a break under the chosen rule
  note: string;
};
export type StructOpts = { mode?: BreakMode; closedBeyond?: boolean };
export type Structure = {
  trend: "up" | "down" | "unclear";
  labeled: Labeled[];
  lastHigh?: Labeled;
  lastLow?: Labeled;
  events: StructEvent[];
  invalidation?: number;
  continuation?: number;
};

const EQ = 0.0005;
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * EQ;
const r2 = (n: number) => Math.round(n * 100) / 100;

// ---------- 1. label the swings and find breaks ----------
export function analyseStructure(
  swings: Swing[],
  lastPrice: number | null,
  opts: StructOpts = {}
): Structure {
  const mode = opts.mode ?? "close";
  const labeled: Labeled[] = [];
  const past: StructEvent[] = [];
  let prevH: number | undefined;
  let prevL: number | undefined;
  let state: Structure["trend"] = "unclear";

  for (const s of swings) {
    let label: Label;
    if (s.type === "H") {
      label = prevH === undefined ? "H" : near(s.price, prevH) ? "EQH" : s.price > prevH ? "HH" : "LH";
      if (label === "HH") {
        if (state !== "unclear") {
          const type = state === "up" ? "BOS" : "CHoCH";
          past.push({ type, direction: "bullish", level: prevH as number, live: false, confirmed: true,
            note: `${type} bullish: high ${s.price} broke above ${prevH}` });
        }
        state = "up";
      }
      prevH = s.price;
    } else {
      label = prevL === undefined ? "L" : near(s.price, prevL) ? "EQL" : s.price < prevL ? "LL" : "HL";
      if (label === "LL") {
        if (state !== "unclear") {
          const type = state === "down" ? "BOS" : "CHoCH";
          past.push({ type, direction: "bearish", level: prevL as number, live: false, confirmed: true,
            note: `${type} bearish: low ${s.price} broke below ${prevL}` });
        }
        state = "down";
      }
      prevL = s.price;
    }
    labeled.push({ ...s, label });
  }

  const lastHigh = [...labeled].reverse().find(l => l.type === "H");
  const lastLow = [...labeled].reverse().find(l => l.type === "L");

  const confirmed = mode === "wick" ? true : !!opts.closedBeyond;
  const liveNote = (type: string, level: number, price: number) =>
    confirmed
      ? `${type} CONFIRMED: price ${price} is beyond ${level}${mode === "close" ? " and you marked a candle close beyond it" : " (a wick counts)"}`
      : `Price ${price} is beyond ${level}, but no candle close is confirmed. If the candle closes back inside, this is a liquidity sweep, not a ${type}`;

  const live: StructEvent[] = [];
  if (lastPrice != null && state !== "unclear") {
    if (state === "down") {
      if (lastHigh && lastPrice > lastHigh.price)
        live.push({ type: "CHoCH", direction: "bullish", level: lastHigh.price, live: true, confirmed,
          note: liveNote("bullish CHoCH", lastHigh.price, lastPrice) });
      if (lastLow && lastPrice < lastLow.price)
        live.push({ type: "BOS", direction: "bearish", level: lastLow.price, live: true, confirmed,
          note: liveNote("bearish BOS", lastLow.price, lastPrice) });
    } else {
      if (lastLow && lastPrice < lastLow.price)
        live.push({ type: "CHoCH", direction: "bearish", level: lastLow.price, live: true, confirmed,
          note: liveNote("bearish CHoCH", lastLow.price, lastPrice) });
      if (lastHigh && lastPrice > lastHigh.price)
        live.push({ type: "BOS", direction: "bullish", level: lastHigh.price, live: true, confirmed,
          note: liveNote("bullish BOS", lastHigh.price, lastPrice) });
    }
  }
  const events = [...live, ...past.reverse().slice(0, 3)];
  const invalidation = state === "down" ? lastHigh?.price : state === "up" ? lastLow?.price : undefined;
  const continuation = state === "down" ? lastLow?.price : state === "up" ? lastHigh?.price : undefined;

  return { trend: state, labeled, lastHigh, lastLow, events, invalidation, continuation };
}

// ---------- 2. text <-> data, for the confirm screen ----------
export const swingsToText = (s: Swing[]) => s.map(x => `${x.type}${x.price}`).join(" ");

export function parseSwings(t: string): Swing[] {
  return [...t.matchAll(/([HL])\s*([0-9]+(?:\.[0-9]+)?)/gi)].map(m => ({
    type: m[1].toUpperCase() as "H" | "L",
    price: parseFloat(m[2]),
  }));
}

// ---------- 3. the view: what to look for right now ----------
export const LEVEL = {
  atPct: 0.15,    // within 0.15% of the first level = at the level
  nearPct: 0.6,   // within 0.6% = close
  mergePct: 0.1,  // levels within 0.1% of each other are one level
  show: 3,        // levels shown per side
};

export type Level = { price: number; tfs: TF[] };
export type TfRead = { tf: TF; trend: Structure["trend"]; lastHigh?: number; lastLow?: number };
export type View = {
  instrument: string;
  bias: "bullish" | "bearish" | null;
  confidence: "high" | "medium" | "low" | null;
  primary: TF | null;
  price: number | null;
  action: "buy" | "sell" | "wait";
  headline: string;
  status: "at_level" | "near" | "far" | "none" | "broken" | "unclear";
  statusText: string;
  from: Level[];       // where to look to sell (marked highs above price) or buy (marked lows below price)
  targets: Level[];    // the marked levels on the other side
  invalidation: number | null;
  invalidationText: string;
  tfs: TfRead[];
  notes: string[];
  cautions: string[];
  macro: "supports" | "mixed" | "against" | "unknown";
  line: string;
};

function mergeLevels(list: { price: number; tf: TF }[], price: number): Level[] {
  const sorted = [...list].sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price));
  const out: Level[] = [];
  for (const x of sorted) {
    const hit = out.find(l => Math.abs(l.price - x.price) <= (x.price * LEVEL.mergePct) / 100);
    if (hit) { if (!hit.tfs.includes(x.tf)) hit.tfs.push(x.tf); }
    else out.push({ price: x.price, tfs: [x.tf] });
  }
  out.forEach(l => l.tfs.sort((a, b) => TF_ORDER.indexOf(a) - TF_ORDER.indexOf(b)));
  return out;
}

const trendWord = (t: string) => (t === "up" ? "bullish" : t === "down" ? "bearish" : "unclear");

export function viewFor(inst: string, charts: Record<string, any>, mode: BreakMode = "close"): View {
  const structs: Partial<Record<TF, Structure>> = {};
  let price: number | null = null;

  for (const tf of TF_ORDER) {
    const c = charts[`${inst}_${tf}`];
    if (!c || c.error || c.loading) continue;
    const p = typeof c.lastPrice === "number" && Number.isFinite(c.lastPrice) ? c.lastPrice : null;
    if (p !== null) price = p; // the lowest timeframe is read last, so the freshest price wins
    structs[tf] = analyseStructure(c.swings ?? [], p, { mode, closedBeyond: !!c.confirmedBreak });
  }

  const tfs: TfRead[] = TF_ORDER.filter(tf => structs[tf]).map(tf => ({
    tf, trend: structs[tf]!.trend, lastHigh: structs[tf]!.lastHigh?.price, lastLow: structs[tf]!.lastLow?.price,
  }));

  const v: View = {
    instrument: inst, bias: null, confidence: null, primary: null, price, action: "wait", headline: "Wait",
    status: "unclear", statusText: "", from: [], targets: [], invalidation: null, invalidationText: "",
    tfs, notes: [], cautions: [], macro: "unknown", line: "",
  };

  const clear = tfs.filter(t => t.trend !== "unclear");
  if (!clear.length) {
    v.statusText = tfs.length
      ? "None of the charts read has enough swings to show a trend. Check the swings on each card."
      : "No 1D, 4H or 1H chart has been read for this instrument.";
    v.line = v.statusText;
    return v;
  }
  if (price === null) {
    v.statusText = "No last price was read. Type the current price on a chart card.";
    v.line = v.statusText;
    return v;
  }

  const px: number = price;
  const primary = clear[0].tf;
  const biasTrend = clear[0].trend as "up" | "down";
  const up = biasTrend === "up";
  const agreeN = clear.filter(t => t.trend === biasTrend).length;
  v.price = r2(px);
  v.primary = primary;
  v.bias = up ? "bullish" : "bearish";
  v.confidence = clear.length >= 3 && agreeN === 3 ? "high" : clear.length >= 2 && agreeN >= 2 ? "medium" : "low";

  // every marked swing is a candidate level
  const highs: { price: number; tf: TF }[] = [];
  const lows: { price: number; tf: TF }[] = [];
  for (const tf of TF_ORDER) {
    for (const l of structs[tf]?.labeled ?? []) {
      if (l.type === "H") highs.push({ price: l.price, tf });
      else lows.push({ price: l.price, tf });
    }
  }
  const above = mergeLevels(highs.filter(h => h.price > px), px);
  const below = mergeLevels(lows.filter(l => l.price < px), px);

  // 1. Has the bias been broken? Only timeframes that agree with the bias can break it.
  const aligned = (["4H", "1D"] as TF[]).filter(tf => structs[tf] && structs[tf]!.trend === biasTrend);
  for (const tf of aligned) {
    const ev = structs[tf]!.events.find(e => e.live && e.confirmed && e.direction !== v.bias);
    if (!ev) continue;
    const newBull = ev.direction === "bullish";
    const side: "buy" | "sell" = newBull ? "buy" : "sell";
    v.bias = newBull ? "bullish" : "bearish";
    v.confidence = "low";
    v.action = side;
    v.headline = `Bias broken: look for ${side.toUpperCase()}S`;
    v.status = "broken";
    v.from = [{ price: ev.level, tfs: [tf] }, ...(newBull ? below : above)].slice(0, LEVEL.show);
    v.targets = (newBull ? above : below).slice(0, LEVEL.show);
    v.invalidation = ev.level;
    v.invalidationText = `The new direction is unproven. It fails if price closes back ${newBull ? "below" : "above"} ${r2(ev.level)}.`;
    v.statusText = `${tf}: ${ev.note}. The ${up ? "bullish" : "bearish"} bias is broken, so the direction has changed to ${newBull ? "bullish" : "bearish"}. Look for ${side}s on a pullback toward ${r2(ev.level)} (the level that was broken) or the next marked ${newBull ? "low" : "high"}.`;
    v.notes.push(`Keep expectations small until the new direction prints ${newBull ? "a higher high and a higher low" : "a lower low and a lower high"}.`);
    v.line = verdictLine(v);
    return v;
  }

  // 2. Bias intact: look for the trade with the trend
  const side: "buy" | "sell" = up ? "buy" : "sell";
  v.action = side;
  v.headline = `Look for ${side.toUpperCase()}S`;
  v.from = (up ? below : above).slice(0, LEVEL.show);
  v.targets = (up ? above : below).slice(0, LEVEL.show);

  const first = v.from[0];
  if (!first) {
    v.status = "none";
    v.statusText = `The ${v.bias} bias says look for ${side}s, but there is no marked ${up ? "low below" : "high above"} price to ${side} from. Mark the key ${up ? "lows" : "highs"} on your chart.`;
  } else {
    const gap = Math.abs(first.price - px);
    const pct = (gap / px) * 100;
    const where = `${first.price} (${first.tfs.join("/")})`;
    const rel = `Price ${r2(px)} is ${r2(gap)} points (${r2(pct)}%) ${up ? "above" : "below"} the first ${side} level ${where}.`;
    if (pct <= LEVEL.atPct) {
      v.status = "at_level";
      v.statusText = `Price ${r2(px)} is at the first ${side} level ${where}. This is the area to look for ${side}s now.`;
    } else if (pct <= LEVEL.nearPct) {
      v.status = "near";
      v.statusText = `${rel} Close: watch for the ${side}.`;
    } else {
      v.status = "far";
      v.statusText = `${rel} Wait for price to ${up ? "pull back down" : "rally"} toward it before looking for ${side}s.`;
    }
  }

  // where the bias breaks
  const s4 = structs["4H"];
  const useFourH = !!s4 && s4.trend === biasTrend;
  const invSt = useFourH ? s4! : structs[primary]!;
  const invTf: TF = useFourH ? "4H" : primary;
  if (invSt.invalidation !== undefined) {
    v.invalidation = invSt.invalidation;
    v.invalidationText = `The ${v.bias} bias breaks if ${mode === "close" ? "a candle CLOSES" : "price trades"} ${up ? "below" : "above"} ${r2(invSt.invalidation)} (the last ${invTf} ${up ? "higher low" : "lower high"}).`;
  }

  // notes
  const s1 = structs["1H"];
  if (s1 && s1.trend !== "unclear" && s1.trend !== biasTrend)
    v.notes.push(`The 1H is ${trendWord(s1.trend)}, against the ${v.bias} bias, so a pullback is underway. Look to ${side} when price reaches the levels and the 1H turns back with the trend.`);
  if (s4 && s4.trend !== "unclear" && s4.trend !== biasTrend)
    v.notes.push(`The 4H has turned ${trendWord(s4.trend)}, against the ${primary} bias. The ${primary} bias still holds until ${mode === "close" ? "a candle closes" : "price trades"} ${up ? "below" : "above"} ${invSt.invalidation !== undefined ? r2(invSt.invalidation) : "its last swing"}.`);
  for (const tf of aligned) {
    const ev = structs[tf]!.events.find(e => e.live && !e.confirmed && e.direction !== v.bias);
    if (ev) v.notes.push(`${tf}: ${ev.note}.`);
  }
  if (clear.length === 1) v.notes.push("Only one timeframe has a clear trend, so this call is weak.");
  if (v.confidence === "high") v.notes.push("The 1D, 4H and 1H all agree.");

  v.line = verdictLine(v);
  return v;
}

export function verdictLine(v: View): string {
  if (v.action === "wait") return v.statusText;
  const side = v.action === "buy" ? "BUY" : "SELL";
  const from = v.from.map(l => l.price).join(", ");
  const tgt = v.targets.map(l => l.price).join(", ");
  const head =
    v.status === "broken" ? `Bias broken: look for ${side}S around ${from}.`
    : v.status === "at_level" ? `Look for ${side}S now: price is at ${v.from[0]?.price}.`
    : v.status === "none" ? `Look for ${side}S, but no marked level is left to ${side.toLowerCase()} from.`
    : `Look for ${side}S from ${from}.`;
  const macro =
    v.macro === "supports" ? " Economic data supports it."
    : v.macro === "against" ? " Economic data leans against it."
    : v.macro === "mixed" ? " Economic data is mixed." : "";
  return `${head}${tgt ? ` Targets: ${tgt}.` : ""}${macro}`;
}

// kept so lib/drivers.ts still works: the structure of DXY, US10Y and Brent charts feeds the drivers
export function topDownFor(inst: string, charts: Record<string, any>, mode: BreakMode = "close") {
  const v = viewFor(inst, charts, mode);
  return { bias: v.bias, confidence: v.confidence, primary: v.primary, price: v.price };
}