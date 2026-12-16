#!/usr/bin/env node
// Fetches market quotes and news headlines server-side (no CORS limits, no API keys)
// and writes them to data/markets.json and data/news.json for the dashboard to read.
// Usage: node scripts/fetch-data.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
const UA = 'Mozilla/5.0 (compatible; home-dashboard/1.0)';

async function get(url, type = 'json') {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return type === 'json' ? res.json() : res.text();
}

async function fetchQuote({ symbol, label }) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=15m`;
  const data = await get(url);
  const r = data?.chart?.result?.[0];
  if (!r) throw new Error(`No data for ${symbol}`);
  const m = r.meta;
  const price = m.regularMarketPrice;
  const prev = m.chartPreviousClose ?? m.previousClose;
  const change = prev ? price - prev : 0;
  const spark = (r.indicators?.quote?.[0]?.close ?? []).filter((v) => typeof v === 'number');
  return {
    symbol,
    name: label || (m.instrumentType === 'EQUITY' ? symbol : m.shortName) || symbol,
    price,
    change,
    changePercent: prev ? (change / prev) * 100 : 0,
    currency: m.currency,
    marketTime: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
    spark: spark.map((v) => +v.toFixed(4)),
  };
}

const decode = (s = '') =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .trim();

const tag = (xml, name) => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'))?.[1];

async function fetchFeed({ name, url }) {
  const xml = await get(url, 'text');
  const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  return items.map((item) => {
    const image =
      item.match(/<media:thumbnail[^>]*url="([^"]+)"/i)?.[1] ||
      item.match(/<media:content[^>]*url="([^"]+)"/i)?.[1] ||
      item.match(/<enclosure[^>]*url="([^"]+)"[^>]*type="image/i)?.[1] ||
      null;
    const pub = tag(item, 'pubDate');
    return {
      title: decode(tag(item, 'title')),
      summary: decode(tag(item, 'description')).slice(0, 280),
      link: decode(tag(item, 'link')),
      published: pub ? new Date(decode(pub)).toISOString() : null,
      source: name,
      image: image ? decode(image) : null,
    };
  }).filter((i) => i.title && i.link);
}

async function settle(tasks, label) {
  const results = await Promise.allSettled(tasks);
  results.forEach((r) => r.status === 'rejected' && console.warn(`[${label}] ${r.reason.message}`));
  return results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}

await mkdir(join(root, 'data'), { recursive: true });
const updated = new Date().toISOString();

const quotes = await settle(config.stocks.map(fetchQuote), 'stocks');
await writeFile(join(root, 'data/markets.json'), JSON.stringify({ updated, quotes }, null, 1));
console.log(`markets: ${quotes.length}/${config.stocks.length} symbols`);

const feeds = await settle(config.news.map(fetchFeed), 'news');
const seen = new Set();
const items = feeds
  .flat()
  .filter((i) => (seen.has(i.title) ? false : seen.add(i.title)))
  .sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''))
  .slice(0, config.newsLimit ?? 30);
await writeFile(join(root, 'data/news.json'), JSON.stringify({ updated, items }, null, 1));
console.log(`news: ${items.length} headlines from ${feeds.length}/${config.news.length} feeds`);

// Pinned teams: next (or most recent) game + record. ESPN's team endpoint blocks browser requests,
// so it is fetched here; live scores are fetched directly by the browser from the scoreboard.
const teamResults = await settle((config.pinnedTeams ?? []).map(async (t) => {
  const team = (await get(`https://site.api.espn.com/apis/site/v2/sports/${t.sport}/${t.league}/teams/${t.team}`)).team;
  return [`${t.league}:${t.team}`, { record: team.record?.items?.[0]?.summary ?? null, nextEvent: team.nextEvent?.[0] ?? null }];
}), 'teams');
await writeFile(join(root, 'data/teams.json'), JSON.stringify({ updated, teams: Object.fromEntries(teamResults) }));
console.log(`teams: ${teamResults.length}/${(config.pinnedTeams ?? []).length}`);

if (!quotes.length && !items.length) process.exit(1);
