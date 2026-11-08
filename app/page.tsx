"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { analyseStructure, playbook, parseSwings, parseZones, swingsToText, zonesToText, Labeled, BreakMode } from "@/lib/structure";

const TFS = ["1D", "4H", "1H", "30M", "15M"];
const SLOTS = ["DXY", "US10Y", "BRENT", "XAUUSD", "US30"];

// Shrink images in the browser before upload
async function compress(file: File, maxW = 1280): Promise<File> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxW / bmp.width);
  const c = document.createElement("canvas");
  c.width = bmp.width * scale;
  c.height = bmp.height * scale;
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  const blob: Blob = await new Promise(r => c.toBlob(b => r(b!), "image/jpeg", 0.85));
  return new File([blob], file.name.replace(/\.\w+$/, ".jpg"), { type: "image/jpeg" });
}

const nums = (s: string) =>
  s.split(",").map(x => parseFloat(x.trim())).filter(n => !isNaN(n));

// Shared styles. text-base on inputs stops iOS zooming in when you tap a field.
const input =
  "w-full min-h-11 rounded-lg border border-neutral-500/40 bg-transparent px-3 py-2 text-base outline-none focus:border-blue-500";
const card = "rounded-xl border border-neutral-500/30 bg-neutral-500/5 p-4";
const lbl = "mb-1 block text-sm font-medium opacity-80";
const btnPrimary =
  "inline-flex min-h-11 w-full items-center justify-center rounded-lg px-5 py-2 font-semibold text-white disabled:opacity-40 sm:w-auto";

const biasStyle: Record<string, string> = {
  "risk-off": "bg-red-500/15 text-red-500",
  "risk-on": "bg-green-500/15 text-green-500",
  mixed: "bg-amber-500/15 text-amber-500",
  bullish: "bg-green-500/15 text-green-500",
  bearish: "bg-red-500/15 text-red-500",
  neutral: "bg-neutral-500/20 opacity-80",
};

// ---- file name -> slot detection ----
const INSTR: [string, RegExp][] = [
  ["US10Y", /us\s*10\s*y|10\s*y|us10|tnx|yield/i],
  ["XAUUSD", /xau|gold/i],
  ["US30", /us\s*30|dow|dji/i],
  ["BRENT", /brent|ukoil|oil/i],
  ["DXY", /dxy|dollar\s*index|usdx/i],
];

const TF_RE: [string, RegExp][] = [
  ["1D", /(^|[^a-z0-9])(1d|d1|daily|1day)([^a-z0-9]|$)/i],
  ["4H", /(^|[^a-z0-9])(4h|h4)([^a-z0-9]|$)/i],
  ["1H", /(^|[^a-z0-9])(1h|h1)([^a-z0-9]|$)/i],
  ["30M", /(^|[^a-z0-9])(30m|m30|30min)([^a-z0-9]|$)/i],
  ["15M", /(^|[^a-z0-9])(15m|m15|15min)([^a-z0-9]|$)/i],
];

function parseName(name: string) {
  const base = name.replace(/\.[a-z0-9]+$/i, "");
  const instr = INSTR.find(([, re]) => re.test(base))?.[0] ?? "";
  let tf = TF_RE.find(([, re]) => re.test(base))?.[0] ?? "";
  if (!tf) {
    // TradingView style: "TVC_DXY, 240_ab12c.png" (240 = 4H, 60 = 1H, 30 = 30M, 15 = 15M)
    const m = base.match(/,\s*(240|60|30|15|1d|d)(?=[_\s.]|$)/i);
    if (m) {
      const v = m[1].toLowerCase();
      tf = v === "240" ? "4H" : v === "60" ? "1H" : v === "30" ? "30M" : v === "15" ? "15M" : "1D";
    }
  }
  return { instr, tf };
}

// Compares what the model saw in the chart header with the slot the file was filed under
function labelMismatch(slot: string, c: any): string | null {
  if (!c || c.error || c.loading) return null;
  const [inst, tf] = slot.split("_");
  const sym = String(c.symbol ?? "");
  const tfr = String(c.timeframe ?? "").toLowerCase().replace(/\s/g, "");
  let tfRead: string | null = null;
  if (/^(1d|d|d1|1day|daily)$/.test(tfr)) tfRead = "1D";
  else if (/^(4h|h4|240|240m)$/.test(tfr)) tfRead = "4H";
  else if (/^(1h|h1|60|60m)$/.test(tfr)) tfRead = "1H";
  else if (/^(30m|m30|30|30min)$/.test(tfr)) tfRead = "30M";
  else if (/^(15m|m15|15|15min)$/.test(tfr)) tfRead = "15M";

  const msgs: string[] = [];
  if (tfRead && tfRead !== tf) msgs.push(`the chart header looks like ${tfRead}, but it is filed as ${tf}`);
  const found = sym ? INSTR.find(([, re]) => re.test(sym))?.[0] : undefined;
  if (found && found !== inst) msgs.push(`the chart looks like ${found}, but it is filed as ${inst}`);
  return msgs.length ? `Check the label: ${msgs.join("; ")}.` : null;
}

// The structure engine decides the trend, so the AI's own guess can never disagree with your swings
function withEngine(c: any) {
  if (!c || c.error || c.loading) return c;
  if ((c.swings ?? []).length < 3) return c;
  const s = analyseStructure(c.swings, typeof c.lastPrice === "number" ? c.lastPrice : null);
  return { ...c, trend: s.trend };
}

function liveBreak(c: any) {
  if ((c?.swings ?? []).length < 3) return null;
  const s = analyseStructure(c.swings, typeof c.lastPrice === "number" ? c.lastPrice : null, { mode: "wick" });
  return s.events.find(e => e.live) ?? null;
}

function Chip({ l }: { l: Labeled }) {
  const cls = l.label === "HH" || l.label === "HL" ? "bg-green-500/15 text-green-500"
    : l.label === "LH" || l.label === "LL" ? "bg-red-500/15 text-red-500"
      : "bg-neutral-500/20 opacity-80";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>{l.label} {l.price}</span>;
}

function StructureReadout({ c, mode }: { c: any; mode: BreakMode }) {
  if ((c.swings ?? []).length < 3)
    return <p className="text-xs text-amber-500">Add at least 3 swings so the structure can be read.</p>;
  const s = analyseStructure(c.swings, typeof c.lastPrice === "number" ? c.lastPrice : null,
    { mode, closedBeyond: !!c.confirmedBreak });

  const cls = s.trend === "up" ? biasStyle.bullish : s.trend === "down" ? biasStyle.bearish : biasStyle.neutral;
  return (
    <div className="space-y-2 rounded-lg bg-neutral-500/10 p-3 text-xs">
      <span className={`inline-block rounded-full px-2.5 py-1 font-semibold ${cls}`}>
        {s.trend === "up" ? "Bullish (HH/HL)" : s.trend === "down" ? "Bearish (LH/LL)" : "Unclear"}
      </span>
      <div className="flex flex-wrap gap-1.5">{s.labeled.map((l, i) => <Chip key={i} l={l} />)}</div>
      {s.events.slice(0, 2).map((e, i) => (
        <p key={i} className={e.live ? (e.confirmed ? "font-medium" : "text-amber-500") : "opacity-80"}>
          {e.live ? "Now: " : "Last: "}{e.note}
        </p>
      ))}
      {s.invalidation !== undefined && (
        <p className="opacity-80">Bias flips on a break of {s.invalidation}. The trend extends on a break of {s.continuation}.</p>
      )}
      {s.nearSwing && <p className="opacity-80">Price is sitting on an earlier swing ({s.nearSwing.label} {s.nearSwing.price}).</p>}
    </div>
  );
}

const statusIcon: Record<string, string> = { pass: "✓", fail: "✗", wait: "…", missing: "–" };
const statusCls: Record<string, string> = {
  pass: "text-green-500", fail: "text-red-500", wait: "text-amber-500", missing: "opacity-60",
};

const phaseLabel: Record<string, string> = {
  pullback_due: "Pullback due",
  pullback: "Pullback underway",
  at_zone: "At the zone",
  resuming: "Trend resuming",
  no_setup: "No setup",
  flipped: "Direction changed",
  no_bias: "No bias yet",
};

const kindLabel = (k?: string) =>
  k === "counter-trend" ? "Counter-trend" : k === "new-direction" ? "New direction" : "Trend continuation";

function TopDown({ inst, charts, mode }: { inst: string; charts: Record<string, any>; mode: BreakMode }) {
  const pb = playbook(inst, charts, mode);
  const pill = pb.bias === "bullish" ? biasStyle.bullish : pb.bias === "bearish" ? biasStyle.bearish : biasStyle.neutral;
  return (
    <div className={`${card} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{inst} playbook</h3>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${pill}`}>
          {pb.bias ? `${pb.bias}${pb.confidence ? ` · ${pb.confidence} confidence` : ""}` : "no clear bias"}
        </span>
      </div>

      <div className="rounded-lg bg-neutral-500/10 p-3 text-sm">
        <p className="font-semibold">{phaseLabel[pb.phase]}</p>
        <p className="opacity-80">{pb.phaseText}</p>
      </div>

      {pb.legs.length > 0 && (
        <ul className="ml-5 list-disc space-y-0.5 text-xs opacity-80">
          {pb.legs.map((l, i) => <li key={i}>{l}</li>)}
        </ul>
      )}

      {pb.candidates.map(c => (
        <div key={c.id} className="space-y-1 rounded-lg border border-neutral-500/40 p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold uppercase ${c.direction === "long" ? "bg-green-500/15 text-green-500" : "bg-red-500/15 text-red-500"}`}>
              {c.direction}
            </span>
            <span className="rounded-full bg-neutral-500/20 px-2.5 py-0.5 text-xs">
              {kindLabel(c.kind)} · {c.entryKind}
            </span>
          </div>
          <p>Entry {c.entry} ({c.atNow ? "at price now" : "pending"}) · Stop {c.stop} · Targets {c.targets.join(", ")} · R:R {c.rr}</p>
          {c.kind === "counter-trend" && (
            <p className="text-xs text-amber-500">Take profit at the zone's near edge. Do not hold into the zone.</p>
          )}
        </div>
      ))}

      {pb.watch.length > 0 && (
        <ul className="ml-5 list-disc space-y-1 text-sm opacity-80">
          {pb.watch.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}

      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Top-down checks</summary>
        <ul className="mt-2 space-y-1">
          {pb.checks.map((c, i) => (
            <li key={i} className="flex gap-2">
              <span className={`w-4 shrink-0 font-bold ${statusCls[c.status]}`}>{statusIcon[c.status]}</span>
              <span><span className="font-medium">{c.label}:</span> <span className="opacity-80">{c.text}</span></span>
            </li>
          ))}
        </ul>
      </details>
      <p className="text-xs opacity-60">From your confirmed swings and zones. The economic drivers and calendar are added when you press Analyse.</p>
    </div>
  );
}

function friendly(msg: string) {
  if (/daily limit/i.test(msg))
    return "Today's free quota is used up. It resets at midnight Pacific (about 10:00 SAST).";
  if (/per-minute limit/i.test(msg))
    return "Too many requests this minute. Wait a minute, then retry.";
  if (/429|quota|RESOURCE_EXHAUSTED/i.test(msg))
    return "Google's free quota is used up for now.";
  if (/503|UNAVAILABLE|high demand/i.test(msg)) return "Google's AI is busy right now.";
  if (/timeout|timed out|aborted/i.test(msg)) return "The request timed out.";
  return "Could not read this chart.";
}

function Spinner() {
  return (
    <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
  );
}

export default function Home() {
  const [files, setFiles] = useState<Record<string, File>>({});
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [charts, setCharts] = useState<Record<string, any>>({});
  const [account, setAccount] = useState({ balance: 500, lots: 0.01, usdZar: 16.5, maxRiskPct: 2 });
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [checks, setChecks] = useState<any[]>([]);
  const [loose, setLoose] = useState<{ id: string; file: File; preview: string; instr: string; tf: string }[]>([]);
  const [drag, setDrag] = useState(false);
  const [breakMode, setBreakMode] = useState<BreakMode>("close");


  useEffect(() => {
    try {
      const v = localStorage.getItem("breakMode");
      if (v === "wick" || v === "close") setBreakMode(v);
    } catch { }
  }, []);

  // Auto-fill the live USD/ZAR rate; you can still edit it
  useEffect(() => {
    fetch("https://open.er-api.com/v6/latest/USD")
      .then(r => r.json())
      .then(d => d?.rates?.ZAR && setAccount(a => ({ ...a, usdZar: Math.round(d.rates.ZAR * 100) / 100 })))
      .catch(() => { });
  }, []);

  function placeFile(slot: string, small: File, preview: string) {
    setFiles(p => ({ ...p, [slot]: small }));
    setPreviews(p => ({ ...p, [slot]: preview }));
    // a new file means the old reading is out of date
    setCharts(p => { const { [slot]: _old, ...rest } = p; return rest; });
  }

  async function onPick(slot: string, f?: File) {
    if (!f) return;
    const small = await compress(f);
    placeFile(slot, small, URL.createObjectURL(small));
  }

  function removeSlot(slot: string) {
    setFiles(p => { const { [slot]: _f, ...r } = p; return r; });
    setPreviews(p => { const { [slot]: _p, ...r } = p; return r; });
    setCharts(p => { const { [slot]: _c, ...r } = p; return r; });
  }

  async function addFiles(list: File[]) {
    for (const f of list.filter(f => f.type.startsWith("image/"))) {
      const { instr, tf } = parseName(f.name);
      const small = await compress(f);
      const preview = URL.createObjectURL(small);
      if (instr && tf) placeFile(`${instr}_${tf}`, small, preview);
      else setLoose(p => [...p, { id: Math.random().toString(36).slice(2), file: small, preview, instr, tf }]);
    }
  }

  function setLooseField(id: string, field: "instr" | "tf", value: string) {
    const item = loose.find(x => x.id === id);
    if (!item) return;
    const next = { ...item, [field]: value };
    if (next.instr && next.tf) {
      placeFile(`${next.instr}_${next.tf}`, next.file, next.preview);
      setLoose(l => l.filter(x => x.id !== id));
    } else {
      setLoose(l => l.map(x => (x.id === id ? next : x)));
    }
  }

  async function runChecks(c: Record<string, any>) {
    try {
      const clean = Object.fromEntries(
        Object.entries(c).filter(([, v]: any) => v && !v.error && !v.loading)
      );
      const res = await fetch("/api/crosscheck", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ charts: clean }),
      });
      const d = await res.json();
      setChecks(d.checks ?? []);
    } catch { setChecks([]); }
  }

  async function readGroup(slots: string[]): Promise<Record<string, any>> {
    const out: Record<string, any> = {};
    try {
      const fd = new FormData();
      slots.forEach(s => fd.append(s, files[s]));
      const res = await fetch("/api/extract", { method: "POST", body: fd });
      const text = await res.text();
      let json: any = null;
      try { json = JSON.parse(text); } catch { }
      for (const s of slots) {
        out[s] = withEngine(json?.[s]) ?? {
          error: res.status === 504 || /timed out|timeout/i.test(text)
            ? "The request timed out."
            : `Server error (${res.status}). ${text.slice(0, 120)}`,
        };
      }
    } catch (e) {
      for (const s of slots) out[s] = { error: String(e) };
    }
    return out;
  }

  async function runSlots(slots: string[]): Promise<Record<string, any>> {
    // one request per instrument (all its timeframes together)
    const groups: Record<string, string[]> = {};
    slots.forEach(s => { (groups[s.split("_")[0]] ??= []).push(s); });
    const queue = Object.values(groups);
    const results: Record<string, any> = {};
    let done = 0;

    async function worker() {
      while (queue.length) {
        const g = queue.shift()!;
        setCharts(p => ({ ...p, ...Object.fromEntries(g.map(s => [s, { loading: true }])) }));
        const out = await readGroup(g);
        Object.assign(results, out);
        setCharts(p => ({ ...p, ...out }));
        done += g.length;
        setBusy(`Reading charts... ${done} of ${slots.length}`);
      }
    }

    await Promise.all([
      worker(),
      (async () => { await new Promise(r => setTimeout(r, 1500)); await worker(); })(),
    ]);
    return results;
  }
  // Reads only charts that are missing or failed. Failed ones are retried automatically.
  async function extract(onlySlots?: string[]) {
    const wanted = onlySlots ?? Object.keys(files).filter(s => !charts[s] || charts[s].error);
    if (!wanted.length) return;

    setError(""); setResult(null); setChecks([]);
    setBusy(`Reading charts... 0 of ${wanted.length}`);

    const all: Record<string, any> = {};
    let todo = wanted;
    for (let round = 0; round < 3 && todo.length; round++) {
      if (round > 0) {
        const wait = round === 1 ? 10 : 25;
        setBusy(`Google is busy. Retrying ${todo.length} chart${todo.length > 1 ? "s" : ""} in ${wait} seconds...`);
        await new Promise(r => setTimeout(r, wait * 1000));
      }
      const res = await runSlots(todo);
      Object.assign(all, res);
      todo = todo.filter(s => res[s]?.error && !/daily limit/i.test(res[s].error));
    }

    setBusy("");
    await runChecks({ ...charts, ...all });
  }

  function edit(slot: string, field: string, value: any) {
    setCharts(p => {
      const next = { ...p[slot], [field]: value };
      // a new price or new swings means any earlier "candle closed" tick no longer applies
      if (field === "lastPrice" || field === "swings") next.confirmedBreak = false;
      return { ...p, [slot]: withEngine(next) };
    });
  }

  async function analyze() {
    setBusy("Analysing..."); setError("");
    try {
      const clean = Object.fromEntries(Object.entries(charts).filter(([, v]: any) => !v.error && !v.loading));
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ charts: clean, account, mode: breakMode }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Analysis failed");
      }
      setResult(await res.json());
    } catch (e) { setError(String(e)); }
    setBusy("");
  }

  const fileCount = Object.keys(files).length;
  const pending = Object.keys(files).filter(s => !charts[s] || charts[s].error);
  const failed = Object.keys(charts).filter(s => charts[s]?.error);

  return (
    <main className="mx-auto w-full max-w-5xl space-y-8 px-4 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-6 sm:px-6 sm:pt-10">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">ChartBrief</h1>
          <p className="text-sm opacity-70">Upload, confirm, analyse, size the trade.</p>
        </div>
        <Link href="/journal" className="rounded-lg border border-neutral-500/40 px-4 py-2 text-sm font-medium">
          Journal →
        </Link>
      </header>

      {/* 1. UPLOAD */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold">1. Upload charts</h2>
          <span className="text-sm opacity-70">{fileCount} of 15 added</span>
        </div>

        <label
          onDragOver={e => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={e => { e.preventDefault(); setDrag(false); addFiles(Array.from(e.dataTransfer.files)); }}
          className={`flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center ${drag ? "border-blue-500 bg-blue-500/10" : "border-neutral-500/50 hover:bg-neutral-500/10"}`}>
          <span className="font-semibold">Drop all your charts here, or tap to choose several</span>
          <span className="text-xs opacity-70">
            Files named like XAUUSD_4H.png sort themselves. Anything else, you pick the label.
          </span>
          <input type="file" accept="image/*" multiple hidden
            onChange={e => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = "";
              addFiles(picked);
            }} />
        </label>

        {loose.length > 0 && (
          <div className={`${card} space-y-3`}>
            <h3 className="font-semibold">Label these charts</h3>
            <p className="text-xs opacity-70">I couldn't tell the instrument or timeframe from these file names.</p>
            {loose.map(x => (
              <div key={x.id} className="flex flex-wrap items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={x.preview} alt="" className="h-16 w-24 rounded border border-neutral-500/30 object-cover" />
                <span className="min-w-0 flex-1 basis-32 truncate text-sm">{x.file.name}</span>
                <select className={`${input} sm:w-36`} value={x.instr}
                  onChange={e => setLooseField(x.id, "instr", e.target.value)}>
                  <option value="">Instrument</option>
                  {SLOTS.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <select className={`${input} sm:w-28`} value={x.tf}
                  onChange={e => setLooseField(x.id, "tf", e.target.value)}>
                  <option value="">Timeframe</option>
                  {TFS.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
                <button type="button" onClick={() => setLoose(l => l.filter(y => y.id !== x.id))}
                  className="min-h-11 rounded-lg border border-neutral-500/40 px-3 text-sm">
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}

        <div className={`${card} space-y-3`}>
          {SLOTS.map(s => (
            <div key={s} className="grid gap-2 sm:grid-cols-[96px_1fr] sm:items-center">
              <div className="text-sm font-semibold">{s}</div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {TFS.map(t => {
                  const key = `${s}_${t}`;
                  const has = !!files[key];
                  return (
                    <label key={key}
                      className={`relative flex min-h-12 cursor-pointer flex-col items-center justify-center rounded-lg border px-1 py-2 text-center text-xs sm:text-sm ${has
                        ? "border-green-500 bg-green-500/15 text-green-500"
                        : "border-dashed border-neutral-500/50 hover:bg-neutral-500/10"}`}>
                      <span className="font-semibold">{t}</span>
                      <span className="opacity-80">{has ? "✓ added" : "Choose"}</span>
                      {has && (
                        <button type="button" aria-label={`Remove ${key}`}
                          onClick={e => { e.preventDefault(); e.stopPropagation(); removeSlot(key); }}
                          className="absolute right-1 top-1 h-6 w-6 rounded-full text-base leading-none opacity-70 hover:opacity-100">
                          ×
                        </button>
                      )}
                      <input type="file" accept="image/*" hidden
                        onChange={e => onPick(key, e.target.files?.[0])} />
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <button onClick={() => extract()} disabled={!pending.length || !!busy}
          className={`${btnPrimary} bg-neutral-800 dark:bg-neutral-700`}>
          {pending.length === 0 && fileCount > 0 ? "All charts read" : `Read charts${pending.length ? ` (${pending.length})` : ""}`}
        </button>
        <p className="text-xs opacity-60">Crop out your MT5 balance and positions before uploading.</p>
      </section>

      {/* 2. CONFIRM */}
      {Object.keys(charts).length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">2. Confirm what the AI read</h2>
          {failed.length > 0 && !busy && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-500/10 px-4 py-3 text-sm text-amber-500">
              <span>{failed.length} chart{failed.length > 1 ? "s" : ""} could not be read and will be left out of the analysis.</span>
              <button onClick={() => extract(failed)}
                className="min-h-11 rounded-lg border border-amber-500/50 px-4 font-medium">
                Retry failed ({failed.length})
              </button>
            </div>
          )}

          {checks.length > 0 && (
            <div className="space-y-2">
              {checks.map((c: any, i: number) => (
                <div key={i} className={`rounded-lg px-4 py-3 text-sm ${c.status === "ok" ? "bg-green-500/10 text-green-500"
                  : c.status === "warn" ? "bg-amber-500/10 text-amber-500"
                    : c.status === "bad" ? "bg-red-500/10 text-red-500"
                      : "bg-neutral-500/10 opacity-80"}`}>
                  <span className="font-semibold">{c.instrument} check: </span>{c.message}
                </div>
              ))}
            </div>
          )}
          {(charts.US10Y_4H || charts.US10Y_1H || charts.US10Y_1D) && (
            <button onClick={() => runChecks(charts)}
              className="min-h-11 rounded-lg border border-neutral-500/40 px-4 text-sm font-medium">
              Re-check yield against FRED
            </button>
          )}

          <div className={`${card} flex flex-wrap items-center justify-between gap-3`}>
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-sm font-semibold">A break counts when…</p>
              <p className="text-xs opacity-70">
                {breakMode === "close"
                  ? "a candle closes beyond the level. A wick that closes back inside is treated as a sweep."
                  : "price trades beyond the level, even by a wick."}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-neutral-500/40 p-1 text-sm">
              {(["close", "wick"] as const).map(m => (
                <button key={m} type="button"
                  onClick={() => { setBreakMode(m); try { localStorage.setItem("breakMode", m); } catch { } }}
                  className={`min-h-11 rounded-md px-4 font-medium ${breakMode === m ? "bg-blue-600 text-white" : ""}`}>
                  {m === "close" ? "Candle close" : "Wick"}
                </button>
              ))}
            </div>
          </div>
          {["XAUUSD", "US30", "BRENT"]
            .filter(i => TFS.some(t => { const c = charts[`${i}_${t}`]; return c && !c.error && !c.loading; }))
            .map(i => <TopDown key={i} inst={i} charts={charts} mode={breakMode} />)}

          <div className="grid gap-3 lg:grid-cols-2">
            {Object.entries(charts).map(([slot, c]: any) => (
              <div key={slot} className={card}>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="font-semibold">{slot.replace("_", " ")}</span>
                  {c.confidence && (
                    <span className={`rounded-full px-2 py-0.5 text-xs ${c.confidence === "low" ? "bg-red-500/15 text-red-500" : "bg-neutral-500/20 opacity-80"}`}>
                      {c.confidence} confidence
                    </span>
                  )}
                </div>
                {labelMismatch(slot, c) && (
                  <p className="mb-2 text-xs text-amber-500">{labelMismatch(slot, c)}</p>
                )}

                {c.loading ? (
                  <p className="flex items-center gap-2 text-sm opacity-80"><Spinner /> Reading...</p>
                ) : c.error ? (
                  <div className="space-y-2">
                    <p className="text-sm text-red-500">{friendly(c.error)}</p>
                    <button onClick={() => extract([slot])} disabled={!!busy}
                      className="min-h-11 rounded-lg border border-neutral-500/40 px-4 text-sm font-medium disabled:opacity-40">
                      Retry this chart
                    </button>
                    <details className="text-xs opacity-60">
                      <summary>Details</summary>
                      <p className="mt-1 break-words">{c.error}</p>
                    </details>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {previews[slot] && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={previews[slot]} alt={`${slot} chart`}
                        className="max-h-44 w-full rounded-lg border border-neutral-500/30 object-contain" />
                    )}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="sm:col-span-2">
                        <span className={lbl}>Last price</span>
                        <input className={input} type="number" step="any" inputMode="decimal"
                          value={c.lastPrice ?? ""}
                          onChange={e => edit(slot, "lastPrice", parseFloat(e.target.value))} />
                      </label>
                      <label className="sm:col-span-2">
                        <span className={lbl}>Swings, oldest to newest (H = high, L = low)</span>
                        <input className={input} defaultValue={swingsToText(c.swings ?? [])}
                          placeholder="H4695 L4281 H4510 ..."
                          onBlur={e => edit(slot, "swings", parseSwings(e.target.value))} />
                      </label>
                      <label className="sm:col-span-2">
                        <span className={lbl}>Zones (FVG or OB)</span>
                        <input className={input} defaultValue={zonesToText(c.zones ?? [])}
                          placeholder="FVG 4465-4560; OB 4104-4154"
                          onBlur={e => edit(slot, "zones", parseZones(e.target.value))} />
                      </label>
                    </div>
                    <StructureReadout c={c} mode={breakMode} />
                    {breakMode === "close" && liveBreak(c) && (
                      <label className="flex items-start gap-3 rounded-lg border border-amber-500/40 p-3 text-sm">
                        <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0"
                          checked={!!c.confirmedBreak}
                          onChange={e => edit(slot, "confirmedBreak", e.target.checked)} />
                        <span>A candle has <b>closed</b> beyond {liveBreak(c)!.level} on this timeframe (I checked the chart)</span>
                      </label>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="text-xs opacity-60">Use a dot for decimals in the level boxes (51465.5). Commas separate levels.</p>

          {/* 3. ACCOUNT + ANALYSE */}
          <div className={`${card} space-y-3`}>
            <h3 className="font-semibold">3. Your trade size</h3>
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 sm:grid-cols-4">
              <label>
                <span className={lbl}>Balance (R)</span>
                <input className={input} type="number" step="any" inputMode="decimal" value={account.balance}
                  onChange={e => setAccount({ ...account, balance: +e.target.value })} />
              </label>
              <label>
                <span className={lbl}>Lot size</span>
                <input className={input} type="number" step="0.01" min="0.01" inputMode="decimal" value={account.lots}
                  onChange={e => setAccount({ ...account, lots: +e.target.value })} />
              </label>
              <label>
                <span className={lbl}>USD/ZAR rate</span>
                <input className={input} type="number" step="0.01" inputMode="decimal" value={account.usdZar}
                  onChange={e => setAccount({ ...account, usdZar: +e.target.value })} />
              </label>
              <label>
                <span className={lbl}>Max risk per trade (%)</span>
                <input className={input} type="number" step="0.5" inputMode="decimal" value={account.maxRiskPct}
                  onChange={e => setAccount({ ...account, maxRiskPct: +e.target.value })} />
              </label>
            </div>
            <button onClick={analyze} disabled={!!busy || Object.values(charts).some((c: any) => c.loading)} className={`${btnPrimary} bg-blue-600`}>
              Analyse
            </button>
          </div>
        </section>
      )}

      {busy && (
        <div className="flex items-center gap-2 rounded-lg bg-neutral-500/10 px-4 py-3 text-sm">
          <Spinner /> {busy}
        </div>
      )}
      {error && (
        <div role="alert" className="whitespace-pre-wrap break-words rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-500">
          {error}
        </div>
      )}

      {/* 4. BRIEF */}
      {result && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Brief</h2>

          <div className={`${card} space-y-3`}>
            <span className={`inline-block rounded-full px-3 py-1 text-sm font-semibold ${biasStyle[result.brief.bias.overall]}`}>
              {result.brief.bias.overall}
            </span>
            <p className="text-sm leading-relaxed sm:text-base">{result.brief.bias.summary}</p>

            <div className="flex flex-wrap gap-2">
              {Object.entries(result.brief.bias.perInstrument || {}).map(([k, v]: any) => (
                <span key={k} className={`rounded-full px-2.5 py-1 text-xs font-medium ${biasStyle[v]}`}>
                  {k}: {v}
                </span>
              ))}
            </div>

            <ul className="ml-5 list-disc space-y-1 text-sm">
              {result.brief.newsDrivers.map((d: string, i: number) => <li key={i}>{d}</li>)}
            </ul>
          </div>

          {result.brief.dayPlan?.length > 0 && (
            <div className={`${card} space-y-2`}>
              <h3 className="font-semibold">Today's plan</h3>
              {result.brief.dayPlan.map((d: any, i: number) => (
                <p key={i} className="text-sm"><span className="font-semibold">{d.instrument}:</span> <span className="opacity-80">{d.view}</span></p>
              ))}
            </div>
          )}

          {result.drivers && (
            <div className={`${card} space-y-2`}>
              <h3 className="font-semibold">Economic drivers</h3>
              {result.drivers.rows.map((r: any) => (
                <p key={r.id} className="text-sm">
                  <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-semibold ${r.dir === "up" ? "bg-green-500/15 text-green-500" : r.dir === "down" ? "bg-red-500/15 text-red-500" : "bg-neutral-500/20"}`}>{r.dir}</span>
                  <span className="font-medium">{r.name}:</span> <span className="opacity-80">{r.text}</span>
                </p>
              ))}
              {Object.entries(result.drivers.tilt).map(([k, t]: any) => (
                <p key={k} className="text-sm"><span className="font-semibold">{k}:</span> <span className="opacity-80">{t.text}</span></p>
              ))}
              {result.drivers.releases?.length > 0 && (
                <ul className="ml-5 list-disc text-sm opacity-80">
                  {result.drivers.releases.map((r: string, i: number) => <li key={i}>{r}</li>)}
                </ul>
              )}
              {result.drivers.error && <p className="text-xs text-amber-500">Some data was unavailable: {result.drivers.error}</p>}
              <p className="text-xs opacity-60">Actual vs previous only. Markets react to the surprise against consensus, which is not available here.</p>
            </div>
          )}

          {result.playbooks?.length > 0 && (
            <div className={`${card} space-y-2`}>
              <h3 className="font-semibold">Where each instrument is in the cycle</h3>
              {result.playbooks.map((p: any) => (
                <div key={p.instrument} className="text-sm">
                  <span className="font-semibold">{p.instrument}: {phaseLabel[p.phase]}.</span>{" "}
                  <span className="opacity-80">{p.phaseText}</span>
                </div>
              ))}
            </div>
          )}

          {result.calendar && (
            <div className={`${card} space-y-2`}>
              <h3 className="font-semibold">Upcoming US events (SAST)</h3>
              {result.calendar.error && (
                <p className="text-sm text-amber-500">{result.calendar.error}</p>
              )}
              {result.calendar.events.length === 0 ? (
                <p className="text-sm opacity-70">Nothing major in the next {result.calendar.windowHours ?? 96} hours.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {result.calendar.events.map((e: any, i: number) => (
                    <li key={i} className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${e.impact === "high" ? "bg-red-500/15 text-red-500" : "bg-amber-500/15 text-amber-500"}`}>
                        {e.impact}
                      </span>
                      <span className="font-medium">{e.name}</span>
                      <span className="opacity-70">{e.label} · in {e.hoursAway >= 48 ? `${Math.floor(e.hoursAway / 24)}d ${Math.round(e.hoursAway % 24)}h` : `${e.hoursAway}h`}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs opacity-60">Dates from FRED. Times are the usual release times, so confirm on a live calendar before trading a release.</p>
            </div>
          )}

          {result.brief.noTradeReason && (
            <p className="rounded-lg bg-amber-500/10 px-4 py-3 text-sm text-amber-500">
              No trade: {result.brief.noTradeReason}
            </p>
          )}

          {result.skipped?.length > 0 && (
            <div className="space-y-1 rounded-lg bg-neutral-500/10 px-4 py-3 text-sm">
              <p className="font-semibold">Setups the macro review skipped</p>
              {result.skipped.map((s: any) => (
                <p key={s.id} className="opacity-80">{s.instrument} {s.direction}: {s.reason}</p>
              ))}
            </div>
          )}


          <div className="grid gap-4 md:grid-cols-2">
            {result.sized.map((s: any, i: number) => (
              <div key={i} className={`${card} space-y-3`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-lg font-bold">{s.instrument}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-3 py-1 text-xs font-bold uppercase ${s.direction === "long" ? "bg-green-500/15 text-green-500" : "bg-red-500/15 text-red-500"}`}>
                      {s.direction}
                    </span>
                    {s.kind && (
                      <span className="rounded-full bg-neutral-500/20 px-2.5 py-1 text-xs">
                        {kindLabel(s.kind)} · {s.confidence}
                      </span>
                    )}
                    {s.entryKind && (
                      <span className="rounded-full bg-neutral-500/20 px-2.5 py-1 text-xs">
                        {s.entryKind} · {s.atNow ? "at price now" : "pending"}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center">
                  {[
                    ["Entry", s.entry],
                    ["Stop", s.stop],
                    ["Zone", `${s.zone.low}–${s.zone.high}`],
                  ].map(([k, v]) => (
                    <div key={k as string} className="rounded-lg bg-neutral-500/10 p-2">
                      <div className="text-xs opacity-70">{k}</div>
                      <div className="break-words text-sm font-semibold">{v}</div>
                    </div>
                  ))}
                </div>

                <p className="text-sm"><span className="opacity-70">Targets:</span> {s.targets.join(", ")}</p>
                <p className="text-sm opacity-80">Trigger: {s.trigger}</p>
                <p className="text-sm opacity-80">{s.rationale}</p>

                {s.warnings?.map((w: string, j: number) => (
                  <p key={j} className="text-sm text-amber-500">{w}</p>
                ))}

                {s.risk.valid ? (
                  <div className="space-y-1 border-t border-neutral-500/30 pt-3 text-sm">
                    <p className="font-semibold">
                      {s.risk.lots} lots · Stop {s.risk.stopDistance} pts · Risk R{s.risk.riskAmount} ({s.risk.riskPct}%)
                    </p>
                    {s.risk.rewards.map((r: any, j: number) => (
                      <p key={j} className="text-green-500">
                        Target {r.target}: +R{r.profitZAR} (R:R {r.rr})
                      </p>
                    ))}
                    {s.risk.warnings.map((w: string, j: number) => (
                      <p key={j} className="font-medium text-red-500">{w}</p>
                    ))}
                  </div>
                ) : (
                  <p className="border-t border-neutral-500/30 pt-3 text-sm text-red-500">
                    Rejected: {s.risk.errors.join(" ")}
                  </p>
                )}
              </div>
            ))}
          </div>

          <p className="text-xs opacity-60">{result.disclaimer}</p>
        </section>
      )}
    </main>
  );
}
