"use client";
import { useState, useEffect } from "react";
import Link from "next/link";

const SLOTS = ["DXY", "US10Y", "BRENT", "XAUUSD", "US30"];
const TFS = ["1D", "4H", "1H"];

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

function Spinner() {
  return (
    <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
  );
}

export default function Home() {
  const [files, setFiles] = useState<Record<string, File>>({});
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [charts, setCharts] = useState<Record<string, any>>({});
  const [account, setAccount] = useState({ balance: 500, lots: 0.01, usdZar: 16.5 });
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  // Auto-fill the live USD/ZAR rate; you can still edit it
  useEffect(() => {
    fetch("https://open.er-api.com/v6/latest/USD")
      .then(r => r.json())
      .then(d => d?.rates?.ZAR && setAccount(a => ({ ...a, usdZar: Math.round(d.rates.ZAR * 100) / 100 })))
      .catch(() => { });
  }, []);

  async function onPick(slot: string, f?: File) {
    if (!f) return;
    const small = await compress(f);
    setFiles(p => ({ ...p, [slot]: small }));
    setPreviews(p => ({ ...p, [slot]: URL.createObjectURL(small) }));
  }

  async function extract() {
    setBusy("Reading charts..."); setError(""); setResult(null); setCharts({});
    const entries = Object.entries(files);
    const queue = [...entries];
    let done = 0;

    async function worker() {
      while (queue.length) {
        const [slot, file] = queue.shift()!;
        let out: any;
        try {
          const fd = new FormData();
          fd.append(slot, file);
          const res = await fetch("/api/extract", { method: "POST", body: fd });
          const text = await res.text();
          try {
            out = JSON.parse(text)[slot] ?? { error: "No result returned." };
          } catch {
            out = {
              error: /timed out|timeout/i.test(text) || res.status === 504
                ? "Timed out: Google was slow. Click Read charts again."
                : `Server error (${res.status}).`,
            };
          }
        } catch (e) {
          out = { error: String(e) };
        }
        setCharts(p => ({ ...p, [slot]: out }));
        done++;
        setBusy(`Reading charts... ${done} of ${entries.length}`);
      }
    }

    await Promise.all([worker(), worker(), worker()]); // 3 at a time
    setBusy("");
  }

  function edit(slot: string, field: string, value: any) {
    setCharts(p => ({ ...p, [slot]: { ...p[slot], [field]: value } }));
  }

  async function analyze() {
    setBusy("Analysing..."); setError("");
    try {
      const clean = Object.fromEntries(Object.entries(charts).filter(([, v]: any) => !v.error));
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ charts: clean, account }),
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

        <div className={`${card} space-y-3`}>
          {SLOTS.map(s => (
            <div key={s} className="grid gap-2 sm:grid-cols-[96px_1fr] sm:items-center">
              <div className="text-sm font-semibold">{s}</div>
              <div className="grid grid-cols-3 gap-2">
                {TFS.map(t => {
                  const key = `${s}_${t}`;
                  const has = !!files[key];
                  return (
                    <label
                      key={key}
                      className={`flex min-h-12 cursor-pointer flex-col items-center justify-center rounded-lg border px-1 py-2 text-center text-xs sm:text-sm ${has
                        ? "border-green-500 bg-green-500/15 text-green-500"
                        : "border-dashed border-neutral-500/50 hover:bg-neutral-500/10"
                        }`}
                    >
                      <span className="font-semibold">{t}</span>
                      <span className="opacity-80">{has ? "✓ added" : "Choose"}</span>
                      <input type="file" accept="image/*" hidden
                        onChange={e => onPick(key, e.target.files?.[0])} />
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <button onClick={extract} disabled={!fileCount || !!busy}
          className={`${btnPrimary} bg-neutral-800 dark:bg-neutral-700`}>
          Read charts
        </button>
        <p className="text-xs opacity-60">Crop out your MT5 balance and positions before uploading.</p>
      </section>

      {/* 2. CONFIRM */}
      {Object.keys(charts).length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">2. Confirm what the AI read</h2>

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

                {c.error ? (
                  <p className="break-words text-sm text-red-500">{c.error}</p>
                ) : (
                  <div className="space-y-3">
                    {previews[slot] && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={previews[slot]} alt={`${slot} chart`}
                        className="max-h-44 w-full rounded-lg border border-neutral-500/30 object-contain" />
                    )}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label>
                        <span className={lbl}>Last price</span>
                        <input className={input} type="number" step="any" inputMode="decimal"
                          value={c.lastPrice ?? ""}
                          onChange={e => edit(slot, "lastPrice", parseFloat(e.target.value))} />
                      </label>
                      <label>
                        <span className={lbl}>Trend</span>
                        <select className={input} value={c.trend}
                          onChange={e => edit(slot, "trend", e.target.value)}>
                          {["up", "down", "range", "unclear"].map(o => <option key={o}>{o}</option>)}
                        </select>
                      </label>
                      <label>
                        <span className={lbl}>Supports</span>
                        <input className={input} defaultValue={c.supports.join(", ")}
                          placeholder="e.g. 50800, 51200"
                          onBlur={e => edit(slot, "supports", nums(e.target.value))} />
                      </label>
                      <label>
                        <span className={lbl}>Resistances</span>
                        <input className={input} defaultValue={c.resistances.join(", ")}
                          placeholder="e.g. 52400, 53800"
                          onBlur={e => edit(slot, "resistances", nums(e.target.value))} />
                      </label>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="text-xs opacity-60">Use a dot for decimals in the level boxes (51465.5). Commas separate levels.</p>

          {/* 3. ACCOUNT + ANALYSE */}
          <div className={`${card} space-y-3`}>
            <h3 className="font-semibold">3. Your trade size</h3>
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-3">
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
            </div>
            <button onClick={analyze} disabled={!!busy} className={`${btnPrimary} bg-blue-600`}>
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


          <div className="grid gap-4 md:grid-cols-2">
            {result.sized.map((s: any, i: number) => (
              <div key={i} className={`${card} space-y-3`}>
                <div className="flex items-center justify-between">
                  <span className="text-lg font-bold">{s.instrument}</span>
                  <span className={`rounded-full px-3 py-1 text-xs font-bold uppercase ${s.direction === "long" ? "bg-green-500/15 text-green-500" : "bg-red-500/15 text-red-500"}`}>
                    {s.direction}
                  </span>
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