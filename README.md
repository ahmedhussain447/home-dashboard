# Home Dashboard

A single-page, auto-updating dashboard for a wall screen or browser tab:

- **Prayer times**: today's times, the next prayer with a live countdown, and the Hijri date. Jumu'ah is shown on Fridays. Calculation method and Asr school are configurable.
- **Weather**: current conditions, the next 12 hours, and a 6-day forecast.
- **Clocks**: a large local clock plus world clocks, with each zone's offset and day or night.
- **Key headlines**: merged BBC World, Al Jazeera and NPR feeds, with a featured story that rotates.
- **Markets ticker**: indices, large-cap stocks, crypto, gold, oil and FX scroll along the bottom with intraday sparklines.

Your location is detected with browser geolocation. If that fails it uses your IP address, and you can also choose a city in ⚙️ Settings. Settings are saved in your browser's localStorage.

## How it works

| Panel | Source | Where it runs |
|---|---|---|
| Prayer times, Hijri date | [Aladhan API](https://aladhan.com/prayer-times-api) | Browser |
| Weather, city search | [Open-Meteo](https://open-meteo.com) | Browser |
| City name from GPS | BigDataCloud reverse geocoding | Browser |
| IP location fallback | GeoJS | Browser |
| Markets | Yahoo Finance chart endpoint | `scripts/fetch-data.mjs` writes `data/markets.json` |
| News | RSS feeds | `scripts/fetch-data.mjs` writes `data/news.json` |

Stock and RSS sources don't allow cross-origin browser requests, so a GitHub Actions workflow fetches them on the server every 15 minutes and redeploys the site to GitHub Pages. The page re-reads the JSON every 5 minutes. None of the sources need an API key.

## Run locally

```bash
node scripts/fetch-data.mjs   # refresh data/*.json (Node 18+)
python3 -m http.server 8080   # then open http://localhost:8080
```

## Customise

- **Stocks and news feeds**: edit `config.json`. Each stock can take an optional `label`, and any Yahoo Finance symbol works, for example `^FTSE`, `BTC-USD` or `GBPUSD=X`.
- **Location, prayer method, units, 12/24h clock and world clocks**: change these in ⚙️ Settings in the page.

## Notes

- GitHub's scheduled workflows can be delayed by several minutes. GitHub also pauses them after 60 days with no repository activity. You can re-enable them from the Actions tab.
- Market prices may be delayed by up to about 15 minutes.
