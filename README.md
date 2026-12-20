# ChartBrief

Upload trading chart screenshots, let code read the market structure, then get an AI-written brief that explains how today's economic data fits, without the model ever being allowed to change a price level or a buy/sell call.

**Live demo (no login):** https://chartbrief-delta.vercel.app/demo
**Full app:** private, to protect API costs and personal data. Happy to walk through it on a call.

![ChartBrief demo](docs/demo.png)

## The problem

Discretionary traders mark swing highs and lows on charts across several timeframes, then try to reconcile that structure with the day's economic releases. It is slow, and it is easy to talk yourself into a trade. ChartBrief does the reading and the cross-checking, and keeps the trader's own structure as the source of truth.

## How it works

1. **Read the charts.** A vision model extracts the symbol, timeframe, last price and the trader's marked swings from each screenshot. Images are compressed in the browser before upload, and file names like `XAUUSD_4H.png` sort themselves into the right slot.
2. **Compute the structure.** Plain TypeScript (`lib/structure.ts`) labels swings (HH, HL, LH, LL), decides the trend per timeframe, and produces the bias, confidence, entry levels, targets and the level where the idea breaks. A toggle switches break detection between candle close and wick.
3. **Check against the world.** Extracted prices are cross-checked against independent data, and economic drivers, recent releases and the US event calendar are added to each view.
4. **Write the brief.** A language model receives the computed views as fixed input and writes the summary and day plan.
5. **Keep a journal.** Each analysis is saved to MongoDB so outcomes can be recorded and reviewed later.

## Design decisions worth a look

- **The model explains; code decides.** Every price level, bias and buy/sell call is computed deterministically and passed to the model as read-only input. The system prompt forbids changing them.
- **Validated AI output.** Model responses are parsed with Zod schemas. If a response is malformed, the app falls back to a code-generated summary and shows a note. The structure, drivers and calendar are unaffected.
- **Human in the loop.** Extracted prices and swings are editable before analysis, mismatched chart labels are flagged, and a "candle closed" confirmation is required before a break counts in close mode.
- **Resilient extraction.** Charts are read in parallel with a small worker pool, with automatic retries and friendly error messages for quota and timeout failures.
- **Defence in depth for access control.** `proxy.ts` protects the app with Basic Auth and exposes only the static `/demo` route. Every sensitive API route also calls `requireAuth` itself, and fails closed in production if credentials are not configured.

## Tech stack

Next.js (App Router), React 19, TypeScript, Tailwind CSS, Zod, MongoDB, Luxon, RSS ingestion for news context, vision and language models via a shared `lib/llm.ts`, deployed on Vercel.

## Project structure

```
app/
  page.tsx            dashboard: upload, check structure, analyse
  demo/page.tsx       public, read-only demo using static sample data
  journal/            saved analyses and outcome tracking
  api/                extract, crosscheck, analyze, journal (all authenticated)
lib/
  structure.ts        swing labelling, trend, bias, targets, invalidation
  drivers.ts          economic drivers and latest releases
  calendar.ts         upcoming US events
  crosscheck.ts       independent data checks
  llm.ts, schemas.ts  model calls and Zod validation
  auth.ts             server-side route protection
jobs/ingest-news.ts   news ingestion
```

## Running locally

```bash
npm install
cp .env.example .env   # fill in the values below
npm run dev
```

On Windows, if Turbopack reports missing native bindings, run `npx next dev --webpack`.

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | Journal and news storage |
| `GEMINI_API_KEY` | Chart extraction and written brief |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS` | Primary model and fallbacks used by `lib/llm.ts` |
| `FRED_API_KEY` | Economic data and release calendar |
| `APP_USER`, `APP_PASSWORD` | Basic Auth for the full app. Leave unset in local dev. Required in production. |

## Disclaimer

ChartBrief is a personal learning and portfolio project. Sample data on the demo is illustrative. Nothing here is financial advice.