"use client";

import { useState } from "react";

const GITHUB_URL = "https://github.com/andile593/chartbrief";

type Mode = "close" | "wick";
type Level = { price: number; tfs: string[] };

// Same tokens as the dashboard (app/page.tsx)
const card = "rounded-xl border border-neutral-500/30 bg-neutral-500/5 p-4";
const lbl = "mb-1 block text-sm font-medium opacity-80";
const green = "bg-green-500/15 text-green-500";
const red = "bg-red-500/15 text-red-500";
const amber = "bg-amber-500/15 text-amber-500";
const neutral = "bg-neutral-500/20 opacity-80";

const SWINGS = [
  { type: "L", price: 2612.0 },
  { type: "H", price: 2641.5 },
  { type: "L", price: 2626.8 },
  { type: "H", price: 2658.2 },
  { type: "L", price: 2637.4 },
] as const;
const LAST = 2648.4;

const VIEWS: Record<Mode, {
  action: "buy" | "wait"; headline: string; confidence: string; statusText: string;
  from: Level[]; targets: Level[]; invalidationText: string; cautions: string[];
  tfs: { tf: string; trend: "up" | "down" | "unclear" }[];
}> = {
  close: {
    action: "buy", headline: "Look to buy", confidence: "Medium",
    statusText: "Price closed above the 2641.5 high, then held a higher low at 2637.4. Bullish structure is intact on the 1H and 4H.",
    from: [{ price: 2637.4, tfs: ["1H", "4H"] }, { price: 2641.5, tfs: ["1H"] }],
    targets: [{ price: 2658.2, tfs: ["1H"] }, { price: 2671.0, tfs: ["4H"] }],
    invalidationText: "The bullish bias breaks on a close below 2626.8.",
    cautions: ["US Core PCE is due in 21h. Spreads and price can jump."],
    tfs: [{ tf: "1D", trend: "up" }, { tf: "4H", trend: "up" }, { tf: "1H", trend: "up" }],
  },
  wick: {
    action: "wait", headline: "Wait", confidence: "Low",
    statusText: "A wick traded below 2626.8 before price closed back above it. Wick mode counts that as a break, so the bullish call is on hold.",
    from: [], targets: [],
    invalidationText: "Structure resets with a close above 2658.2.",
    cautions: ["US Core PCE is due in 21h. Stand aside until it is out."],
    tfs: [{ tf: "1D", trend: "up" }, { tf: "4H", trend: "up" }, { tf: "1H", trend: "unclear" }],
  },
};

const DRIVERS = [
  { name: "US 10-year yield", text: "Down 6 bp over 5 days", dir: "down" },
  { name: "Dollar index", text: "Softer, below its 20-day average", dir: "down" },
  { name: "Latest jobs report", text: "Actual below previous", dir: "down" },
];

const STAGES = [
  ["Read the charts", "A vision model reads each screenshot: symbol, timeframe, last price and the swing highs and lows the trader marked. Images are compressed in the browser first."],
  ["Compute the structure", "Plain TypeScript decides bias, confidence, entry zone, targets and the level where the idea breaks. This step is deterministic and testable."],
  ["Check against the world", "Extracted prices are cross-checked against independent data. Economic drivers and the release calendar are added to the view."],
  ["Write the brief", "A language model explains how structure and economics fit or conflict. It may never change a level, a bias or a buy/sell call."],
];

const STACK = ["Next.js App Router", "React 19", "TypeScript", "Tailwind CSS", "Zod validation", "MongoDB", "Vision and language models", "Vercel"];

function LevelChips({ levels }: { levels: Level[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {levels.map((l) => (
        <span key={l.price} className="rounded-full bg-neutral-500/20 px-2.5 py-1 text-xs font-medium">
          {l.price} <span className="opacity-60">{l.tfs.join("/")}</span>
        </span>
      ))}
    </div>
  );
}

function StructureChart({ breaksAt }: { breaksAt: number }) {
  const W = 640, H = 270, pad = { l: 16, r: 92, t: 24, b: 24 };
  const prices = [...SWINGS.map((s) => s.price), LAST, breaksAt];
  const min = Math.min(...prices) - 4, max = Math.max(...prices) + 4;
  const y = (p: number) => pad.t + ((max - p) / (max - min)) * (H - pad.t - pad.b);
  const n = SWINGS.length;
  const x = (i: number) => pad.l + (i / n) * (W - pad.l - pad.r);
  const pts = [...SWINGS.map((s, i) => [x(i), y(s.price)]), [x(n), y(LAST)]];
  const mono = "var(--font-geist-mono)";
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img"
      aria-label="Sample XAUUSD swing structure with higher highs and higher lows">
      <line x1={pad.l} x2={W - pad.r} y1={y(breaksAt)} y2={y(breaksAt)} stroke="#ef4444" strokeDasharray="5 4" />
      <text x={W - pad.r + 6} y={y(breaksAt) + 4} fontSize="11" fill="#ef4444" fontFamily={mono}>breaks {breaksAt}</text>
      <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke="currentColor" strokeOpacity="0.7" strokeWidth="1.5" />
      {SWINGS.map((s, i) => (
        <g key={i}>
          <line x1={x(i)} x2={W - pad.r} y1={y(s.price)} y2={y(s.price)} stroke="currentColor" strokeOpacity="0.25" strokeDasharray="2 4" />
          <circle cx={x(i)} cy={y(s.price)} r="4" fill={s.type === "H" ? "#22c55e" : "currentColor"} />
          <text x={x(i)} y={y(s.price) + (s.type === "H" ? -9 : 17)} fontSize="11" textAnchor="middle" fill="currentColor" fontFamily={mono}>
            {s.type} {s.price}
          </text>
        </g>
      ))}
      <circle cx={x(n)} cy={y(LAST)} r="5" fill="#f59e0b" />
      <text x={x(n) + 9} y={y(LAST) + 4} fontSize="11" fill="currentColor" fontFamily={mono}>{LAST}</text>
    </svg>
  );
}

export default function DemoPage() {
  const [mode, setMode] = useState<Mode>("close");
  const v = VIEWS[mode];
  const pill = v.action === "buy" ? green : neutral;

  return (
    <main className="mx-auto w-full max-w-5xl space-y-8 px-4 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-6 sm:px-6 sm:pt-10">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">ChartBrief</h1>
          <p className="max-w-2xl text-sm opacity-70">
            Upload chart screenshots. Code reads the market structure and decides the call. An AI model
            then explains how today&apos;s economic data fits, and it is not allowed to change a single level.
          </p>
        </div>
        <a href={GITHUB_URL} className="shrink-0 rounded-lg border border-neutral-500/40 px-4 py-2 text-sm font-medium">
          GitHub →
        </a>
      </header>

      <p className="rounded-lg bg-amber-500/10 px-4 py-3 text-sm text-amber-500">
        Public demo with sample data. Nothing on this page is live or financial advice. The full app is private.
      </p>

      {/* Sample analysis */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Sample analysis: XAUUSD</h2>
            <p className="text-sm opacity-70">Switch how a break is detected and watch the call change.</p>
          </div>
          <div role="group" aria-label="Break detection mode" className="grid grid-cols-2 gap-1 rounded-lg border border-neutral-500/40 p-1 text-sm">
            {(["close", "wick"] as const).map((m) => (
              <button key={m} type="button" onClick={() => setMode(m)} aria-pressed={mode === m}
                className={`min-h-11 rounded-md px-4 font-medium ${mode === m ? "bg-blue-600 text-white" : ""}`}>
                {m === "close" ? "Candle close" : "Wick"}
              </button>
            ))}
          </div>
        </div>

        <div className={card}>
          <StructureChart breaksAt={2626.8} />
          <p className="mt-2 text-xs opacity-60">Swings as extracted from the screenshot, oldest first. The amber dot is the last price.</p>
        </div>

        {/* Same layout as the real ViewCard */}
        <div className={`${card} space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold">XAUUSD</h3>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-3 py-1 text-xs font-bold uppercase ${pill}`}>{v.headline}</span>
              <span className="rounded-full bg-neutral-500/20 px-2.5 py-1 text-xs">{v.confidence} confidence</span>
              <span className={`rounded-full px-2.5 py-1 text-xs ${v.action === "buy" ? green : neutral}`}>
                Economic data: {v.action === "buy" ? "supports" : "mixed"}
              </span>
            </div>
          </div>
          <p className="text-sm" aria-live="polite">{v.statusText}</p>
          <div className="flex flex-wrap gap-2 text-xs">
            {v.tfs.map((t) => (
              <span key={t.tf} className={`rounded-full px-2.5 py-1 font-medium ${t.trend === "up" ? green : t.trend === "down" ? red : neutral}`}>
                {t.tf} {t.trend === "up" ? "bullish" : t.trend === "down" ? "bearish" : "unclear"}
              </span>
            ))}
          </div>
          {v.action !== "wait" && (
            <>
              <div><p className={lbl}>Buy levels</p><LevelChips levels={v.from} /></div>
              <div><p className={lbl}>Targets</p><LevelChips levels={v.targets} /></div>
            </>
          )}
          <p className="text-xs opacity-80">{v.invalidationText}</p>
          {v.cautions.map((c) => <p key={c} className="text-sm text-amber-500">{c}</p>)}
        </div>

        <div className={`${card} space-y-2`}>
          <h3 className="font-semibold">Economic drivers</h3>
          {DRIVERS.map((d) => (
            <p key={d.name} className="text-sm">
              <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-semibold ${red}`}>{d.dir}</span>
              <span className="font-medium">{d.name}:</span> <span className="opacity-80">{d.text}</span>
            </p>
          ))}
          <p className="text-sm"><span className="font-semibold">XAUUSD:</span> <span className="opacity-80">Lower yields and a softer dollar lean gold up today.</span></p>
        </div>

        <div className={`${card} space-y-3`}>
          <span className={`inline-block rounded-full px-3 py-1 text-sm font-semibold ${amber}`}>mixed</span>
          <p className="text-xs opacity-60">AI-written brief (sample)</p>
          <p className="text-sm leading-relaxed sm:text-base">
            Gold&apos;s structure favours buying pullbacks into 2637 to 2641, with the first target at 2658.
            Falling yields, a softer dollar and a weaker jobs print all lean the same way. The main risk is
            Core PCE tomorrow: a hot number could push yields up and test the 2626.8 level where this idea breaks.
          </p>
        </div>
      </section>

      {/* How it works */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">How it works</h2>
        <ol className="grid gap-3 md:grid-cols-2">
          {STAGES.map(([title, body], i) => (
            <li key={title} className={card}>
              <h3 className="font-semibold">{i + 1}. {title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed opacity-80">{body}</p>
            </li>
          ))}
        </ol>
        <div className="rounded-xl border border-blue-500/40 bg-blue-500/10 p-4">
          <h3 className="font-semibold">The design decision I&apos;m proudest of</h3>
          <p className="mt-1.5 text-sm leading-relaxed opacity-90">
            Language models are good at explaining and unreliable at arithmetic. So the app computes every
            price level, bias and buy/sell call in code, passes them to the model as fixed input, and
            validates the model&apos;s JSON reply with Zod. If the model fails, the structure, drivers and
            calendar still show.
          </p>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Built with</h2>
        <ul className="flex flex-wrap gap-2 text-sm">
          {STACK.map((t) => <li key={t} className="rounded-full border border-neutral-500/40 px-3 py-1">{t}</li>)}
        </ul>
        <p className="text-xs opacity-60">The full app (live uploads, journal, outcome tracking) is private to protect API costs and personal data. Ask me for a walkthrough.</p>
      </section>
    </main>
  );
}