# Home Dashboard

A single-page, auto-updating dashboard for a wall screen or browser tab:

- **Prayer times**: today's times, the next prayer with a live countdown, and the Hijri date. Asr shows both the standard and Hanafi times. Jumu'ah is shown on Fridays.
- **Live scores (NBA and NFL)**: the Atlanta Falcons and Atlanta Hawks are pinned first. Live games show first and refresh every 30 seconds.
- **Apple Reminders**: overdue, today, next 7 days, later, and no date. This panel appears only when you run the dashboard locally on your Mac.
- **Weather**: current conditions, the next 12 hours, and a 6-day forecast.
- **Clocks**: a large local clock plus Makkah, Atlanta, New York, Austin and Islamabad, with each one's offset and day or night.
- **Verse of the day**: an ayah in Uthmani Arabic with the Saheeh International translation, linked to quran.com. It changes daily and goes through the whole Quran before repeating.
- **Key headlines**: merged BBC World, Al Jazeera and NPR feeds, with a featured story that rotates.
- **Performance**: a 1W / 1M / 1Y chart that rotates through gold, the S&P 500, Bitcoin and the big tech stocks. Click a chip to stay on one stock, and hover over the chart to see prices.
- **Markets ticker**: indices, large-cap stocks, crypto, gold, oil and FX scroll along the bottom with intraday sparklines.

Your location is detected with browser geolocation. If that fails it uses your IP address, and you can also choose a city in ⚙️ Settings. Settings are saved in your browser's localStorage.

## How it works

| Panel | Source | Where it runs |
|---|---|---|
| Prayer times, Hijri date | [Aladhan API](https://aladhan.com/prayer-times-api) | Browser |
| Weather, city search | [Open-Meteo](https://open-meteo.com) | Browser |
| City name from GPS | BigDataCloud reverse geocoding | Browser |
| IP location fallback | GeoJS | Browser |
| Live scores | ESPN scoreboard API | Browser |
| Pinned team's next game and record | ESPN team API | `scripts/fetch-data.mjs` writes `data/teams.json` |
| Verse of the day | [Al Quran Cloud API](https://alquran.cloud/api) | Browser |
| Performance history | Yahoo Finance chart endpoint | `scripts/fetch-data.mjs` writes `data/history.json` |
| Markets | Yahoo Finance chart endpoint | `scripts/fetch-data.mjs` writes `data/markets.json` |
| News | RSS feeds | `scripts/fetch-data.mjs` writes `data/news.json` |

Stock and RSS sources don't allow cross-origin browser requests, so a GitHub Actions workflow fetches them on the server every 15 minutes and redeploys the site to GitHub Pages. The page re-reads the JSON every 5 minutes. None of the sources need an API key.

## Run locally, with Apple Reminders

```bash
./run-local.sh                # then open http://localhost:8080
```

This script compiles `scripts/export-reminders.swift` the first time it runs. That's a small EventKit tool, and macOS will ask once for permission to read Reminders. The script then serves the dashboard on `localhost` only and, every 5 minutes, refreshes the market, news and team data and re-exports your open reminders to `data/reminders.json`.

### Start automatically at login

```bash
scripts/login-agent.sh install     # starts now and at every login, at http://localhost:8090
scripts/login-agent.sh status
scripts/login-agent.sh uninstall
```

This installs a LaunchAgent (`~/Library/LaunchAgents/local.home-dashboard.plist`) that runs `run-local.sh` and restarts it if it stops. Logs go to `~/Library/Logs/home-dashboard.log`.

**Your reminders never leave your Mac.** `data/reminders.json` is git-ignored, and the deploy workflow copies only the public data files, so the GitHub Pages site never contains reminders. That's why the Reminders panel is hidden there.

## Customise

- **Ticker stocks, performance stocks (`performance`), news feeds and pinned teams**: edit `config.json`. Each stock can take an optional `label`, and any Yahoo Finance symbol works, for example `^FTSE`, `BTC-USD` or `GBPUSD=X`.
- **Location, prayer method, which Asr drives the countdown, units, 12/24h clock and world clocks**: change these in ⚙️ Settings in the page. World clocks take entries like `America/Chicago=Austin`.

## Notes

- GitHub's scheduled workflows can be delayed by several minutes. GitHub also pauses them after 60 days with no repository activity. You can re-enable them from the Actions tab.
- Market prices may be delayed by up to about 15 minutes.

## Background photos

The background is a close-up of Bank of America Plaza's crown. In the day it shows a sunny photo, and after sunset it switches to the tower's lit gold top at night. It switches again at sunrise, using the sunrise and sunset times for your location. Both photos are from Wikimedia Commons, and the page shows the required credit in the bottom-right corner:

- Day: "[Bank of America Plaza, Atlanta, North view 20160717 1](https://commons.wikimedia.org/wiki/File:Bank_of_America_Plaza,_Atlanta,_North_view_20160717_1.jpg)" by DXR, licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Cropped to the crown and resized.
- Night: "[Bank of America Plaza night, Atlanta, GA](https://commons.wikimedia.org/wiki/File:Bank_of_America_Plaza_night,_Atlanta,_GA.jpg)" by Hector Alejandro, licensed under [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/). Cropped to the crown and resized.

To use your own photos, replace `assets/bg-day.jpg` and `assets/bg-night.jpg`, then update the credits in `BACKGROUNDS` in `app.js`.
