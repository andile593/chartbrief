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
export type Structure = {
  trend: "up" | "down" | "unclear";
  labeled: Labeled[];
  lastHigh?: Labeled;
  lastLow?: Labeled;
  events: StructEvent[]; // live events first, then the latest past breaks
  invalidation?: number;
  continuation?: number;
  nearSwing?: Labeled;
};
export type StructOpts = { mode?: BreakMode; closedBeyond?: boolean };

const EQ = 0.0003;
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * EQ;

// ---------- 1. label swings, find breaks ----------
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

    // Trend needs the latest high AND the latest low to agree. Mixed means unclear.
  const hDir = lastHigh?.label === "HH" ? "up" : lastHigh?.label === "LH" ? "down" : null;
  const lDir = lastLow?.label === "HL" ? "up" : lastLow?.label === "LL" ? "down" : null;
  if (hDir && lDir && hDir !== lDir) state = "unclear";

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

  return { trend: state, labeled, lastHigh, lastLow, events, invalidation, continuation, nearSwing };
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

// ---------- 5. playbook: phase, counter-trend and continuation candidates ----------
export type Phase =
  | "pullback_due" | "pullback" | "at_zone" | "resuming" | "no_setup" | "flipped" | "no_bias";

export type Candidate = {
  id: string;
  kind: "continuation" | "counter-trend";
  instrument: string;
  direction: "long" | "short";
  confidence: "high" | "medium" | "low";
  zone: { kind: "FVG" | "OB"; low: number; high: number; tf: TF };
  entry: number;
  stop: number;
  targets: number[];
  rr: number;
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
  checks: Check[];
};

// Tunable rules
export const PLAY = {
  dueFraction: 0.25,      // under 25% of the way back to the zone = "pullback due"
  atZonePct: 0.15,        // within 0.15% of the zone edge counts as reached
  stopBuffer: 0.0005,     // stop sits 0.05% beyond its level
  minRRContinuation: 2,
  minRRCounter: 2,
  highRRCounter: 3,       // counter-trend needs R:R of 3 to earn the R:R confidence point
  eventBlockHours: 4,     // no setups this close to a high-impact release
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function playbook(
  inst: string,
  charts: Record<string, any>,
  mode: BreakMode = "close",
  opts: { highImpactSoonH?: number | null } = {}
): Playbook {
  const td = topDownFor(inst, charts, mode);
  const pb: Playbook = {
    instrument: inst, bias: td.bias, confidence: td.confidence, phase: "no_bias",
    phaseText: "", zone: td.zone, candidates: [], watch: [], checks: td.checks,
  };
  const price = td.price;

  if (!td.bias || price === null || !td.primary) {
    pb.phaseText = "No clear higher-timeframe bias yet. Read the 1D and 4H charts with their swings.";
    return pb;
  }

  const bias = td.bias;
  const down = bias === "bearish";
  const biasTrend: "up" | "down" = down ? "down" : "up";
  const counterTrend: "up" | "down" = down ? "up" : "down";
  const dir: "long" | "short" = down ? "short" : "long";
  const counterDir: "long" | "short" = down ? "long" : "short";
  const counterBreak: "bullish" | "bearish" = down ? "bullish" : "bearish";
  const pri = td.structs[td.primary]!;

  // 1. Has the bias been broken?
  const against = pri.events.find(e => e.live && e.confirmed && e.direction !== bias);
  if (against) {
    pb.phase = "flipped";
    pb.phaseText = `${td.primary}: ${against.note}. The ${bias} bias is broken, so no trades until structure rebuilds.`;
    return pb;
  }

  // 2. Which phase are we in?
  const s4 = td.structs["4H"];
  const phaseTf: TF = s4 ? "4H" : td.primary;
  const ps = td.structs[phaseTf]!;
  const lastSwing = ps.labeled[ps.labeled.length - 1];
  const extremeType = down ? "L" : "H";
  const extreme = down ? ps.lastLow : ps.lastHigh;
  const s4Counter = !!s4 && s4.trend === counterTrend;
  const zone = td.zone;
  const nearEdge = zone ? (down ? zone.low : zone.high) : null;
  const reached = !!zone && (zone.position === "inside" || zone.distancePct <= PLAY.atZonePct);
  const zoneName = zone ? `${zone.tf} ${zone.kind} ${zone.low}-${zone.high}` : "a zone you haven't marked yet (none on the right side of price)";

  let progress: number | null = null;
  if (zone && extreme && nearEdge !== null && nearEdge !== extreme.price)
    progress = (price - extreme.price) / (nearEdge - extreme.price);

  if (reached) {
    pb.phase = "at_zone";
    pb.phaseText = `Price has reached the ${zoneName}. Now look on the 30M/15M for the trend to continue (${dir}).`;
  } else if (lastSwing && lastSwing.type !== extremeType && zone?.rejectedFrom && !s4Counter) {
    pb.phase = "resuming";
    pb.phaseText = `The pullback ${down ? "high" : "low"} ${lastSwing.price} formed inside the ${zoneName} and price has moved away in the trend direction. That entry has passed.`;
    pb.watch.push(`Wait for the next pullback into a zone, or for a ${bias} break of ${extreme?.price}.`);
  } else if (s4Counter || (lastSwing && lastSwing.type === extremeType)) {
    const due = !s4Counter && (progress === null || progress < PLAY.dueFraction);
    pb.phase = due ? "pullback_due" : "pullback";
    if (due) {
      pb.phaseText = `A new ${down ? "low" : "high"} ${extreme?.price} was just made on ${phaseTf}. A pullback toward ${zoneName} is due. Do not chase the trend here.`;
    } else {
      const pct = progress !== null ? ` (${Math.round(Math.min(progress, 0.99) * 100)}% of the way back from ${extreme?.price})` : "";
      pb.phaseText = `${s4Counter ? `4H has turned ${counterTrend}, against the ${td.primary} bias. ` : ""}Price is pulling back toward ${zoneName}${pct}. Trend trades wait for the zone.`;
    }
    pb.watch.push(`Trend ${dir} trades wait until price reaches ${zoneName}.`);
  } else {
    pb.phase = "no_setup";
    pb.phaseText = `The last pullback ${down ? "high" : "low"} did not form at a marked zone, so there is nothing to trade from yet.`;
    pb.watch.push("Wait for the next swing, or add the FVG/OB zones to the 4H chart.");
  }

  // 3. High-impact release too close?
  const hi = opts.highImpactSoonH;
  if (hi != null && hi >= -1 && hi < PLAY.eventBlockHours) {
    pb.watch.push(`A high-impact release is ${r2(hi)}h away. No setups until it has passed.`);
    return pb;
  }

  // 4. Lower-timeframe structure
  const ltfTfs = (["30M", "15M"] as TF[]).filter(tf => td.structs[tf]);
  const ltfLow: TF | undefined = ltfTfs.includes("15M") ? "15M" : ltfTfs[0];
  const ltfS = ltfLow ? td.structs[ltfLow] : undefined;
  const breakFor = (d: "bullish" | "bearish") => {
    const ev = ltfS?.events[0];
    return ev && ev.direction === d && ev.confirmed ? ev : null;
  };
  const ltfAgree = (t: "up" | "down") =>
    ltfTfs.length > 0 && ltfTfs.every(tf => td.structs[tf]!.trend === t);

   // 5a. Counter-trend: LTF break against the bias, then a pullback into a small LTF zone, target the HTF zone
  if (pb.phase === "pullback_due" || pb.phase === "pullback") {
    const label = `Counter-trend ${counterDir}`;
    const cEv = breakFor(counterBreak);
    if (!ltfS) {
      pb.watch.push(`${label}: add the 30M/15M charts to look for a ${counterBreak} break.`);
    } else if (!cEv) {
      pb.watch.push(`${label}: wait for a confirmed ${counterBreak} break on the ${ltfLow}.`);
    } else if (!zone || nearEdge === null) {
      pb.watch.push(`${label}: no HTF zone ahead of price to use as a target.`);
    } else {
      const tol = price * 0.001;
      const small = ltfTfs
        .flatMap(tf => (td.zonesBy[tf] ?? []).map(z => ({ ...z, tf })))
        .filter(z => price >= z.low - tol && price <= z.high + tol)
        .sort((a, b) => Math.abs((a.low + a.high) / 2 - price) - Math.abs((b.low + b.high) / 2 - price))[0];

      if (!small) {
        pb.watch.push(`${label}: ${ltfLow} break is confirmed. Wait for price to pull back into a small 30M/15M FVG or OB (add those zones to the chart).`);
      } else {
        const entry = price;
        const stop = counterDir === "long" ? small.low * (1 - PLAY.stopBuffer) : small.high * (1 + PLAY.stopBuffer);
        const target = nearEdge;
        const geom = counterDir === "long" ? stop < entry && entry < target : stop > entry && entry > target;
        const rr = Math.abs(entry - stop) > 0 ? Math.abs(target - entry) / Math.abs(entry - stop) : 0;
        if (!geom) {
          pb.watch.push(`${label}: the stop and target do not fit around the current price.`);
        } else if (rr < PLAY.minRRCounter) {
          pb.watch.push(`${label}: R:R to the HTF zone is only ${r2(rr)} (minimum ${PLAY.minRRCounter}). Not offered.`);
        } else {
          const pts = {
            "30M and 15M agree": ltfTfs.length === 2 && ltfAgree(counterTrend),
            "1H has turned": td.structs["1H"]?.trend === counterTrend,
            [`R:R of ${PLAY.highRRCounter} or more`]: rr >= PLAY.highRRCounter,
          };
          const missing = Object.entries(pts).filter(([, ok]) => !ok).map(([k]) => k);
          const score = 3 - missing.length;
          const conf: Candidate["confidence"] = score === 3 ? "high" : score === 2 ? "medium" : "low";
          if (conf === "low") {
            pb.watch.push(`${label} is valid but confidence is low. Missing: ${missing.join(", ")}. Not offered.`);
          } else {
            pb.candidates.push({
              id: `${inst}-counter`, kind: "counter-trend", instrument: inst, direction: counterDir, confidence: conf,
              zone: { kind: zone.kind, low: zone.low, high: zone.high, tf: zone.tf },
              entry: r2(entry), stop: r2(stop), targets: [r2(target)], rr: r2(rr),
              trigger: `${ltfLow}: ${cEv.note}. Entry from ${small.tf} ${small.kind} ${small.low}-${small.high}.`,
              reasons: [
                `Counter-trend pullback trade toward the ${zoneName}.`,
                `${ltfLow} broke ${counterTrend}, then pulled back into a small ${small.tf} ${small.kind}.`,
                missing.length ? `Missing: ${missing.join(", ")}.` : "All three confidence points are met.",
                "Take profit at the HTF zone, not beyond it. The higher-timeframe trend resumes from there.",
              ],
            });
          }
        }
      }
    }
  }

  // 5b. Continuation: price at the zone and the LTF turns back in the trend direction
  if (pb.phase === "at_zone" && zone) {
    const cEv = breakFor(bias);
    if (!ltfS) {
      pb.watch.push("Add the 30M/15M charts so the entry can be confirmed.");
    } else if (!ltfAgree(biasTrend) || !cEv) {
      pb.watch.push(`Wait for the ${ltfTfs.join("/")} to turn ${biasTrend} again with a confirmed ${bias} break, then ${dir}.`);
    } else {
      const entry = price;
      const stop = down ? zone.high * (1 + PLAY.stopBuffer) : zone.low * (1 - PLAY.stopBuffer);
      const pool = [...(td.structs["4H"]?.labeled ?? []), ...(td.structs["1D"]?.labeled ?? [])]
        .filter(l => l.type === (down ? "L" : "H") && (down ? l.price < entry : l.price > entry))
        .map(l => l.price)
        .sort((a, b) => (down ? b - a : a - b));
      const targets: number[] = [];
      for (const p of pool) {
        if (targets.length >= 2) break;
        if (!targets.length || Math.abs(p - targets[targets.length - 1]) > entry * 0.001) targets.push(p);
      }
      const geom = targets.length > 0 && (down ? stop > entry && entry > targets[0] : stop < entry && entry < targets[0]);
      if (!geom) {
        pb.watch.push("No earlier swing beyond price to use as a target, or the stop does not fit around the current price.");
      } else {
        const last = targets[targets.length - 1];
        const rr = Math.abs(entry - last) / Math.abs(stop - entry);
        if (rr < PLAY.minRRContinuation) {
          pb.watch.push(`R:R to the last target is only ${r2(rr)} (minimum ${PLAY.minRRContinuation}). Not offered.`);
        } else {
          const both = ltfTfs.length === 2;
          const conf: Candidate["confidence"] =
            td.confidence === "high" && both ? "high" : td.confidence === "low" ? "low" : "medium";
          pb.candidates.push({
            id: `${inst}-cont`, kind: "continuation", instrument: inst, direction: dir, confidence: conf,
            zone: { kind: zone.kind, low: zone.low, high: zone.high, tf: zone.tf },
            entry: r2(entry), stop: r2(stop), targets: targets.map(r2), rr: r2(rr),
            trigger: `${ltfLow}: ${cEv.note}`,
            reasons: [
              `Trend continuation from the ${zoneName}, with the ${td.primary} bias ${bias}.`,
              `${ltfTfs.join(" and ")} turned back ${biasTrend}${both ? "" : " (only one lower-timeframe chart was read)"}.`,
              `Stop sits beyond the far edge of the zone. Targets are the earlier swing ${down ? "lows" : "highs"}.`,
            ],
          });
        }
      }
    }
  }

  return pb;
}