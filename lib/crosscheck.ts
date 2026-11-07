export type Check = {
  instrument: string;
  status: "ok" | "warn" | "bad" | "unavailable";
  message: string;
};

type Obs = { date: string; value: number };

async function fredSeries(id: string, n = 15): Promise<Obs[]> {
  const key = process.env.FRED_API_KEY;
  if (!key) throw new Error("FRED_API_KEY is not set");
  const url =
    `https://api.stlouisfed.org/fred/series/observations?series_id=${id}` +
    `&api_key=${key}&file_type=json&sort_order=desc&limit=${n}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), next: { revalidate: 1800 } });
  if (!res.ok) throw new Error(`FRED responded ${res.status}`);
  const data = await res.json();
  return (data.observations ?? [])
    .map((o: any) => ({ date: o.date as string, value: parseFloat(o.value) }))
    .filter((o: Obs) => Number.isFinite(o.value)); // FRED uses "." for holidays
}

function pickChart(charts: Record<string, any>, inst: string, order: string[]) {
  for (const tf of order) {
    const c = charts[`${inst}_${tf}`];
    if (c && !c.error && typeof c.lastPrice === "number" && Number.isFinite(c.lastPrice)) return { tf, c };
  }
  return null;
}

export async function crossCheck(charts: Record<string, any>): Promise<Check[]> {
  const out: Check[] = [];

  // ---- US 10-year yield ----
  const found = pickChart(charts, "US10Y", ["4H", "1H", "1D"]);
  if (!found) return out; // no yield chart, nothing to check

  let obs: Obs[];
  try {
    obs = await fredSeries("DGS10");
  } catch (e) {
    return [{ instrument: "US10Y", status: "unavailable", message: `Could not reach FRED (${String(e)}). The yield reading is unchecked.` }];
  }
  if (obs.length < 2)
    return [{ instrument: "US10Y", status: "unavailable", message: "FRED returned no usable yield data." }];

  const latest = obs[0];
  let chartVal = found.c.lastPrice as number;
  let scaleNote = "";
  if (chartVal > 20) { chartVal = chartVal / 10; scaleNote = " The chart value looked like yield x10, so I divided by 10."; }

  const diffBp = Math.round((chartVal - latest.value) * 100);
  const absBp = Math.abs(diffBp);
  const msgBase = `${found.tf} chart reads ${chartVal.toFixed(3)}%, FRED close on ${latest.date} was ${latest.value.toFixed(3)}% (${diffBp >= 0 ? "+" : ""}${diffBp} bp).${scaleNote}`;

  if (absBp <= 10)
    out.push({ instrument: "US10Y", status: "ok", message: `Level is consistent. ${msgBase}` });
  else if (absBp <= 25)
    out.push({ instrument: "US10Y", status: "warn", message: `Level differs a little. ${msgBase} Check the number on your chart. Big moves can explain this.` });
  else
    out.push({ instrument: "US10Y", status: "bad", message: `Level looks wrong. ${msgBase} Re-check the price on your chart and fix it before analysing.` });

  // ---- trend check: chart trend vs last 5 FRED sessions ----
  const trendChart = charts["US10Y_1D"]?.trend ?? charts["US10Y_4H"]?.trend ?? found.c.trend;
  if (obs.length > 5 && (trendChart === "up" || trendChart === "down")) {
    const chg = Math.round((obs[0].value - obs[5].value) * 100);
    const fredDir = chg > 8 ? "up" : chg < -8 ? "down" : "flat";
    if (fredDir !== "flat" && fredDir !== trendChart) {
      out.push({
        instrument: "US10Y",
        status: "warn",
        message: `Your chart trend says ${trendChart}, but yields moved ${chg >= 0 ? "+" : ""}${chg} bp over the last 5 sessions (${fredDir}). Check which timeframe you are reading.`,
      });
    }
  }
  return out;
}