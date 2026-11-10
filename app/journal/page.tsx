"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";

const OUTCOMES = [
  { v: "pending", label: "Pending" },
  { v: "no_trigger", label: "Never reached the level" },
  { v: "target_hit", label: "Played out" },
  { v: "stop_hit", label: "Failed" },
  { v: "closed_manual", label: "Partly" },
];

const outcomeStyle: Record<string, string> = {
  pending: "bg-neutral-500/20 opacity-80",
  no_trigger: "bg-neutral-500/20 opacity-80",
  target_hit: "bg-green-500/15 text-green-500",
  stop_hit: "bg-red-500/15 text-red-500",
  closed_manual: "bg-amber-500/15 text-amber-500",
};

const card = "rounded-xl border border-neutral-500/30 bg-neutral-500/5 p-4";
const input =
  "w-full min-h-11 rounded-lg border border-neutral-500/40 bg-transparent px-3 py-2 text-base outline-none focus:border-blue-500";

const callsOf = (i: any) => (i.views ?? []).filter((v: any) => v.action === "buy" || v.action === "sell");
const hasCalls = (i: any) => callsOf(i).length > 0 || i.sized?.length > 0;

export default function Journal() {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  async function load() {
    setLoading(true); setError("");
    try {
      const res = await fetch("/api/journal");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load");
      setItems(data);
    } catch (e) { setError(String(e)); }
    setLoading(false);
  }
  useEffect(() => { load(); }, []);

  async function save(id: string, outcome: string, resultZAR: number | null, note: string) {
    const res = await fetch("/api/journal", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, outcome, resultZAR, note }),
    });
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error || "Save failed"); return; }
    setItems(list => list.map(i => (i._id === id ? { ...i, outcome, resultZAR, note } : i)));
  }

  async function remove(id: string) {
    if (!confirm("Delete this entry permanently?")) return;
    const res = await fetch("/api/journal", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error || "Delete failed"); return; }
    setItems(list => list.filter(i => i._id !== id));
    setOpen(null);
  }

  const stats = useMemo(() => {
    const withSetups = items.filter(i => hasCalls(i));
    const noTrade = items.length - withSetups.length;
    const wins = withSetups.filter(i => i.outcome === "target_hit").length;
    const losses = withSetups.filter(i => i.outcome === "stop_hit").length;
    const resolved = wins + losses;
    const net = withSetups.reduce((sum, i) => sum + (i.resultZAR ?? 0), 0);
    return {
      total: items.length, withSetups: withSetups.length, noTrade, wins, losses,
      winRate: resolved ? Math.round((wins / resolved) * 100) : null,
      net: Math.round(net * 100) / 100,
    };
  }, [items]);

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-4 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-6 sm:px-6 sm:pt-10">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Journal</h1>
          <p className="text-sm opacity-70">Every call, and what price did afterwards.</p>
        </div>
        <Link href="/" className="rounded-lg border border-neutral-500/40 px-4 py-2 text-sm font-medium">
          ← New analysis
        </Link>
      </header>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Analyses", stats.total],
          ["No-trade calls", stats.noTrade],
          ["Win rate", stats.winRate === null ? "–" : `${stats.winRate}%`],
          ["Net result", `R${stats.net}`],
        ].map(([k, v]) => (
          <div key={k as string} className={card}>
            <div className="text-xs opacity-70">{k}</div>
            <div className="text-xl font-bold">{v}</div>
          </div>
        ))}
      </div>
      <p className="text-xs opacity-60">
        Win rate counts only calls marked "Target hit" or "Stop hit". Small samples mean very little, so wait for 30 or more
        resolved calls before reading anything into it.
      </p>

      {error && <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-500">{error}</div>}
      {loading && <p className="text-sm opacity-70">Loading...</p>}
      {!loading && items.length === 0 && <p className="text-sm opacity-70">No saved analyses yet. Run one from the home page.</p>}

      <div className="space-y-3">
        {items.map(i => (
          <Entry key={i._id} item={i} isOpen={open === i._id}
            toggle={() => setOpen(open === i._id ? null : i._id)}
            onSave={save} onDelete={remove} />
        ))}
      </div>
    </main>
  );
}

function Entry({ item, isOpen, toggle, onSave, onDelete }: any) {
  const [outcome, setOutcome] = useState(item.outcome || "pending");
  const [result, setResult] = useState(item.resultZAR ?? "");
  const [note, setNote] = useState(item.note || "");
  const [saved, setSaved] = useState(false);

  const when = new Date(item.createdAt).toLocaleString("en-ZA", {
    timeZone: "Africa/Johannesburg", dateStyle: "medium", timeStyle: "short",
  });
  const hasSetups = hasCalls(item);
  const current = item.outcome || "pending";

  return (
    <div className="rounded-xl border border-neutral-500/30 bg-neutral-500/5">
      <button onClick={toggle} className="flex w-full items-center justify-between gap-3 p-4 text-left">
        <div className="min-w-0">
          <div className="text-sm opacity-70">{when} SAST</div>
          <div className="truncate font-medium">
            {hasSetups
              ? (callsOf(item).length
                ? callsOf(item).map((v: any) => `${v.instrument}: look for ${v.action}s`).join(" · ")
                : item.sized.map((s: any) => `${s.instrument} ${s.direction}`).join(" · "))
              : "No clear call"}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded-full bg-neutral-500/20 px-2.5 py-1 text-xs">{item.brief?.bias?.overall}</span>
          {hasSetups && (
            <span className={`rounded-full px-2.5 py-1 text-xs ${outcomeStyle[current]}`}>
              {OUTCOMES.find(o => o.v === current)?.label}
            </span>
          )}
        </div>
      </button>

      {isOpen && (
        <div className="space-y-4 border-t border-neutral-500/30 p-4 text-sm">
          <p className="leading-relaxed">{item.brief?.bias?.summary}</p>
          {item.brief?.noTradeReason && (
            <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-amber-500">No trade: {item.brief.noTradeReason}</p>
          )}
          {callsOf(item).map((v: any, j: number) => (
            <div key={j} className="rounded-lg bg-neutral-500/10 p-3">
              <div className="font-semibold">{v.instrument}: look for {v.action}s ({v.confidence} confidence)</div>
              <div className="opacity-80">{v.line}</div>
            </div>
          ))}

          {item.sized?.map((s: any, j: number) => (
            <div key={j} className="rounded-lg bg-neutral-500/10 p-3">
              <div className="font-semibold">{s.instrument} {s.direction.toUpperCase()}</div>
              <div>Entry {s.entry} · Stop {s.stop} · Targets {s.targets.join(", ")}</div>
              {s.risk?.valid && (
                <div className="opacity-80">
                  {s.risk.lots} lots · Risk R{s.risk.riskAmount} ({s.risk.riskPct}%)
                </div>
              )}
            </div>
          ))}

          {hasSetups && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {OUTCOMES.map(o => (
                  <button key={o.v} onClick={() => { setOutcome(o.v); setSaved(false); }}
                    className={`min-h-11 rounded-lg border px-2 text-xs font-medium sm:text-sm ${outcome === o.v ? "border-blue-500 bg-blue-500/15" : "border-neutral-500/40"}`}>
                    {o.label}
                  </button>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
                <label>
                  <span className="mb-1 block text-xs font-medium opacity-80">Result (R, minus for a loss)</span>
                  <input className={input} type="number" step="any" inputMode="decimal" value={result}
                    onChange={e => { setResult(e.target.value); setSaved(false); }} />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-medium opacity-80">Note</span>
                  <input className={input} value={note} maxLength={500} placeholder="What did you learn?"
                    onChange={e => { setNote(e.target.value); setSaved(false); }} />
                </label>
              </div>
              <button
                onClick={async () => {
                  const n = parseFloat(String(result));
                  await onSave(item._id, outcome, Number.isFinite(n) ? n : null, note);
                  setSaved(true);
                }}
                className="min-h-11 w-full rounded-lg bg-blue-600 px-5 font-semibold text-white sm:w-auto">
                {saved ? "Saved ✓" : "Save outcome"}
              </button>
            </div>
          )}

          {/* Delete is outside the setup block so "No trade" entries can be removed too */}
          <div className="border-t border-neutral-500/30 pt-3">
            <button onClick={() => onDelete(item._id)}
              className="min-h-11 rounded-lg border border-red-500/40 px-4 text-sm text-red-500">
              Delete entry
            </button>
          </div>
        </div>
      )}
    </div>
  );
}