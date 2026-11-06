import Parser from "rss-parser";
import { MongoClient } from "mongodb";

// VERIFY each URL works before relying on it; feeds change.
const FEEDS: Record<string, string> = {
  Fed: "https://www.federalreserve.gov/feeds/press_all.xml",
  BBCWorld: "https://feeds.bbci.co.uk/news/world/rss.xml",
  AlJazeera: "https://www.aljazeera.com/xml/rss/all.xml",
  CNBC: "https://www.cnbc.com/id/100003114/device/rss/rss.html",
  MarketWatch: "https://feeds.content.dowjones.io/public/rss/mw_topstories",
  MarketPulse: "https://feeds.content.dowjones.io/public/rss/mw_marketpulse",
  OilPrice: "https://oilprice.com/rss/main",
};

const TAGS: Record<string, string[]> = {
  "Fed/rates": ["fed", "rate", "powell", "fomc", "hike", "cut"],
  "Inflation": ["cpi", "inflation", "pce", "ppi"],
  "Oil/Mideast": ["oil", "opec", "iran", "hormuz", "crude", "israel"],
  "Russia": ["russia", "ukraine", "putin"],
  "Trump policy": ["trump", "tariff", "white house"],
  "Dollar/yields": ["dollar", "yield", "treasury", "dxy"],
  "Gold": ["gold", "bullion"],
};
const IMPACT = ["strike", "hike", "ceasefire", "cpi", "war", "default", "tariff", "emergency", "surge", "plunge"];

const tag = (t: string) => Object.entries(TAGS).filter(([, w]) => w.some(k => t.includes(k))).map(([k]) => k);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();

async function main() {
  const parser = new Parser({
    timeout: 10000,
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36" },
  });
  const items: any[] = [];
  for (const [source, url] of Object.entries(FEEDS)) {
    try {
      const feed = await parser.parseURL(url);
      for (const it of feed.items.slice(0, 30)) {
        if (!it.title || !it.link) continue;
        items.push({ source, title: it.title, url: it.link, published: new Date(it.isoDate || Date.now()) });
      }
    } catch (e) { console.warn(`Feed failed: ${source}`, String(e)); }
  }

  // Finnhub general news (free key)
  if (process.env.FINNHUB_KEY) {
    try {
      const r = await fetch(`https://finnhub.io/api/v1/news?category=general&token=${process.env.FINNHUB_KEY}`);
      for (const n of (await r.json()).slice(0, 40))
        items.push({ source: "Finnhub:" + n.source, title: n.headline, url: n.url, published: new Date(n.datetime * 1000) });
    } catch (e) { console.warn("Finnhub failed", String(e)); }
  }

  // Dedupe by URL then by normalised title; count distinct sources per title
  const byTitle = new Map<string, any>();
  for (const it of items) {
    const key = norm(it.title).slice(0, 60);
    const ex = byTitle.get(key);
    if (ex) ex.sources.add(it.source); else byTitle.set(key, { ...it, sources: new Set([it.source]) });
  }

  const now = Date.now();
  const docs = [...byTitle.values()].map(it => {
    const t = it.title.toLowerCase();
    const ageH = (now - it.published.getTime()) / 36e5;
    const recency = Math.max(0.1, 1 - ageH / 24);
    const impact = 1 + IMPACT.filter(w => t.includes(w)).length * 0.5;
    return {
      source: [...it.sources][0], title: it.title, url: it.url, published: it.published,
      tags: tag(t), score: it.sources.size * recency * impact, ingestedAt: new Date()
    };
  }).filter(d => d.tags.length);

  const client = new MongoClient(process.env.MONGODB_URI!);
  await client.connect();
  const col = client.db("chartbrief").collection("news");
  await col.createIndex({ url: 1 }, { unique: true });
  await col.createIndex({ ingestedAt: 1 }, { expireAfterSeconds: 60 * 60 * 48 }); // auto-delete after 48h
  for (const d of docs) await col.updateOne({ url: d.url }, { $set: d }, { upsert: true });
  console.log(`Ingested ${docs.length} tagged headlines`);
  await client.close();
}
main();
