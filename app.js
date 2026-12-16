'use strict';

/* =========================================================================
   Home Dashboard — prayer times, weather, world clocks, news, markets.
   Client-side APIs (CORS-friendly, no keys):
     - Aladhan          prayer times + Hijri date
     - Open-Meteo       weather + city search
     - BigDataCloud     reverse geocoding (city name from GPS)
     - GeoJS            IP-based fallback location
   News + markets come from data/*.json, built by scripts/fetch-data.mjs
   (run on a schedule by GitHub Actions).
   ========================================================================= */

const $ = (id) => document.getElementById(id);
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const LOCALE = navigator.language || 'en-US';
const US_LIKE = /-(US|LR|MM)$/i.test(LOCALE);

// Each entry is "Time/Zone" or "Time/Zone=Label" (the label lets two cities share a zone).
const DEFAULT_ZONES = ['Asia/Riyadh=Makkah', 'America/New_York=Atlanta', 'America/New_York=New York', 'America/Chicago=Austin', 'Asia/Karachi=Islamabad'];
const SETTINGS_VERSION = 2;
const FALLBACK_LOC = { name: 'Makkah', lat: 21.4225, lon: 39.8262, tz: 'Asia/Riyadh' };

// Background photos (Wikimedia Commons; licences require this credit to be shown).
const BACKGROUNDS = {
  day: { credit: 'DXR / CC BY-SA 4.0 (cropped)', url: 'https://commons.wikimedia.org/wiki/File:Bank_of_America_Plaza,_Atlanta,_North_view_20160717_1.jpg' },
  night: { credit: 'Hector Alejandro / CC BY 2.0 (cropped)', url: 'https://commons.wikimedia.org/wiki/File:Bank_of_America_Plaza_night,_Atlanta,_GA.jpg' },
};

const STORE_KEY = 'homeDashboard.settings';
const LASTLOC_KEY = 'homeDashboard.lastLoc';

const store = {
  get(k, fallback) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const defaults = () => ({
  loc: null, // null = auto-detect
  method: 'auto',
  school: '0',
  units: US_LIKE ? 'fahrenheit' : 'celsius',
  h24: !new Intl.DateTimeFormat(LOCALE, { hour: 'numeric' }).resolvedOptions().hour12,
  zones: DEFAULT_ZONES,
});

let settings = { ...defaults(), ...store.get(STORE_KEY, {}) };
if ((settings.v || 1) < SETTINGS_VERSION) { settings.zones = DEFAULT_ZONES; settings.v = SETTINGS_VERSION; store.set(STORE_KEY, settings); }
const state = {
  loc: settings.loc || store.get(LASTLOC_KEY, null),
  tz: null,
  prayers: null, // { dateKey, events: [{name,time,minor}], tomorrowFajr, extra, hijri, method }
  newsItems: [],
  newsIdx: 0,
};

const tz = () => state.tz || state.loc?.tz || BROWSER_TZ;

/* ---------------------------- helpers ---------------------------- */

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtCache = new Map();
function fmt(opts) {
  const key = JSON.stringify(opts);
  if (!fmtCache.has(key)) fmtCache.set(key, new Intl.DateTimeFormat(LOCALE, opts));
  return fmtCache.get(key);
}

function timeStr(date, zone = tz(), withSeconds = false) {
  return fmt({ hour: 'numeric', minute: '2-digit', ...(withSeconds && { second: '2-digit' }), hour12: !settings.h24, timeZone: zone }).format(date);
}

/** "YYYY-MM-DD" for a date in a given zone. */
function dateKey(date, zone = tz()) {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone }).format(date);
}

/** UTC offset in minutes for a zone at a given instant. */
function offsetMinutes(zone, date = new Date()) {
  const part = fmt({ timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(date).find((p) => p.type === 'timeZoneName')?.value || 'GMT';
  const m = part.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0)) : 0;
}

function hourIn(date, zone) {
  return +new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: zone }).format(date) % 24;
}

/** Format a "HH:MM" wall-clock string per the 12/24h setting. */
function hm(str) {
  const [h, m] = str.split(':').map(Number);
  if (settings.h24) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function dur(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

async function getJSON(url, timeout = 12000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

function parseZone(entry) {
  const [zone, label] = entry.split('=').map((s) => s.trim());
  return { zone, label: label || zone.split('/').pop().replace(/_/g, ' ') };
}

/* ---------------------------- location ---------------------------- */

function gps() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('no geolocation'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      reject,
      { timeout: 10000, maximumAge: 30 * 60 * 1000 },
    );
  });
}

async function reverseName(lat, lon) {
  try {
    const r = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`);
    return [r.city || r.locality, r.principalSubdivisionCode?.split('-').pop() || r.countryName].filter(Boolean).join(', ');
  } catch { return `${lat.toFixed(2)}, ${lon.toFixed(2)}`; }
}

async function detectLocation() {
  try {
    const { lat, lon } = await gps();
    return { lat, lon, name: await reverseName(lat, lon), source: 'gps' };
  } catch { /* fall through to IP */ }
  try {
    const r = await getJSON('https://get.geojs.io/v1/ip/geo.json');
    return { lat: +r.latitude, lon: +r.longitude, name: [r.city, r.region].filter(Boolean).join(', '), tz: r.timezone, source: 'ip' };
  } catch { /* fall through */ }
  return { ...FALLBACK_LOC, source: 'default' };
}

async function resolveLocation() {
  if (settings.loc) {
    state.loc = settings.loc;
  } else {
    const prev = state.loc;
    state.loc = await detectLocation();
    if (state.loc.source === 'default' && prev) state.loc = prev; // keep last good fix
    store.set(LASTLOC_KEY, state.loc);
  }
  $('location-name').textContent = state.loc.name;
}

/* ---------------------------- clocks ---------------------------- */

function renderClock(now) {
  const parts = fmt({ hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: !settings.h24, timeZone: tz() }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value || '';
  const hour = settings.h24 ? get('hour').padStart(2, '0') : get('hour');
  $('clock-time').innerHTML = `${hour}:${get('minute')}<span class="sec">${get('second')}</span>${settings.h24 ? '' : `<span class="ampm">${get('dayPeriod')}</span>`}`;
  $('clock-date').textContent = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: tz() }).format(now);
}

function renderWorld(now) {
  const here = tz();
  const hereOff = offsetMinutes(here, now);
  const hereDay = dateKey(now, here);
  const html = settings.zones
    .filter(Boolean)
    .map(parseZone)
    .map(({ zone: z, label }) => {
      let diffTxt = '';
      try {
        const diff = offsetMinutes(z, now) - hereOff;
        const h = diff / 60;
        diffTxt = diff === 0 ? 'Same time' : `${h > 0 ? '+' : ''}${Number.isInteger(h) ? h : h.toFixed(1)}h`;
        const d = dateKey(now, z);
        if (d > hereDay) diffTxt += ' · Tomorrow';
        else if (d < hereDay) diffTxt += ' · Yesterday';
        const hr = hourIn(now, z);
        const ico = hr >= 6 && hr < 18 ? '☀️' : '🌙';
        return `<div class="wc" title="${esc(label)} · ${esc(diffTxt)}"><div><div class="wc-city">${esc(label)}</div><div class="wc-diff">${diffTxt}</div></div>
          <div class="wc-time"><span class="ico">${ico}</span>${esc(timeStr(now, z))}</div></div>`;
      } catch { return ''; } // invalid zone name
    })
    .join('');
  $('world-clocks').innerHTML = html;
}

/* ---------------------------- prayers ---------------------------- */

const PRAYERS = [
  ['Fajr'], ['Sunrise', true], ['Dhuhr'], ['Asr'], ['Maghrib'], ['Isha'],
];

async function fetchTimings(dateDMY, school = settings.school) {
  const { lat, lon } = state.loc;
  const method = settings.method === 'auto' ? '' : `&method=${settings.method}`;
  const r = await getJSON(`https://api.aladhan.com/v1/timings/${dateDMY}?latitude=${lat}&longitude=${lon}&iso8601=true&school=${school}${method}`);
  return r.data;
}

const toDMY = (key) => key.split('-').reverse().join('-');
const parseIso = (s) => new Date(s.replace(/\s*\(.*\)$/, ''));

async function loadPrayers() {
  const now = new Date();
  const todayKey = dateKey(now);
  const [y, m, d] = todayKey.split('-').map(Number);
  const tomorrowKey = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  try {
    const [today, todayHanafi, tomorrow] = await Promise.all([
      fetchTimings(toDMY(todayKey), 0), fetchTimings(toDMY(todayKey), 1), fetchTimings(toDMY(tomorrowKey), 0),
    ]);
    const asrStd = parseIso(today.timings.Asr), asrHanafi = parseIso(todayHanafi.timings.Asr);
    if (!state.tz && today.meta?.timezone) state.tz = today.meta.timezone;
    const t = today.timings;
    const isFriday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz() }).format(now) === 'Fri';
    const h = today.date.hijri;
    state.prayers = {
      dateKey: todayKey,
      events: PRAYERS.map(([name, minor]) => ({
        name: name === 'Dhuhr' && isFriday ? "Jumu'ah" : name,
        time: name === 'Asr' ? (settings.school === '1' ? asrHanafi : asrStd) : parseIso(t[name]),
        minor: !!minor,
        ...(name === 'Asr' && { asr: [asrStd, asrHanafi] }),
      })),
      tomorrowFajr: parseIso(tomorrow.timings.Fajr),
      extra: [['Imsak', t.Imsak], ['Midnight', t.Midnight], ['Last third', t.Lastthird]].map(([n, v]) => [n, parseIso(v)]),
      hijri: `${h.day} ${h.month.en} ${h.year} AH`,
      method: today.meta?.method?.name || '',
    };
    $('clock-hijri').textContent = state.prayers.hijri;
    $('prayer-method').textContent = state.prayers.method.replace(/\s*\(.*\)/, '');
    $('prayer-extra').innerHTML = state.prayers.extra.map(([n, d]) => `<span>${n} <b>${esc(timeStr(d))}</b></span>`).join('');
    renderPrayers(new Date(), true);
  } catch (e) {
    console.error(e);
    $('prayer-list').innerHTML = `<li class="error">Couldn't load prayer times. Retrying shortly…</li>`;
    setTimeout(loadPrayers, 60 * 1000);
  }
}

function renderPrayers(now, full = false) {
  const p = state.prayers;
  if (!p) return;
  const main = p.events.filter((e) => !e.minor);
  let next = main.find((e) => e.time > now);
  let prev = [...main].reverse().find((e) => e.time <= now);
  if (!next) next = { name: 'Fajr', time: p.tomorrowFajr };
  if (!prev) prev = { name: 'Isha', time: new Date(main.at(-1).time.getTime() - 86400000) };

  $('np-name').textContent = `${next.name} · ${timeStr(next.time)}`;
  $('np-countdown').textContent = dur(next.time - now);
  const pct = ((now - prev.time) / (next.time - prev.time)) * 100;
  $('np-fill').style.width = `${Math.min(100, Math.max(0, pct))}%`;

  const sig = `${prev.name}|${next.name}|${p.dateKey}`;
  if (!full && renderPrayers.sig === sig) return;
  renderPrayers.sig = sig;
  $('prayer-list').innerHTML = p.events.map((e) => {
    const cls = [e.minor && 'minor', e === next ? 'next' : e === prev ? 'current' : e.time < now && 'past'].filter(Boolean).join(' ');
    if (e.asr) {
      const [std, han] = e.asr.map((d) => esc(timeStr(d)));
      const [a, b] = settings.school === '1' ? [`<span class="alt">${std}</span>`, han] : [std, `<span class="alt">${han}</span>`];
      return `<li class="${cls}"><span>${e.name}<span class="sub">Standard / Hanafi</span></span><span class="t">${a} / ${b}</span></li>`;
    }
    return `<li class="${cls}"><span>${e.name}</span><span class="t">${esc(timeStr(e.time))}</span></li>`;
  }).join('');
}

/* ---------------------------- weather ---------------------------- */

const WMO = {
  0: ['Clear sky', '☀️', '🌙'], 1: ['Mainly clear', '🌤️', '🌙'], 2: ['Partly cloudy', '⛅', '☁️'], 3: ['Overcast', '☁️', '☁️'],
  45: ['Fog', '🌫️', '🌫️'], 48: ['Freezing fog', '🌫️', '🌫️'],
  51: ['Light drizzle', '🌦️', '🌧️'], 53: ['Drizzle', '🌦️', '🌧️'], 55: ['Heavy drizzle', '🌧️', '🌧️'],
  56: ['Freezing drizzle', '🌧️', '🌧️'], 57: ['Freezing drizzle', '🌧️', '🌧️'],
  61: ['Light rain', '🌦️', '🌧️'], 63: ['Rain', '🌧️', '🌧️'], 65: ['Heavy rain', '🌧️', '🌧️'],
  66: ['Freezing rain', '🌧️', '🌧️'], 67: ['Freezing rain', '🌧️', '🌧️'],
  71: ['Light snow', '🌨️', '🌨️'], 73: ['Snow', '🌨️', '🌨️'], 75: ['Heavy snow', '❄️', '❄️'], 77: ['Snow grains', '🌨️', '🌨️'],
  80: ['Light showers', '🌦️', '🌧️'], 81: ['Showers', '🌧️', '🌧️'], 82: ['Violent showers', '⛈️', '⛈️'],
  85: ['Snow showers', '🌨️', '🌨️'], 86: ['Heavy snow showers', '❄️', '❄️'],
  95: ['Thunderstorm', '⛈️', '⛈️'], 96: ['Thunderstorm, hail', '⛈️', '⛈️'], 99: ['Severe thunderstorm', '⛈️', '⛈️'],
};
const wmo = (code, day = 1) => { const w = WMO[code] || ['—', '🌡️', '🌡️']; return { label: w[0], icon: day ? w[1] : w[2] }; };

async function loadWeather() {
  const { lat, lon } = state.loc;
  const f = settings.units === 'fahrenheit';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
    + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m,precipitation'
    + '&hourly=temperature_2m,weather_code,precipitation_probability,is_day'
    + '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,uv_index_max'
    + `&timezone=auto&forecast_days=7&temperature_unit=${f ? 'fahrenheit' : 'celsius'}&wind_speed_unit=${f ? 'mph' : 'kmh'}`;
  try {
    const w = await getJSON(url);
    state.tz = w.timezone;
    // Sunrise/sunset come as local wall-clock strings; convert them to real instants.
    const toInstant = (s) => new Date(Date.parse(`${s}:00Z`) - w.utc_offset_seconds * 1000);
    state.sun = w.daily.sunrise.map((r, i) => ({ rise: toInstant(r), set: toInstant(w.daily.sunset[i]) }));
    const c = w.current;
    const now = wmo(c.weather_code, c.is_day);
    $('wx-icon').textContent = now.icon;
    $('wx-temp').textContent = `${Math.round(c.temperature_2m)}°`;
    $('wx-desc').textContent = `${now.label} · Feels ${Math.round(c.apparent_temperature)}°`;
    const d = w.daily;
    $('wx-stats').innerHTML = [
      ['High / Low', `${Math.round(d.temperature_2m_max[0])}° / ${Math.round(d.temperature_2m_min[0])}°`],
      ['Humidity', `${c.relative_humidity_2m}%`],
      ['Wind', `${Math.round(c.wind_speed_10m)} ${f ? 'mph' : 'km/h'}`],
      ['Rain chance', `${d.precipitation_probability_max[0] ?? 0}%`],
      ['UV index', `${Math.round(d.uv_index_max[0] ?? 0)}`],
      ['Sunrise', hm(d.sunrise[0].slice(11))],
      ['Sunset', hm(d.sunset[0].slice(11))],
    ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

    const hr = w.hourly;
    const start = Math.max(0, hr.time.findIndex((t) => t >= c.time.slice(0, 13)));
    $('wx-hourly').innerHTML = hr.time.slice(start, start + 12).map((t, i) => {
      const j = start + i, x = wmo(hr.weather_code[j], hr.is_day[j]);
      const h = +t.slice(11, 13);
      const lbl = i === 0 ? 'Now' : settings.h24 ? `${String(h).padStart(2, '0')}` : `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`;
      const pp = hr.precipitation_probability[j];
      return `<div class="hr"><div class="h">${lbl}</div><div class="i">${x.icon}</div><div class="v">${Math.round(hr.temperature_2m[j])}°</div><div class="p">${pp >= 20 ? pp + '%' : ''}</div></div>`;
    }).join('');

    const lo = Math.min(...d.temperature_2m_min), hi = Math.max(...d.temperature_2m_max), span = hi - lo || 1;
    $('wx-daily').innerHTML = d.time.slice(0, 6).map((t, i) => {
      const name = i === 0 ? 'Today' : new Date(`${t}T12:00`).toLocaleDateString(LOCALE, { weekday: 'short' });
      const a = ((d.temperature_2m_min[i] - lo) / span) * 100, b = ((d.temperature_2m_max[i] - lo) / span) * 100;
      return `<div class="day"><span class="d">${name}</span><span>${wmo(d.weather_code[i]).icon}</span>
        <span class="lo">${Math.round(d.temperature_2m_min[i])}°</span>
        <span class="range"><span style="left:${a}%;right:${100 - b}%"></span></span>
        <span class="hi">${Math.round(d.temperature_2m_max[i])}°</span></div>`;
    }).join('');
    $('weather-updated').textContent = `Updated ${timeStr(new Date())}`;
  } catch (e) {
    console.error(e);
    $('wx-desc').innerHTML = `<span class="error">Couldn't load weather.</span>`;
  }
}

/* ---------------------------- news ---------------------------- */

async function loadNews() {
  try {
    const d = await getJSON(`data/news.json?t=${Date.now()}`);
    state.newsItems = d.items || [];
    $('news-updated').textContent = `Updated ${ago(d.updated)}`;
    $('news-list').innerHTML = state.newsItems.map((n, i) => `
      <li data-i="${i}"><a href="${esc(n.link)}" target="_blank" rel="noopener">
        <span class="nt">${esc(n.title)}</span><span class="nm">${esc(n.source)} · ${ago(n.published)}</span>
      </a></li>`).join('');
    if (state.newsIdx >= state.newsItems.length) state.newsIdx = 0;
    showFeature();
  } catch (e) {
    console.error(e);
    $('news-feature').innerHTML = `<span class="error">No headlines yet — run <code>node scripts/fetch-data.mjs</code>.</span>`;
  }
}

function showFeature() {
  const items = state.newsItems;
  if (!items.length) return;
  const n = items[state.newsIdx];
  const el = $('news-feature');
  el.href = n.link;
  el.className = `news-feature${n.image ? ' has-img' : ''}`;
  el.innerHTML = `${n.image ? `<img src="${esc(n.image)}" alt="" loading="lazy">` : ''}
    <span class="src">${esc(n.source)} · ${ago(n.published)}</span>
    <span class="ttl">${esc(n.title)}</span>
    <span class="sum">${esc(n.summary)}</span>`;
  void el.offsetWidth; // restart animation
  el.classList.add('fade');
  document.querySelectorAll('#news-list li').forEach((li) => li.classList.toggle('active', +li.dataset.i === state.newsIdx));
}

function rotateNews() {
  if (!state.newsItems.length) return;
  state.newsIdx = (state.newsIdx + 1) % Math.min(10, state.newsItems.length);
  showFeature();
}

/* ---------------------------- markets ---------------------------- */

function fmtPrice(v, symbol) {
  const digits = /=X$/.test(symbol) ? 4 : Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 1 ? 2 : 4;
  return v.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function sparkPath(vals) {
  if (vals.length < 2) return '';
  const min = Math.min(...vals), max = Math.max(...vals), r = max - min || 1;
  return vals.map((v, i) => `${i ? 'L' : 'M'}${((i / (vals.length - 1)) * 60).toFixed(1)},${(20 - ((v - min) / r) * 18).toFixed(1)}`).join('');
}

async function loadMarkets() {
  try {
    const d = await getJSON(`data/markets.json?t=${Date.now()}`);
    const items = (d.quotes || []).map((q) => {
      const dir = q.change >= 0 ? 'up' : 'down';
      const sign = q.change >= 0 ? '+' : '';
      return `<div class="tk ${dir}"><span class="s">${esc(q.name)}</span><span class="p">${fmtPrice(q.price, q.symbol)}</span>
        <svg viewBox="0 0 60 22" aria-hidden="true"><path d="${sparkPath(q.spark || [])}"/></svg>
        <span class="c">${q.change >= 0 ? '▲' : '▼'} ${sign}${q.changePercent.toFixed(2)}%</span></div>`;
    }).join('');
    const track = $('ticker-track');
    track.innerHTML = items + items; // duplicated for a seamless loop
    track.style.setProperty('--dur', `${Math.max(30, (d.quotes || []).length * 5)}s`);
    document.querySelector('.ticker-label').title = `Updated ${ago(d.updated)}`;
  } catch (e) {
    console.error(e);
    $('ticker-track').innerHTML = `<div class="ticker-empty">Market data unavailable — run <code>&nbsp;node scripts/fetch-data.mjs&nbsp;</code></div>`;
  }
}

/* ---------------------------- live scores ---------------------------- */

// ESPN's public scoreboard API (CORS-enabled, no key). Pinned teams always show first.
const LEAGUES = [
  { key: 'nfl', sport: 'football', label: 'NFL', icon: '🏈', pin: 'atl' }, // Atlanta Falcons
  { key: 'nba', sport: 'basketball', label: 'NBA', icon: '🏀', pin: 'atl' }, // Atlanta Hawks
];
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
let scoresTimer;

function parseGame(ev, league) {
  const c = ev.competitions[0];
  const st = ev.status?.type || c.status?.type || {};
  const teams = [...c.competitors].sort((a, b) => (a.homeAway === 'away' ? 0 : 1) - (b.homeAway === 'away' ? 0 : 1)).map((t) => ({
    abbr: t.team.abbreviation,
    name: t.team.shortDisplayName || t.team.name,
    logo: t.team.logo || t.team.logos?.[0]?.href,
    color: t.team.color,
    score: typeof t.score === 'object' ? t.score?.displayValue : t.score,
    record: t.records?.[0]?.summary || t.record?.[0]?.displayValue,
    winner: t.winner,
  }));
  return {
    id: ev.id, league, teams,
    state: st.state, // pre | in | post
    detail: st.shortDetail || st.detail || '',
    date: new Date(ev.date),
    tv: c.broadcasts?.flatMap((b) => b.names || [])?.[0] || c.broadcast || '',
    situation: c.situation?.downDistanceText || '',
    link: ev.links?.[0]?.href,
  };
}

function gameStatus(g) {
  if (g.state === 'pre') {
    const sameDay = dateKey(g.date) === dateKey(new Date());
    const day = sameDay ? '' : fmt({ weekday: 'short', timeZone: tz() }).format(g.date) + ' ';
    return day + timeStr(g.date);
  }
  return g.detail;
}

function gameCard(g, pinned) {
  const pinTeam = pinned && g.teams.find((t) => t.abbr.toLowerCase() === g.league.pin);
  const rows = g.teams.map((t) => {
    const lose = g.state === 'post' && g.teams.some((o) => o !== t && +o.score > +t.score);
    return `<div class="tm${lose ? ' lose' : ''}">${t.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy">` : '<span></span>'}
      <span class="ab">${esc(pinned ? t.name : t.abbr)}${pinned && t.record ? `<span class="rec">${esc(t.record)}</span>` : ''}</span>
      <span class="sc">${g.state === 'pre' ? '' : esc(t.score ?? '')}</span></div>`;
  }).join('');
  const foot = g.state === 'in' ? g.situation : g.state === 'pre' ? g.tv : '';
  const style = pinTeam?.color ? ` style="--team:#${esc(pinTeam.color)}"` : '';
  return `<a class="game ${g.state}${g.state === 'in' ? ' live' : ''}${pinned ? ' pinned' : ''}"${style} href="${esc(g.link || '#')}" target="_blank" rel="noopener">
    <div class="gh"><span>${g.league.icon} ${g.league.label}</span><span class="st">${esc(gameStatus(g))}</span></div>
    ${rows}<div class="ft">${esc(foot)}</div></a>`;
}

let teamsPromise;
const teamsData = () => (teamsPromise ??= getJSON(`data/teams.json?t=${Date.now()}`).then((d) => d.teams || {}).catch(() => ({})));

async function loadLeague(league) {
  const board = await getJSON(`${ESPN}/${league.sport}/${league.key}/scoreboard`);
  const games = (board.events || []).map((e) => parseGame(e, league));
  let pinned = games.find((g) => g.teams.some((t) => t.abbr.toLowerCase() === league.pin));
  if (!pinned) {
    // Not on today's board: show the team's next (or most recent) game from data/teams.json,
    // which scripts/fetch-data.mjs refreshes every 15 minutes.
    try {
      const info = (await teamsData())[`${league.key}:${league.pin}`];
      if (info?.nextEvent) {
        pinned = parseGame(info.nextEvent, league);
        const me = pinned.teams.find((t) => t.abbr.toLowerCase() === league.pin);
        if (me && info.record && !me.record) me.record = info.record;
      }
    } catch (e) { console.warn(e); }
  }
  return { league, pinned, others: games.filter((g) => g !== pinned) };
}

async function loadScores() {
  clearTimeout(scoresTimer);
  teamsPromise = null;
  const results = (await Promise.allSettled(LEAGUES.map(loadLeague)))
    .filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const order = { in: 0, pre: 1, post: 2 };
  const others = results.flatMap((r) => r.others).sort((a, b) => order[a.state] - order[b.state] || a.date - b.date);
  $('scores-pinned').innerHTML = results.filter((r) => r.pinned).map((r) => gameCard(r.pinned, true)).join('')
    || '<div class="scores-empty">Scores unavailable</div>';
  $('scores-rest').innerHTML = others.map((g) => gameCard(g, false)).join('');
  const anyLive = results.some((r) => r.pinned?.state === 'in') || others.some((g) => g.state === 'in');
  scoresTimer = setTimeout(loadScores, (anyLive ? 30 : 5 * 60) * 1000);
}

function scrollScores() {
  const el = $('scores-rest');
  if (!el || el.matches(':hover') || el.scrollWidth <= el.clientWidth) return;
  const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
  el.scrollTo({ left: atEnd ? 0 : el.scrollLeft + 206 });
}

/* ---------------------------- reminders ---------------------------- */

// data/reminders.json is written on your Mac by scripts/export-reminders.js.
// It is git-ignored and never deployed, so the card only appears when you run the dashboard locally.
async function loadReminders() {
  let d;
  try { d = await getJSON(`data/reminders.json?t=${Date.now()}`); } catch { $('reminders-card').hidden = true; return; }
  $('reminders-card').hidden = false;
  $('reminders-updated').textContent = `Synced ${ago(d.updated)}`;
  const now = new Date();
  const today = dateKey(now);
  const weekEnd = new Date(now.getTime() + 7 * 86400000);
  const groups = { Overdue: [], Today: [], 'Next 7 days': [], Later: [], 'No date': [] };
  for (const r of d.items || []) {
    const due = r.due ? new Date(r.due) : null;
    const key = !due ? 'No date'
      : dateKey(due) === today ? (r.allDay || due >= now ? 'Today' : 'Overdue')
      : due < now ? 'Overdue'
      : due <= weekEnd ? 'Next 7 days' : 'Later';
    groups[key].push({ ...r, dueDate: due });
  }
  Object.values(groups).forEach((g) => g.sort((a, b) => (a.dueDate || 0) - (b.dueDate || 0) || (b.flagged - a.flagged)));
  const when = (r) => {
    if (!r.dueDate) return r.list;
    const sameDay = dateKey(r.dueDate) === today;
    const day = sameDay ? '' : fmt({ weekday: 'short', month: 'short', day: 'numeric', timeZone: tz() }).format(r.dueDate);
    const time = r.allDay ? '' : timeStr(r.dueDate);
    return [day, time].filter(Boolean).join(' · ') || 'Today';
  };
  const limits = { Later: 5, 'No date': 6 };
  const html = Object.entries(groups).filter(([, g]) => g.length).map(([name, g]) => `
    <div class="rem-group ${name === 'Overdue' ? 'overdue' : ''}"><h3>${name} · ${g.length}</h3><ul>
      ${g.slice(0, limits[name] || 50).map((r) => `<li class="${r.flagged ? 'flag' : ''}" title="${esc(r.list)}">
        <span class="rt">${r.flagged ? '⚑ ' : ''}${esc(r.title)}</span><span class="rm">${esc(when(r))}</span></li>`).join('')}
    </ul></div>`).join('');
  $('reminders-list').innerHTML = html || '<div class="rem-empty">All done 🎉</div>';
}

/* ---------------------------- verse of the day ---------------------------- */

// Al Quran Cloud API (CORS-enabled, no key): Uthmani Arabic + Saheeh International translation.
const AYAH_COUNT = 6236;
const VERSE_KEY = 'homeDashboard.verse';

function renderVerse(v) {
  $('verse-ar').textContent = v.ar;
  $('verse-en').textContent = `“${v.en}”`;
  const ref = $('verse-ref');
  ref.textContent = `${v.surah} ${v.s}:${v.a}`;
  ref.title = `${v.surahAr} · ${v.meaning}`;
  ref.href = `https://quran.com/${v.s}/${v.a}`;
}

async function loadVerse() {
  const today = dateKey(new Date());
  const cached = store.get(VERSE_KEY, null);
  if (cached?.date === today) return renderVerse(cached);
  // Step through the Quran by a stride coprime with 6236, so every verse comes up before any repeats.
  const day = Math.floor(Date.parse(`${today}T00:00:00Z`) / 86400000);
  let n = (day * 97) % AYAH_COUNT;
  try {
    for (let tries = 0; tries < 12; tries++) {
      const r = await getJSON(`https://api.alquran.cloud/v1/ayah/${(n % AYAH_COUNT) + 1}/editions/quran-uthmani,en.sahih`);
      const [ar, en] = r.data;
      const v = {
        date: today, ar: ar.text, en: en.text, surah: en.surah.englishName, surahAr: ar.surah.name,
        meaning: en.surah.englishNameTranslation, s: en.surah.number, a: en.numberInSurah,
      };
      if (en.text.length <= 200 || tries === 11) { store.set(VERSE_KEY, v); renderVerse(v); return; }
      n++; // very long verses don't fit the panel; take the next one
    }
  } catch (e) {
    console.error(e);
    if (cached) renderVerse(cached);
  }
}

/* ---------------------------- performance ---------------------------- */

// Long-term performance from data/history.json (built by scripts/fetch-data.mjs).
const perf = { items: [], idx: 0, range: store.get('homeDashboard.perfRange', 'month'), pausedUntil: 0, hover: false };
const RANGE_LABEL = { week: 'past week', month: 'past month', year: 'past year' };

function perfSeries(item, range) {
  if (range === 'week') return item.week;
  if (range === 'year') return item.year;
  const cutoff = Date.now() - 30 * 86400000;
  const i = Math.max(0, item.year.t.findIndex((t) => t >= cutoff) - 1);
  return { t: item.year.t.slice(i), c: item.year.c.slice(i) };
}

function perfStats(item, range) {
  const s = perfSeries(item, range);
  const first = s.c[0], last = item.price ?? s.c.at(-1);
  return { s, first, last, abs: last - first, pct: first ? (last / first - 1) * 100 : 0 };
}

const SHORT = { 'GC=F': 'Gold', '^GSPC': 'S&P', 'BTC-USD': 'BTC', 'ETH-USD': 'ETH', '^IXIC': 'Nasdaq', '^DJI': 'Dow', GOOGL: 'GOOG' };
const shortName = (it) => SHORT[it.symbol] || it.symbol;
const money = (item, v) => `${item.currency === 'USD' && !item.symbol.startsWith('^') ? '$' : ''}${fmtPrice(v, item.symbol)}`;
const pctStr = (p) => `${p >= 0 ? '▲ +' : '▼ −'}${Math.abs(p).toFixed(2)}%`;

function renderPerfChart(item, st) {
  const box = $('perf-chart');
  const W = box.clientWidth, H = box.clientHeight;
  if (!W || !H || st.s.c.length < 2) { box.innerHTML = ''; return; }
  const padR = 52, padB = 14, padT = 6;
  const { t, c } = st.s;
  const lo = Math.min(...c), hi = Math.max(...c), span = hi - lo || 1;
  const t0 = t[0], t1 = t.at(-1);
  const x = (v) => ((v - t0) / (t1 - t0 || 1)) * (W - padR);
  const y = (v) => padT + (1 - (v - lo) / span) * (H - padT - padB);
  const pts = c.map((v, i) => `${x(t[i]).toFixed(1)},${y(v).toFixed(1)}`);
  const dir = st.pct >= 0 ? 'up' : 'down';
  const dfmt = (ms) => new Date(ms).toLocaleDateString(LOCALE, perf.range === 'year' ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' });
  const gid = `g${dir}`;
  box.innerHTML = `<svg class="${dir}" role="img" aria-label="${esc(item.name)} price over the ${RANGE_LABEL[perf.range]}">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="var(--${dir})" stop-opacity=".22"/><stop offset="1" stop-color="var(--${dir})" stop-opacity="0"/></linearGradient></defs>
    <line class="base" x1="0" x2="${W - padR}" y1="${y(c[0])}" y2="${y(c[0])}"/>
    <path d="M${pts.join('L')}L${x(t1)},${H - padB}L0,${H - padB}Z" fill="url(#${gid})"/>
    <path class="line" d="M${pts.join('L')}"/>
    <text class="axis" x="${W - padR + 6}" y="${y(hi) + 4}">${esc(fmtPrice(hi, item.symbol))}</text>
    <text class="axis" x="${W - padR + 6}" y="${y(lo) + 2}">${esc(fmtPrice(lo, item.symbol))}</text>
    <text class="axis" x="0" y="${H - 2}">${esc(dfmt(t0))}</text>
    <text class="axis" x="${W - padR}" y="${H - 2}" text-anchor="end">${esc(dfmt(t1))}</text>
    <g class="hover" visibility="hidden"><line class="cross" y1="${padT}" y2="${H - padB}"/><circle class="dot" r="4"/></g>
    <rect width="${W - padR}" height="${H}" fill="transparent"/>
  </svg><div class="perf-tip" hidden></div>`;

  const svg = box.querySelector('svg'), hov = svg.querySelector('.hover'), tip = box.querySelector('.perf-tip');
  const tfmt = (ms) => new Date(ms).toLocaleString(LOCALE, perf.range === 'week'
    ? { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz() }
    : { month: 'short', day: 'numeric', year: 'numeric', timeZone: tz() });
  svg.onpointermove = (e) => {
    const r = svg.getBoundingClientRect();
    const tx = t0 + ((e.clientX - r.left) / (W - padR)) * (t1 - t0);
    let i = 0;
    for (let k = 1; k < t.length; k++) if (Math.abs(t[k] - tx) < Math.abs(t[i] - tx)) i = k;
    const px = x(t[i]), py = y(c[i]);
    hov.setAttribute('visibility', 'visible');
    hov.querySelector('.cross').setAttribute('x1', px); hov.querySelector('.cross').setAttribute('x2', px);
    hov.querySelector('.dot').setAttribute('cx', px); hov.querySelector('.dot').setAttribute('cy', py);
    tip.hidden = false;
    tip.innerHTML = `${esc(tfmt(t[i]))} · <b>${esc(money(item, c[i]))}</b>`;
    tip.style.left = `${Math.min(Math.max(px, 70), W - 70)}px`;
    tip.style.top = `${py > H / 2 ? 0 : H - 26}px`;
  };
  svg.onpointerleave = () => { hov.setAttribute('visibility', 'hidden'); tip.hidden = true; };
}

function renderPerf() {
  const items = perf.items;
  if (!items.length) return;
  perf.idx %= items.length;
  const item = items[perf.idx];
  const st = perfStats(item, perf.range);
  document.querySelectorAll('#perf-range button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === perf.range)));
  $('perf-head').innerHTML = `<span class="pn">${esc(item.name)}</span><span class="ps">${esc(item.symbol)}</span>
    <span class="pp">${esc(money(item, st.last))}</span>
    <span class="pc ${st.pct >= 0 ? 'up' : 'down'}" title="Change over the ${RANGE_LABEL[perf.range]}">${pctStr(st.pct)}</span>`;
  renderPerfChart(item, st);
  $('perf-chips').innerHTML = items.map((it, i) => {
    const p = perfStats(it, perf.range).pct;
    return `<button type="button" data-i="${i}" aria-pressed="${i === perf.idx}" title="${esc(it.name)}: ${pctStr(p)} over the ${RANGE_LABEL[perf.range]}">
      <span>${esc(shortName(it))}</span><span class="${p >= 0 ? 'up' : 'down'}">${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(1)}%</span></button>`;
  }).join('');
}

async function loadHistory() {
  try {
    const d = await getJSON(`data/history.json?t=${Date.now()}`);
    perf.items = d.items || [];
    renderPerf();
  } catch (e) {
    console.error(e);
    $('perf-head').innerHTML = '<span class="error">Performance data unavailable — run <code>node scripts/fetch-data.mjs</code>.</span>';
  }
}

function rotatePerf() {
  if (perf.hover || Date.now() < perf.pausedUntil || perf.items.length < 2) return;
  perf.idx = (perf.idx + 1) % perf.items.length;
  renderPerf();
}

$('perf-range').onclick = (e) => {
  const b = e.target.closest('button[data-range]');
  if (!b) return;
  perf.range = b.dataset.range;
  store.set('homeDashboard.perfRange', perf.range);
  perf.pausedUntil = Date.now() + 20000;
  renderPerf();
};
$('perf-chips').onclick = (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  perf.idx = +b.dataset.i;
  perf.pausedUntil = Date.now() + 60000; // stay on the picked stock for a minute
  renderPerf();
};
document.querySelector('.perf').addEventListener('pointerenter', () => { perf.hover = true; });
document.querySelector('.perf').addEventListener('pointerleave', () => { perf.hover = false; });
window.addEventListener('resize', () => renderPerf());

/* ---------------------------- settings ---------------------------- */

let pendingLoc; // undefined = unchanged, null = auto-detect, object = chosen city

function openSettings() {
  pendingLoc = undefined;
  $('set-method').value = settings.method;
  $('set-school').value = settings.school;
  document.querySelectorAll('input[name=units]').forEach((r) => { r.checked = r.value === settings.units; });
  $('set-24h').checked = settings.h24;
  $('set-zones').value = settings.zones.join(', ');
  $('city-search').value = '';
  $('city-results').innerHTML = '';
  $('loc-current').textContent = `Current: ${state.loc?.name || '—'} ${settings.loc ? '(chosen)' : '(auto-detected)'}`;
  if (!$('tz-list').childElementCount && Intl.supportedValuesOf) {
    $('tz-list').innerHTML = Intl.supportedValuesOf('timeZone').map((z) => `<option value="${z}">`).join('');
  }
  $('settings').showModal();
}

let searchTimer;
function onCitySearch(e) {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  if (q.length < 2) { $('city-results').innerHTML = ''; return; }
  searchTimer = setTimeout(async () => {
    try {
      const r = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en`);
      $('city-results').innerHTML = (r.results || []).map((c, i) =>
        `<li><button type="button" data-i="${i}">${esc([c.name, c.admin1, c.country].filter(Boolean).join(', '))}</button></li>`).join('')
        || '<li class="hint">No matches</li>';
      $('city-results').onclick = (ev) => {
        const b = ev.target.closest('button[data-i]');
        if (!b) return;
        const c = r.results[+b.dataset.i];
        pendingLoc = { name: [c.name, c.admin1 || c.country].filter(Boolean).join(', '), lat: c.latitude, lon: c.longitude, tz: c.timezone };
        $('loc-current').textContent = `Selected: ${pendingLoc.name} — press Save`;
        $('city-results').innerHTML = '';
      };
    } catch { $('city-results').innerHTML = '<li class="error">Search failed</li>'; }
  }, 300);
}

async function saveSettings() {
  const prev = settings;
  settings = {
    ...settings,
    method: $('set-method').value,
    school: $('set-school').value,
    units: document.querySelector('input[name=units]:checked')?.value || settings.units,
    h24: $('set-24h').checked,
    zones: $('set-zones').value.split(',').map((s) => s.trim()).filter(Boolean),
    v: SETTINGS_VERSION,
  };
  if (pendingLoc !== undefined) settings.loc = pendingLoc;
  store.set(STORE_KEY, settings);
  fmtCache.clear();

  const locChanged = pendingLoc !== undefined;
  if (locChanged) {
    state.tz = null;
    await resolveLocation();
    state.tz = state.loc.tz || null;
  }
  if (locChanged || prev.units !== settings.units || prev.h24 !== settings.h24) await loadWeather();
  if (locChanged || prev.method !== settings.method || prev.school !== settings.school || prev.h24 !== settings.h24) await loadPrayers();
  tick();
}

/* ---------------------------- main loop ---------------------------- */

function isDaytime(now) {
  if (state.sun?.length) return state.sun.some((d) => now >= d.rise && now < d.set);
  const h = hourIn(now, tz());
  return h >= 7 && h < 18; // rough guess until the forecast (with sunrise/sunset) loads
}

function renderBackground(now) {
  const part = isDaytime(now) ? 'day' : 'night';
  if (document.body.dataset.daypart === part) return;
  document.body.dataset.daypart = part;
  const bg = BACKGROUNDS[part];
  const credit = $('bg-credit');
  credit.textContent = `Photo: ${bg.credit}`;
  credit.href = bg.url;
}

function tick() {
  const now = new Date();
  renderBackground(now);
  renderClock(now);
  renderWorld(now);
  renderPrayers(now);
  if (state.prayers && dateKey(now) !== state.prayers.dateKey) {
    state.prayers.dateKey = dateKey(now); // guard against repeated reloads
    loadPrayers();
    loadVerse();
  }
}

async function init() {
  if (state.loc) $('location-name').textContent = state.loc.name;
  state.tz = state.loc?.tz || null;
  tick();
  setInterval(tick, 1000);

  loadNews();
  loadMarkets();
  loadScores();
  loadReminders();
  loadHistory();

  await resolveLocation();
  await loadWeather(); // sets the location's time zone
  await loadPrayers();
  loadVerse(); // after the location's time zone is known, so "today" is right
  tick();

  setInterval(loadWeather, 15 * 60 * 1000);
  setInterval(loadPrayers, 6 * 60 * 60 * 1000);
  setInterval(() => { loadNews(); loadMarkets(); loadHistory(); }, 5 * 60 * 1000);
  setInterval(rotatePerf, 8 * 1000);
  setInterval(rotateNews, 12 * 1000);
  setInterval(scrollScores, 6 * 1000);
  setInterval(loadReminders, 60 * 1000);
}

$('settings-btn').onclick = openSettings;
$('location-btn').onclick = openSettings;
$('city-search').oninput = onCitySearch;
$('use-gps').onclick = () => { pendingLoc = null; $('loc-current').textContent = 'Will auto-detect your location — press Save'; };
$('settings-reset').onclick = () => { store.del(STORE_KEY); store.del(LASTLOC_KEY); location.reload(); };
$('settings').addEventListener('close', () => { if ($('settings').returnValue === 'save') saveSettings(); });
$('fullscreen-btn').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadNews(); loadMarkets(); loadScores(); loadReminders(); } });

init();
