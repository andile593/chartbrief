export type Swing = { type: "H" | "L"; price: number };
export type Zone = { kind: "FVG" | "OB"; low: number; high: number };
export type Label = "HH" | "LH" | "EQH" | "HL" | "LL" | "EQL" | "H" | "L";
export type Labeled = Swing & { label: Label };
export type BreakMode = "close" | "wick";

export type StructEvent = {
  type: "BOS" | "CHoCH";
  direction: "bullish" | "bearish";
  level: number;
  live: boolean;       // price is beyond the level right now
  confirmed: boolean;  // counts as a break under the chosen rule
  note: string;
};


export type StructOpts = { mode?: BreakMode; closedBeyond?: boolean };

const EQ = 0.0005;
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * EQ;

export type Choch = {
  direction: "bullish" | "bearish";
  level: number;        // the swing that was broken (your "x" level)
  extreme: number;      // the low (or high) that started the flip
  base: number;         // the swing just before the breaking swing
  idx: number;          // position of the breaking swing in the list
  hasPullback: boolean; // a higher low (or lower high) printed after the break
};

export type Structure = {
  trend: "up" | "down" | "unclear";
  labeled: Labeled[];
  lastHigh?: Labeled;
  lastLow?: Labeled;
  events: StructEvent[];
  chochs: Choch[];
  invalidation?: number;
  continuation?: number;
  nearSwing?: Labeled;
};

export function analyseStructure(
  swings: Swing[],
  lastPrice: number | null,
  opts: StructOpts = {}
): Structure {
  const mode = opts.mode ?? "close";
  const labeled: Labeled[] = [];
  const past: StructEvent[] = [];
  const chochs: Choch[] = [];
  let prevH: number | undefined;
  let prevL: number | undefined;
  let state: Structure["trend"] = "unclear";

  // the swing that started the old leg: the last one labelled LL/HH, else the lowest/highest
  const pick = (list: Labeled[], want: "min" | "max", tag: Label) => {
    const tagged = [...list].reverse().find(l => l.label === tag);
    if (tagged) return tagged;
    return list.reduce<Labeled | undefined>(
      (a, b) => (!a || (want === "min" ? b.price < a.price : b.price > a.price) ? b : a), undefined);
  };

  for (const s of swings) {
    let label: Label;
    if (s.type === "H") {
      label = prevH === undefined ? "H" : near(s.price, prevH) ? "EQH" : s.price > prevH ? "HH" : "LH";
      if (label === "HH") {
        if (state !== "unclear") {
          const type = state === "up" ? "BOS" : "CHoCH";
          past.push({ type, direction: "bullish", level: prevH as number, live: false, confirmed: true,
            note: `${type} bullish: high ${s.price} broke above ${prevH}` });
          if (state === "down") {
            const lows = labeled.filter(l => l.type === "L");
            const ext = pick(lows, "min", "LL");
            const base = lows[lows.length - 1];
            if (ext && base)
              chochs.push({ direction: "bullish", level: prevH as number, extreme: ext.price,
                base: base.price, idx: labeled.length, hasPullback: false });
          }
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
          if (state === "up") {
            const highs = labeled.filter(l => l.type === "H");
            const ext = pick(highs, "max", "HH");
            const base = highs[highs.length - 1];
            if (ext && base)
              chochs.push({ direction: "bearish", level: prevL as number, extreme: ext.price,
                base: base.price, idx: labeled.length, hasPullback: false });
          }
        }
        state = "down";
      }
      prevL = s.price;
    }
    labeled.push({ ...s, label });
  }

  // a CHoCH only counts as a flip once a higher low (or lower high) has printed after it
  for (const c of chochs) {
    c.hasPullback = labeled.slice(c.idx + 1).some(l =>
      c.direction === "bullish" ? l.type === "L" && l.price > c.extreme : l.type === "H" && l.price < c.extreme);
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
  const nearSwing =
    lastPrice == null
      ? undefined
      : labeled
          .filter(l => Math.abs(l.price - lastPrice) <= lastPrice * 0.0015)
          .sort((a, b) => Math.abs(a.price - lastPrice) - Math.abs(b.price - lastPrice))[0];

  return { trend: state, labeled, lastHigh, lastLow, events, chochs, invalidation, continuation, nearSwing };
}

// ---------- 2. nearest zone to pull back into ----------
export type ZoneCtx = Zone & {
  position: "above" | "below" | "inside";
  distance: number;
  distancePct: number;
  rejectedFrom: boolean;
};

export function zoneContext(
  zones: Zone[], price: number | null, trend: Structure["trend"], s?: Structure
): ZoneCtx | null {
  if (price == null || trend === "unclear") return null;
  const wantSupply = trend === "down";
  const tol = price * 0.0005;
  const list = zones
    .map(z => {
      const low = Math.min(z.low, z.high), high = Math.max(z.low, z.high);
      const position: ZoneCtx["position"] = price < low ? "above" : price > high ? "below" : "inside";
      const distance = position === "above" ? low - price : position === "below" ? price - high : 0;
      const opp = wantSupply ? s?.lastHigh : s?.lastLow;
      const rejectedFrom = !!opp && opp.price >= low - tol && opp.price <= high + tol;
      return { kind: z.kind, low, high, position, distance,
        distancePct: Math.round((distance / price) * 10000) / 100, rejectedFrom };
    })
    .filter(z => (wantSupply ? z.position !== "below" : z.position !== "above"))
    .sort((a, b) => a.distance - b.distance);
  return list[0] ?? null;
}

// ---------- 3. top-down checklist ----------
export type TF = "1D" | "4H" | "1H" | "30M" | "15M";
export const TF_ORDER: TF[] = ["1D", "4H", "1H", "30M", "15M"];
export type Check = { label: string; status: "pass" | "fail" | "wait" | "missing"; text: string };

const word = (t?: string) => (t === "up" ? "bullish (HH/HL)" : t === "down" ? "bearish (LH/LL)" : "unclear");

export function topDownFor(inst: string, charts: Record<string, any>, mode: BreakMode = "close") {
  const structs: Partial<Record<TF, Structure>> = {};
  const zonesBy: Partial<Record<TF, Zone[]>> = {};
  let price: number | null = null;

  for (const tf of TF_ORDER) {
    const c = charts[`${inst}_${tf}`];
    if (!c || c.error || c.loading) continue;
    const p = typeof c.lastPrice === "number" && Number.isFinite(c.lastPrice) ? c.lastPrice : null;
    if (p !== null) price = p;
    structs[tf] = analyseStructure(c.swings ?? [], p, { mode, closedBeyond: !!c.confirmedBreak });
    zonesBy[tf] = c.zones ?? [];
  }

  const trendOf = (tf: TF) => structs[tf]?.trend;
  const clearTfs = (["1D", "4H", "1H"] as TF[]).filter(tf => trendOf(tf) && trendOf(tf) !== "unclear");
  const primary = clearTfs[0];
  const biasTrend = primary ? trendOf(primary) : undefined;
  const bias: "bullish" | "bearish" | null =
  biasTrend === "up" ? "bullish" : biasTrend === "down" ? "bearish" : null;
  const agreeN = clearTfs.filter(tf => trendOf(tf) === biasTrend).length;
  const confidence: "high" | "medium" | "low" | null = !bias
  ? null
  : clearTfs.length >= 3 && agreeN === 3 ? "high"
  : clearTfs.length >= 2 && agreeN >= 2 ? "medium"
  : "low";

  const checks: Check[] = [];

  const d1 = structs["1D"];
  checks.push(
    !d1 ? { label: "1D bias", status: "missing", text: "No 1D chart read." }
    : d1.trend === "unclear" ? { label: "1D bias", status: "fail", text: "1D structure is unclear. Check the swings." }
    : { label: "1D bias", status: "pass", text: `1D is ${word(d1.trend)}.` }
  );

  for (const tf of ["4H", "1H"] as TF[]) {
    const s = structs[tf];
    if (!s) checks.push({ label: `${tf} agrees`, status: "missing", text: `No ${tf} chart read.` });
    else if (!biasTrend) checks.push({ label: `${tf} agrees`, status: "missing", text: "No clear higher-timeframe bias yet." });
    else if (tf === primary) checks.push({ label: `${tf} agrees`, status: "pass", text: `${tf} sets the bias: ${word(s.trend)}.` });
    else if (s.trend === biasTrend) checks.push({ label: `${tf} agrees`, status: "pass", text: `${tf} is ${word(s.trend)}, same as ${primary}.` });
    else checks.push({ label: `${tf} agrees`, status: "wait", text: `${tf} is ${word(s.trend)}, against the ${primary} bias. That is a pullback or a shift, so wait.` });
  }

  // Is the bias still intact, or has price broken against it?
  const pri = primary ? structs[primary] : undefined;
  if (!pri || !bias) {
    checks.push({ label: "Bias intact", status: "missing", text: "Needs a bias first." });
  } else {
    const against = pri.events.find(e => e.live && e.direction !== bias);
    if (against && against.confirmed)
      checks.push({ label: "Bias intact", status: "fail", text: `${primary}: ${against.note}. The bias has flipped, so stand aside until structure rebuilds.` });
    else if (against)
      checks.push({ label: "Bias intact", status: "wait", text: `${primary}: ${against.note}.` });
    else
      checks.push({ label: "Bias intact", status: "pass",
        text: `No break against the ${bias} bias on ${primary}. It flips on a ${mode === "close" ? "candle close" : "break"} beyond ${pri.invalidation}.` });
  }

  let zone: (ZoneCtx & { tf: TF }) | null = null;
  if (biasTrend && price !== null) {
    for (const tf of ["4H", "1H", "1D"] as TF[]) {
      const s = structs[tf];
      if (!s) continue;
      const z = zoneContext(zonesBy[tf] ?? [], price, biasTrend, s);
      if (z && (!zone || z.distance < zone.distance)) zone = { ...z, tf };
    }
  }
  if (!biasTrend) checks.push({ label: "Zone", status: "missing", text: "Needs a bias first." });
  else if (!zone) checks.push({ label: "Zone", status: "missing", text: "No FVG or OB on the right side of price. Add zones to the 4H or 1H chart." });
  else {
    const where = zone.position === "inside"
      ? `Price is inside the ${zone.tf} ${zone.kind} ${zone.low}-${zone.high}.`
      : `Nearest ${zone.tf} ${zone.kind} ${zone.low}-${zone.high} is ${zone.distancePct}% ${zone.position} price.`;
    const tagged = zone.rejectedFrom ? " The last swing formed inside it, so the pullback already tagged this zone." : "";
    checks.push({ label: "Zone", status: zone.position === "inside" || zone.distancePct <= 0.3 ? "pass" : "wait", text: where + tagged });
  }

  const ltfTf: TF | undefined = structs["15M"] ? "15M" : structs["30M"] ? "30M" : undefined;
  const ltf = ltfTf ? structs[ltfTf] : undefined;
  if (!ltf || !ltfTf) checks.push({ label: "Entry (15M/30M)", status: "missing", text: "No 15M or 30M chart read." });
  else if (!bias) checks.push({ label: "Entry (15M/30M)", status: "missing", text: "Needs a bias first." });
  else if (ltf.trend !== biasTrend) checks.push({ label: "Entry (15M/30M)", status: "wait", text: `${ltfTf} is ${word(ltf.trend)}, not yet with the bias.` });
  else {
    const ev = ltf.events[0];
    if (ev && ev.direction === bias && ev.confirmed)
      checks.push({ label: "Entry (15M/30M)", status: "pass", text: `${ltfTf}: ${ev.note}.` });
    else if (ev && ev.direction === bias)
      checks.push({ label: "Entry (15M/30M)", status: "wait", text: `${ltfTf}: ${ev.note}.` });
    else
      checks.push({ label: "Entry (15M/30M)", status: "wait", text: `${ltfTf} is with the bias but has no fresh break yet.` });
  }

  return { bias, confidence, primary, price, structs, zonesBy, zone, checks, ready: checks.every(c => c.status === "pass") };
}

// ---------- 4. text <-> data, for the confirm screen ----------
export const swingsToText = (s: Swing[]) => s.map(x => `${x.type}${x.price}`).join(" ");
export const zonesToText = (z: Zone[]) => z.map(x => `${x.kind} ${x.low}-${x.high}`).join("; ");

export function parseSwings(t: string): Swing[] {
  return [...t.matchAll(/([HL])\s*([0-9]+(?:\.[0-9]+)?)/gi)].map(m => ({
    type: m[1].toUpperCase() as "H" | "L",
    price: parseFloat(m[2]),
  }));
}

export function parseZones(t: string): Zone[] {
  return [...t.matchAll(/(FVG|OB)\s*([0-9]+(?:\.[0-9]+)?)\s*(?:-|–|—|to)\s*([0-9]+(?:\.[0-9]+)?)/gi)].map(m => {
    const a = parseFloat(m[2]), b = parseFloat(m[3]);
    return { kind: m[1].toUpperCase() as "FVG" | "OB", low: Math.min(a, b), high: Math.max(a, b) };
  });
}

// ---------- 5. playbook ----------
export type Phase = "pullback_due" | "pullback" | "at_zone" | "resuming" | "no_setup" | "flipped" | "no_bias";

export type Candidate = {
  id: string;
  kind: "counter-trend" | "continuation" | "new-direction";
  entryKind: "CHoCH OB" | "pullback" | "break & retest";
  instrument: string;
  direction: "long" | "short";
  confidence: "high" | "medium" | "low";
  macro: "supports" | "mixed" | "against";
  zone: { kind: "FVG" | "OB"; low: number; high: number; tf: TF };
  entry: number;
  stop: number;
  targets: number[];
  rr: number;
  atNow: boolean; // entry is at the current price; otherwise a pending order
  trigger: string;
  reasons: string[];
};

export type Playbook = {
  instrument: string;
  bias: "bullish" | "bearish" | null;
  confidence: "high" | "medium" | "low" | null;
  phase: Phase;
  phaseText: string;
  zone: (ZoneCtx & { tf: TF }) | null;
  candidates: Candidate[];
  watch: string[];
  legs: string[];
  checks: Check[];
};

// Tunable rules
export const PLAY = {
  dueFraction: 0.25,   // under 25% of the way back to the zone = "pullback due"
  atZonePct: 0.15,     // within 0.15% of the zone edge counts as reached
  entryNearPct: 0.15,  // an entry level within 0.15% of price counts as "at price now"
  stopBuffer: 0.0005,  // stops sit 0.05% beyond their level
  minRR: 2,
  highRR: 3,
  eventBlockHours: 4,  // no setups this close to a high-impact release
  counterStop: "extreme" as "extreme" | "ob", // counter-trend stop: beyond the low that started the flip, or the OB edge
};

const r2 = (n: number) => Math.round(n * 100) / 100;
function lastOf<T>(a: T[]): T | undefined { return a[a.length - 1]; }

// A timeframe has "flipped" when it trends the new way, its CHoCH printed, and a higher low (lower high) held after it
function flipOf(s: Structure | undefined, brk: "bullish" | "bearish"): Choch | null {
  if (!s || s.trend !== (brk === "bullish" ? "up" : "down")) return null;
  const c = [...s.chochs].reverse().find(x => x.direction === brk);
  return c && c.hasPullback ? c : null;
}

type Ltf = { ok: boolean; entryTf?: TF; entryChoch?: Choch; flipped: TF[]; lines: string[]; notes: string[] };

// 15M (or 30M) must flip, and at least one of 30M / 1H must flip too
function ltfCheck(structs: Partial<Record<TF, Structure>>, brk: "bullish" | "bearish"): Ltf {
  const entryTf: TF | undefined = structs["15M"] ? "15M" : structs["30M"] ? "30M" : undefined;
  if (!entryTf)
    return { ok: false, flipped: [], lines: [], notes: ["Add the 15M or 30M chart, with your swing marks and OB boxes, to find the entry."] };
  const confirmers = (["30M", "1H"] as TF[]).filter(t => t !== entryTf && structs[t]);
  if (!confirmers.length)
    return { ok: false, entryTf, flipped: [], lines: [], notes: ["Add the 30M or 1H chart so a second timeframe can confirm the flip."] };

  const what = brk === "bullish" ? "a bullish CHoCH then a higher low" : "a bearish CHoCH then a lower high";
  const lines: string[] = [], notes: string[] = [], flipped: TF[] = [];
  let entryChoch: Choch | undefined;
  for (const tf of [entryTf, ...confirmers]) {
    const c = flipOf(structs[tf], brk);
    if (c) {
      flipped.push(tf);
      if (tf === entryTf) entryChoch = c;
      lines.push(`${tf}: flipped (CHoCH through ${c.level}, then the pullback held).`);
    } else {
      lines.push(`${tf}: not flipped yet.`);
      notes.push(`${tf} has not printed ${what}. If it is only a straight impulse, leave it.`);
    }
  }
  const ok = !!entryChoch && flipped.length >= 2;
  return { ok, entryTf, entryChoch, flipped, lines, notes: ok ? [] : notes };
}

type Plan = { kind: Candidate["entryKind"]; entry: number; stop: number; atNow: boolean };

// Entry order: 1) the CHoCH OB  2) a pullback into a later OB/FVG  3) break and retest of a broken level
function planEntry(
  s: Structure, c: Choch, zones: Zone[], side: "long" | "short", price: number,
  counterStop: "extreme" | "ob"
): Plan | null {
  const up = side === "long";
  const tol = price * 0.0005;
  const near = PLAY.entryNearPct / 100;
  const beyond = (p: number) => (up ? p * (1 - PLAY.stopBuffer) : p * (1 + PLAY.stopBuffer));

  // the flip is dead if price took out the low (high) that started it
  if (up ? price < c.extreme - tol : price > c.extreme + tol) return null;

  const after = s.labeled.slice(c.idx + 1);
  const pulls = after.filter(l => l.type === (up ? "L" : "H") && (up ? l.price > c.extreme : l.price < c.extreme));
  const lastPull = lastOf(pulls);
  const floor = lastPull ? lastPull.price : c.extreme;

  // 1. CHoCH OB: the zone nearest the swing before the break, between the extreme and the broken level
  const dist = (z: Zone) =>
    c.base >= z.low && c.base <= z.high ? 0 : Math.min(Math.abs(c.base - z.low), Math.abs(c.base - z.high));
  const rank = (z: Zone) => dist(z) + (z.kind === "OB" ? 0 : price * 0.0003);
  const ob = zones
    .filter(z =>
      (up ? z.low < c.level : z.high > c.level) &&
      (up ? z.high > c.extreme - tol : z.low < c.extreme + tol) &&
      dist(z) <= price * 0.004)
    .sort((a, b) => rank(a) - rank(b))[0];
  if (ob) {
    const inside = price >= ob.low - tol && price <= ob.high + tol;
    const closeBy = up
      ? price > ob.high + tol && price <= ob.high * (1 + near)
      : price < ob.low - tol && price >= ob.low * (1 - near);
    if (inside || closeBy) {
      const entry = up ? Math.min(price, ob.high) : Math.max(price, ob.low);
      const stop = counterStop === "ob" ? beyond(up ? ob.low : ob.high) : beyond(c.extreme);
      return { kind: "CHoCH OB", entry, stop, atNow: inside };
    }
  }

  // 2 and 3. price has already moved on: pullback zone, or break and retest
  const stopRef = beyond(floor);
  const options: Plan[] = [];
  for (const z of zones) {
    const ok = up ? z.high < price - tol && z.low >= floor - tol : z.low > price + tol && z.high <= floor + tol;
    if (ok) options.push({ kind: "pullback", entry: up ? z.high : z.low, stop: stopRef, atNow: false });
  }
  const levels = [c.level, ...after.filter(l => l.type === (up ? "H" : "L")).map(l => l.price)]
    .filter(p => (up ? p < price - tol : p > price + tol));
  if (levels.length)
    options.push({ kind: "break & retest", entry: up ? Math.max(...levels) : Math.min(...levels), stop: stopRef, atNow: false });

  const valid = options
    .filter(o => (up ? o.stop < o.entry : o.stop > o.entry))
    .sort((a, b) => Math.abs(price - a.entry) - Math.abs(price - b.entry));
  const best = valid[0];
  if (!best) return null;
  best.atNow = Math.abs(price - best.entry) / price <= near;
  return best;
}

// Earlier swing highs/lows beyond the entry, nearest first (from the 4H and 1D)
function targetsFor(side: "long" | "short", entry: number, structs: Partial<Record<TF, Structure>>): number[] {
  const up = side === "long";
  const pool = [...(structs["4H"]?.labeled ?? []), ...(structs["1D"]?.labeled ?? [])]
    .filter(l => l.type === (up ? "H" : "L") && (up ? l.price > entry : l.price < entry))
    .map(l => l.price)
    .sort((a, b) => (up ? a - b : b - a));
  const out: number[] = [];
  for (const p of pool) {
    if (out.length >= 2) break;
    if (!out.length || Math.abs(p - out[out.length - 1]) > entry * 0.001) out.push(p);
  }
  return out;
}

export function playbook(
  inst: string,
  charts: Record<string, any>,
  mode: BreakMode = "close",
  opts: { highImpactSoonH?: number | null; tilt?: "up" | "mixed" | "down" } = {}
): Playbook {
  const td = topDownFor(inst, charts, mode);
  const pb: Playbook = {
    instrument: inst, bias: td.bias, confidence: td.confidence, phase: "no_bias",
    phaseText: "", zone: td.zone, candidates: [], watch: [], legs: [], checks: td.checks,
  };
  if (!td.bias || td.price === null || !td.primary) {
    pb.phaseText = "No clear higher-timeframe bias yet. Read the 1D and 4H charts with their swings.";
    return pb;
  }

  const px: number = td.price;
  const bias = td.bias;
  const down = bias === "bearish";
  const biasTrend: "up" | "down" = down ? "down" : "up";
  const counterTrend: "up" | "down" = down ? "up" : "down";
  const dir: "long" | "short" = down ? "short" : "long";
  const counterDir: "long" | "short" = down ? "long" : "short";
  const phaseTf: TF = td.structs["4H"] ? "4H" : td.primary;
  const ps = td.structs[phaseTf]!;
  const zonesOf = (tf: TF): Zone[] => charts[`${inst}_${tf}`]?.zones ?? [];
  const hi = opts.highImpactSoonH;
  const blocked = hi != null && hi >= -1 && hi < PLAY.eventBlockHours;

  // macro lean from the economic drivers nudges confidence one step either way
  const macroFor = (side: "long" | "short"): Candidate["macro"] => {
    const t = opts.tilt;
    if (!t || t === "mixed") return "mixed";
    return (side === "long") === (t === "up") ? "supports" : "against";
  };
  const addCandidate = (
    c: Omit<Candidate, "confidence" | "macro"> & { baseConf: Candidate["confidence"] }, label: string
  ) => {
    const order: Candidate["confidence"][] = ["low", "medium", "high"];
    const m = macroFor(c.direction);
    let i = order.indexOf(c.baseConf);
    if (m === "supports") i = Math.min(2, i + 1);
    if (m === "against") i = Math.max(0, i - 1);
    const { baseConf, ...rest } = c;
    if (order[i] === "low") {
      pb.watch.push(`${label} passes the structure rules, but confidence is low${m === "against" ? " (today's economic drivers argue against it)" : ""}. Not offered.`);
      return;
    }
    pb.candidates.push({ ...rest, confidence: order[i], macro: m });
  };

  // trade WITH a direction from a zone (continuation, or the first leg after the bias flipped)
  const buildContinuation = (side: "long" | "short", zone: ZoneCtx & { tf: TF }, kind: "continuation" | "new-direction") => {
    const up = side === "long";
    const brk: "bullish" | "bearish" = up ? "bullish" : "bearish";
    const verb = up ? "buy" : "sell";
    const chk = ltfCheck(td.structs, brk);
    pb.legs.push(...chk.lines);
    if (!chk.ok || !chk.entryTf || !chk.entryChoch) {
      pb.watch.push(`To ${verb} from the ${zone.tf} ${zone.kind}: ${chk.notes.join(" ") || `the lower timeframes must flip ${brk} first.`}`);
      return;
    }
    const plan = planEntry(td.structs[chk.entryTf]!, chk.entryChoch, zonesOf(chk.entryTf), side, px, PLAY.counterStop);
    if (!plan) {
      pb.watch.push(`To ${verb}: the ${chk.entryTf} flip is confirmed, but no entry level is left (no ${chk.entryTf} OB near the break, no pullback zone). Mark an OB or FVG on the ${chk.entryTf} chart.`);
      return;
    }
    const stop = up ? Math.min(plan.stop, zone.low * (1 - PLAY.stopBuffer)) : Math.max(plan.stop, zone.high * (1 + PLAY.stopBuffer));
    const targets = targetsFor(side, plan.entry, td.structs);
    if (!targets.length || (up ? !(stop < plan.entry && plan.entry < targets[0]) : !(stop > plan.entry && plan.entry > targets[0]))) {
      pb.watch.push(`To ${verb}: no earlier swing beyond the entry to use as a target, or the stop does not fit around it.`);
      return;
    }
    const rr = Math.abs(targets[targets.length - 1] - plan.entry) / Math.abs(plan.entry - stop);
    if (rr < PLAY.minRR) { pb.watch.push(`To ${verb}: R:R is only ${r2(rr)} (minimum ${PLAY.minRR}). Not offered.`); return; }
    const baseConf: Candidate["confidence"] =
      kind === "continuation" && td.confidence === "low" ? "low"
      : chk.flipped.length >= 3 && rr >= PLAY.highRR ? "high" : "medium";
    addCandidate({
      id: `${inst}-${kind}`, kind, entryKind: plan.kind, instrument: inst, direction: side,
      zone: { kind: zone.kind, low: zone.low, high: zone.high, tf: zone.tf },
      entry: r2(plan.entry), stop: r2(stop), targets: targets.map(r2), rr: r2(rr), atNow: plan.atNow, baseConf,
      trigger: `${chk.entryTf}: ${plan.kind} at ${r2(plan.entry)} (${plan.atNow ? "at price now" : "pending order"})`,
      reasons: [
        kind === "new-direction"
          ? `The ${phaseTf} bias broke, so this trades the new direction from the ${zone.tf} ${zone.kind}.`
          : `Trend continuation from the ${zone.tf} ${zone.kind}, with the ${td.primary} bias ${bias}.`,
        `${chk.flipped.join(", ")} flipped ${brk}. Stop is beyond the lower-timeframe extreme and the zone. Targets are earlier swing ${up ? "highs" : "lows"}.`,
      ],
    }, `${verb} setup`);
  };

  // 1. Has the 4H bias been broken (a close beyond the last LH / HL)?
  const broken = ps.events.find(e => e.live && e.confirmed && e.direction !== bias);
  if (broken) {
    const brk = broken.direction;
    const nd: "long" | "short" = brk === "bullish" ? "long" : "short";
    const ndTrend: "up" | "down" = brk === "bullish" ? "up" : "down";
    pb.bias = brk; pb.confidence = "low"; pb.phase = "flipped";
    let nz: (ZoneCtx & { tf: TF }) | null = null;
    for (const tf of ["4H", "1H", "1D"] as TF[]) {
      const st = td.structs[tf];
      if (!st) continue;
      const z = zoneContext(zonesOf(tf), px, ndTrend, st);
      if (z && (!nz || z.distance < nz.distance)) nz = { ...z, tf };
    }
    pb.zone = nz;
    const nzName = nz ? `${nz.tf} ${nz.kind} ${nz.low}-${nz.high}` : "a zone";
    pb.phaseText = `${phaseTf}: ${broken.note}. The ${bias} bias is broken, so the market direction has changed to ${brk}. Catch the new impulse leg: wait for a pullback into ${nzName}, then ${nd === "long" ? "buy" : "sell"} when the lower timeframes turn ${brk} again.`;
    if (blocked) { pb.watch.push(`A high-impact release is ${r2(hi!)}h away. No setups until it has passed.`); return pb; }
    if (!nz) pb.watch.push(`Add the FVG/OB zones left behind by the break to the ${phaseTf} or 1H chart.`);
    else if (nz.position === "inside" || nz.distancePct <= PLAY.atZonePct) buildContinuation(nd, nz, "new-direction");
    else pb.watch.push(`Wait for price to pull back to ${nzName} (${nz.distancePct}% away), then look for the entry.`);
    pb.watch.push("The new direction is unproven. Keep size small until it prints a higher low and a higher high (or the mirror).");
    return pb;
  }

  // 2. Bias intact: which phase of the cycle?
  const extreme = down ? ps.lastLow : ps.lastHigh;
  const extremeType = down ? "L" : "H";
  const lastSwing = ps.labeled[ps.labeled.length - 1];
  const s4 = td.structs["4H"];
  const s4Counter = !!s4 && s4.trend === counterTrend;
  const zone = td.zone;
  const nearEdge = zone ? (down ? zone.low : zone.high) : null;
  const reached = !!zone && (zone.position === "inside" || zone.distancePct <= PLAY.atZonePct);
  const zoneName = zone ? `${zone.tf} ${zone.kind} ${zone.low}-${zone.high}` : "the next zone";
  let progress: number | null = null;
  if (zone && extreme && nearEdge !== null && nearEdge !== extreme.price)
    progress = (px - extreme.price) / (nearEdge - extreme.price);

  if (reached) {
    pb.phase = "at_zone";
    pb.phaseText = `Price has reached the ${zoneName}. Look on the 30M/15M for the trend to continue (${dir}).`;
  } else if (lastSwing && lastSwing.type !== extremeType && zone?.rejectedFrom && !s4Counter) {
    pb.phase = "resuming";
    pb.phaseText = `The pullback ${down ? "high" : "low"} ${lastSwing.price} formed inside the ${zoneName} and price has moved away with the trend. The entry from the zone has passed. Look for a pullback or break-and-retest entry on the 15M/30M.`;
  } else if (s4Counter || (lastSwing && lastSwing.type === extremeType)) {
    const due = !s4Counter && (progress === null || progress < PLAY.dueFraction);
    pb.phase = due ? "pullback_due" : "pullback";
    pb.phaseText = due
      ? `The ${phaseTf} just made a new ${down ? "low" : "high"} ${extreme?.price}. A pullback toward ${zoneName} is due. On the 1H/30M/15M look for a ${counterDir === "long" ? "bullish" : "bearish"} CHoCH, then ${counterDir === "long" ? "higher highs and higher lows" : "lower lows and lower highs"}.`
      : `${s4Counter ? `The 4H has turned ${counterTrend}, against the ${td.primary} bias. ` : ""}Price is pulling back toward ${zoneName}${progress !== null ? ` (${Math.round(Math.min(Math.max(progress, 0), 0.99) * 100)}% of the way)` : ""}.`;
    if (s4Counter)
      pb.watch.push(`If a 4H candle CLOSES beyond the last ${down ? "LH" : "HL"} (${ps.invalidation}), the bias is broken: set the 4H last price beyond it and tick the close box to switch to the new-direction plan.`);
  } else {
    pb.phase = "no_setup";
    pb.phaseText = `The last pullback ${down ? "high" : "low"} did not form at a marked zone, so there is nothing to trade from yet.`;
    pb.watch.push("Wait for the next swing, or add the FVG/OB zones to the 4H chart.");
  }

  if (blocked) {
    pb.watch.push(`A high-impact release is ${r2(hi!)}h away. No setups until it has passed.`);
    return pb;
  }

  // 3a. Counter-trend leg: only during a pullback, with the zone's near edge as the target
  if ((pb.phase === "pullback_due" || pb.phase === "pullback") && zone && nearEdge !== null) {
    const up = counterDir === "long";
    const brk: "bullish" | "bearish" = up ? "bullish" : "bearish";
    const label = `Counter-trend ${counterDir}`;
    const chk = ltfCheck(td.structs, brk);
    pb.legs.push(...chk.lines);
    if (!chk.ok || !chk.entryTf || !chk.entryChoch) {
      pb.watch.push(`${label}: ${chk.notes.join(" ") || "waiting for the lower timeframes to flip."}`);
    } else {
      const plan = planEntry(td.structs[chk.entryTf]!, chk.entryChoch, zonesOf(chk.entryTf), counterDir, px, PLAY.counterStop);
      if (!plan) {
        pb.watch.push(`${label}: the ${chk.entryTf} flip is confirmed, but no entry level is left (no CHoCH OB near the break, no pullback zone). Mark the OB on the ${chk.entryTf} chart.`);
      } else {
        const target = nearEdge;
        const geom = up ? plan.stop < plan.entry && plan.entry < target : plan.stop > plan.entry && plan.entry > target;
        const rr = Math.abs(plan.entry - plan.stop) > 0 ? Math.abs(target - plan.entry) / Math.abs(plan.entry - plan.stop) : 0;
        if (!geom) pb.watch.push(`${label}: the entry ${r2(plan.entry)} is not on the near side of the zone's edge ${target}.`);
        else if (rr < PLAY.minRR) pb.watch.push(`${label}: R:R to the zone is only ${r2(rr)} (minimum ${PLAY.minRR}). Not offered.`);
        else {
          const baseConf: Candidate["confidence"] = chk.flipped.length >= 3 && rr >= PLAY.highRR ? "high" : "medium";
          addCandidate({
            id: `${inst}-counter`, kind: "counter-trend", entryKind: plan.kind, instrument: inst, direction: counterDir,
            zone: { kind: zone.kind, low: zone.low, high: zone.high, tf: zone.tf },
            entry: r2(plan.entry), stop: r2(plan.stop), targets: [r2(target)], rr: r2(rr), atNow: plan.atNow, baseConf,
            trigger: `${chk.entryTf}: ${plan.kind} at ${r2(plan.entry)} (${plan.atNow ? "at price now" : "pending order"})`,
            reasons: [
              `Pullback trade toward the ${zoneName}, with ${chk.flipped.join(" and ")} flipped ${brk}.`,
              `Take profit at the zone's near edge (${r2(target)}). Do not hold into the zone expecting a reversal. If the lower timeframes turn back with the trend there, that is a separate continuation trade.`,
            ],
          }, label);
        }
      }
    }
  }

  // 3b. Continuation: at the zone, or after price has already left it
  if ((pb.phase === "at_zone" || pb.phase === "resuming") && zone) buildContinuation(dir, zone, "continuation");

  return pb;
}