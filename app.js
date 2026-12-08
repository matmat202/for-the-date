// For the Date — the page. Logic lives in clim-logic.js; this file fetches, reads and draws.
import * as L from './clim-logic.js';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
// The archive's default ("best match") is two models: ERA5-Land to 2016, then ECMWF IFS at
// 9 km from 2017. So "1991-2020" was 26 years of one model and 4 of another, and the last 60
// days, ranked against them, were all the second. Measured 2026-11-16 (state/scratch/ftd-story,
// story/): Bogota's nights averaged 2.5 C colder in 2017-20 than 2013-16 (0.4 C with one
// model), Jakarta's days 1.7 C warmer (0.4), and the page called 84% of Bogota's nights since
// 2021 cooler than usual (27% with one model). Open-Meteo's docs say to pick one model for
// decades. ERA5-Seamless (ERA5-Land's temperatures, ERA5's rest) is identical to best match
// through 2016, and rain, snow and wind with it (Palo Alto 2015-16: 730 of 730 days, wind 729), so every
// number measured here on 1991-2016 stands. It runs about 6 days behind, not 1.
const ARCHIVE_MODEL = 'era5_seamless';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
// The same forecast models, archived, on another of Open-Meteo's servers, and asked by date.
// On 2026-11-15 api.open-meteo.com took connections and never finished the handshake for
// at least 6 minutes while this host answered in a second, and the page drew nothing at all.
// Compared that day on 5 towns: 4 identical on all 67 days, Palo Alto 2 days off by <= 0.6.
const FORECAST_ALT = 'https://historical-forecast-api.open-meteo.com/v1/forecast';
const PAST = 60, AHEAD = 7;
const KEYS = { hi: 'temperature_2m_max', lo: 'temperature_2m_min' };
const RAIN = 'precipitation_sum', CHANCE = 'precipitation_probability_max', SNOW = 'snowfall_sum';
const WIND = 'wind_speed_10m_max'; // km/h, Open-Meteo's default
let PLACES = [], ZONES = [], DEF_UNIT = 'C';
// The town this browser last picked (from the box or 'Use my location'), so a visit
// without a link opens on it rather than the biggest town in the time zone. A link's own
// town is not kept: opening a friend's Reykjavík should not move your page there.
const KEEP = 'ftd-town';
const saved = () => { try { return localStorage.getItem(KEEP); } catch { return null; } };
const keep = (label) => { try { localStorage.setItem(KEEP, label); } catch { /* not kept */ } };
let FULL = null; // resolves to the full list of towns, which 'Use my location' searches
let MORE = null; // while the page runs on seed.json: what a search with no match says
// Other names for the towns (data/alt.json, build_alt.py): asked for on the first keystroke,
// not on load, and used only against the list it indexes, so never against seed.json.
let ALT = null, altAsked = null;
const altFor = (places) => (ALT && ALT.n === places.length ? ALT.alt : null);
const state = { at: null, date: null, low: false, unit: 'C', data: null, climFailed: null, climWait: null, shown: null, mDay: null };
const cache = new Map();

const key = () => KEYS[state.low ? 'lo' : 'hi'];

async function getJSON(base, params, alt) {
  if (base === ARCHIVE) params = { ...params, models: ARCHIVE_MODEL };
  const url = `${base}?${new URLSearchParams(params)}`;
  const keep = [L.climRange().end, L.recentRange().end].includes(params.end_date);
  if (keep) { const hit = await kept(url); if (hit) return hit; }
  const r = keep ? await once(url) : await patient(url, alt && `${alt.base}?${new URLSearchParams(alt.params)}`);
  if (!r.ok) {
    const e = new Error(`${r.status} from ${new URL(r.url || base).host}`);
    e.limit = L.limitOf(r.status, r.status === 429 ? await r.text().catch(() => '') : '');
    throw e;
  }
  const j = await r.json();
  if (j.error || !j.daily) throw new Error(j.reason || 'no daily data');
  if (keep) keepIt(url, j.daily);
  return j.daily;
}

// The short requests (the forecast, the last 60 days) answer in under a second, but on
// 2026-11-12 the forecast hung 2 of 3 tries past 40 s and a fresh try then answered in 0.8 s;
// the page sat on "Fetching" for 30 s and then gave up. So a short request that has not
// answered in WAIT ms is asked again, once. The 30 years are not: one costs 235 of the 600
// calls a minute, and a slow one is normal (7 s). Where there is a second server (alt), the
// second try goes there instead, and so does a first answer that is a server error.
const WAIT = 8000;
async function patient(url, alt) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(WAIT) });
    if (r.ok || !alt || r.status < 500) return r;
  } catch (e) {
    if (e.name !== 'TimeoutError' && e.name !== 'TypeError') throw e;
  }
  const again = alt || url;
  try { return await fetch(again, { signal: AbortSignal.timeout(2 * WAIT) }); }
  catch (e2) { throw new Error(e2.name === 'TimeoutError' ? `no answer from ${new URL(again).host}` : e2.message); }
}

// The 30 years are asked once (see WAIT), but not forever: on 2026-11-17 api.open-meteo.com
// held a connection 236 s before failing, and a hung archive would have left "Fetching 30
// years" up with no end. KEEP_WAIT is about 4x the slowest normal answer (7 s); no retry.
const KEEP_WAIT = 45000;
async function once(url) {
  try { return await fetch(url, { signal: AbortSignal.timeout(KEEP_WAIT) }); }
  catch (e) { throw new Error(e.name === 'TimeoutError' ? `no answer from ${new URL(url).host}` : e.message); }
}

// The 1991-2020 record never changes, yet Open-Meteo sends no cache headers, so without
// this every visit re-fetched it: measured 2026-11-12, 7.4 s and 235 of the 600 calls a
// minute Open-Meteo allows one address — a third town inside a minute got a 429. Kept in
// the browser's Cache Storage by URL, newest PAST_KEPT; any failure here just fetches.
const PAST_STORE = 'ftd-past-v1', PAST_KEPT = 24;
async function kept(url) {
  try {
    const r = await (await caches.open(PAST_STORE)).match(url);
    const d = r && (await r.json());
    return d && Array.isArray(d.time) && d.time.length ? d : null;
  } catch { return null; }
}
async function keepIt(url, daily) {
  try {
    const c = await caches.open(PAST_STORE);
    await c.put(url, new Response(JSON.stringify(daily), { headers: { 'content-type': 'application/json' } }));
    const ks = await c.keys();
    for (const k of ks.slice(0, Math.max(0, ks.length - PAST_KEPT))) await c.delete(k);
  } catch { /* no Cache Storage (private window, old browser): the page still works */ }
}

// Three requests, all at once: the 30 years, the forecast with its own last 60 days, and
// the archive's version of those 60 days. The last two give the gap between the models.
// The two short ones answer in about a second; the 30 years take 2-10 s on a first visit,
// so load() resolves to { quick, full }: quick (no clim yet) draws the week's forecast while
// full, the same record with the 30 years, is still on its way.
function load(place) {
  const k = place.label;
  if (cache.has(k)) return cache.get(k);
  const base = { latitude: place.lat, longitude: place.lon, daily: `${KEYS.hi},${KEYS.lo},${RAIN}`, timezone: place.tz };
  const today = L.ymdIn(Date.now(), place.tz);
  const utc = L.ymdIn(Date.now(), 'UTC');
  const end = L.addDays(today, -1);
  const fcDaily = `${base.daily},${CHANCE},${SNOW},${WIND}`;
  const past = getJSON(ARCHIVE, { ...base, start_date: L.climRange().start, end_date: L.climRange().end });
  const quick = Promise.all([
    getJSON(FORECAST, { ...base, daily: fcDaily, past_days: PAST, forecast_days: AHEAD },
      { base: FORECAST_ALT, params: { ...base, daily: fcDaily, start_date: L.iso(L.addDays(today, -PAST)), end_date: L.iso(L.addDays(today, AHEAD - 1)) } }),
    getJSON(ARCHIVE, { ...base, daily: `${base.daily},${WIND}`, start_date: L.iso(L.addDays(today, -PAST)), end_date: L.iso(L.iso(end) > L.iso(utc) ? utc : end) }),
  ]).then(([fc, recent]) => ({ clim: null, fc, recent, off: { hi: L.offset(fc, recent, KEYS.hi), lo: L.offset(fc, recent, KEYS.lo), wind: L.offset(fc, recent, WIND) } }));
  const full = Promise.all([quick, past]).then(([q, clim]) => ({ ...q, clim }));
  quick.catch(() => {});
  const p = { quick, full, climIn: false };
  past.then(() => { p.climIn = true; }, () => {});
  full.catch(() => cache.delete(k));
  cache.set(k, p);
  return p;
}

// The forecast's own calendar, worked out by Open-Meteo in the town's zone: its last
// AHEAD days are today onward.
const weekOf = (fc) => fc.time.slice(-AHEAD).map(L.parseIso);
const today = () => (state.data ? weekOf(state.data.fc)[0] : null);
const theDate = () => state.date || today();

function dayFacts(d, date) {
  const k = key(), off = d.off[state.low ? 'lo' : 'hi'];
  const i = d.fc.time.indexOf(L.iso(date));
  const raw = i < 0 ? null : d.fc[k][i];
  const x = raw == null ? null : raw - off.by;
  if (!d.clim) return { raw, x, samples: [], sum: null, pct: null, off, v: x == null ? { band: 'none', words: 'no forecast for this day' } : { band: 'pending', words: 'not yet compared with 1991–2020' } };
  const samples = L.sameDates(d.clim, k, [date[1], date[2]]);
  const sum = L.summary(samples);
  const pct = x == null ? null : L.percentile(samples, x);
  return { raw, x, samples, sum, pct, off, v: x == null ? { band: 'none', words: 'no forecast for this day' } : L.verdict(pct, x, sum) };
}

function sync() {
  history.replaceState(null, '', location.pathname + L.encodeState({
    at: state.at.label, date: state.date, today: today(), low: state.low, unit: state.unit, defUnit: DEF_UNIT,
  }));
}

function drawWeek() {
  // Redrawn when the 30 years land, under a keyboard user who may be on a day: keep them there.
  const ul = $('week'), had = ul.contains(document.activeElement) ? document.activeElement.dataset.d : null;
  ul.replaceChildren();
  const d = state.data, sel = L.iso(theDate());
  weekOf(d.fc).forEach((date, n) => {
    const f = dayFacts(d, date);
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button'; b.dataset.d = L.iso(date); b.dataset.band = f.v.band;
    b.setAttribute('aria-pressed', String(L.iso(date) === sel));
    const day = document.createElement('small'); day.textContent = n === 0 ? 'Today' : `${L.weekday(date)} ${date[2]}`;
    const t = document.createElement('b'); t.textContent = f.x == null ? '—' : L.deg(f.x, state.unit);
    const w = document.createElement('small'); w.textContent = f.pct == null ? '' : L.ordinal(Math.round(f.pct));
    b.setAttribute('aria-label', `${n === 0 ? 'Today' : L.weekday(date)} ${L.dateWords(date)}: ${t.textContent}, ${f.v.words}`);
    b.append(day, t, w);
    b.addEventListener('click', () => setDate(date));
    li.append(b); ul.append(li);
    if (had === b.dataset.d) b.focus();
  });
  const t0 = dayFacts(d, weekOf(d.fc)[0]), k = L.weekKey(t0.pct, t0.sum && t0.sum.n, state.low);
  $('weekKey').textContent = k; $('weekKey').hidden = !k;
}

function drawCard() {
  const d = state.data, date = theDate(), f = dayFacts(d, date), u = state.unit;
  const isToday = L.iso(date) === L.iso(today());
  const what = state.low ? 'low' : 'high';
  $('head').textContent = `${state.at.label} · ${isToday ? 'today' : L.weekday(date)}, ${L.dateWords(date)}`;
  const big = $('big'); big.replaceChildren();
  if (f.v.band === 'pending') {
    const b = document.createElement('b'); b.textContent = L.deg(f.x, u);
    const w = document.createElement('span'); w.className = 'msg';
    w.textContent = state.climWait != null ? L.limitWords('minute', state.climWait) : state.climFailed || 'Fetching 30 years of the same days to compare…';
    big.append(`${isToday ? 'Today' : `${L.weekday(date)}`}'s ${what}: `, b, '. ', w);
    if (state.climFailed) {
      big.append(tryAgain('climAgain'));
    }
    $('facts').hidden = true; $('more').textContent = ''; noShare(); return f;
  }
  if (f.x == null || !f.sum) { big.textContent = f.v.words; $('facts').hidden = true; $('more').textContent = ''; noShare(); return f; }
  const b = document.createElement('b'); b.textContent = L.deg(f.x, u);
  const w = document.createElement('span'); w.className = 'w'; w.dataset.band = f.v.band; w.textContent = f.v.words;
  big.append(`${isToday ? 'Today' : `${L.weekday(date)}`}'s ${what} of `, b, ' is ', w, '.');
  const colder = Math.round(f.pct);
  $('facts').hidden = false;
  $('fMed').textContent = L.deg(f.sum.median, u);
  $('fRange').textContent = `${L.deg(f.sum.p10, u)} – ${L.deg(f.sum.p90, u)}`;
  $('fWarm').textContent = L.deg(f.sum.max, u);
  $('fWarmY').textContent = `warmest, ${L.dateWords(L.sampleDate(f.sum.warm, [date[1], date[2]]))} ${f.sum.warm.year}`;
  $('fCold').textContent = L.deg(f.sum.min, u);
  $('fColdY').textContent = `coldest, ${L.dateWords(L.sampleDate(f.sum.cold, [date[1], date[2]]))} ${f.sum.cold.year}`;
  const gap = f.off.short
    ? `There were too few days on which both models had a value (${f.off.n}) to measure the gap between them here, so the forecast is used as it stands.`
    : `Over the last ${f.off.n} days the forecast model ran ${L.degDiff(f.off.by, u)} against the record here, so the forecast's ${L.deg(f.raw, u)} is read as ${L.deg(f.x, u)}.`;
  const lead = weekOf(d.fc).findIndex((x) => L.iso(x) === L.iso(date));
  const tr = L.trust(lead, f.v.band, state.low ? 'lo' : 'hi');
  state.shown = { at: state.at.label, date, isToday, low: state.low, unit: u, x: f.x, pct: f.pct, v: f.v, n: f.sum.n };
  $('shareRow').hidden = false; $('share').textContent = sheet() ? 'Share' : 'Copy link'; $('shared').textContent = '';
  $('more').textContent = `Warmer than ${colder}% of the ${f.sum.n} ${what}s from ${L.dateWords(L.addDays(date, -7))} to ${L.dateWords(L.addDays(date, 7))} in 1991–2020. ${tr ? `${tr.words} ` : ''}${gap}`;
  return f;
}

// Rain is compared as it stands: on the same past days the two models agreed on wet or dry
// 92% of the time (ftd-rain, 20 towns), and a mean gap is no help for amounts that are mostly 0.
function drawRain(date) {
  const d = state.data, u = state.unit, p = $('rain');
  const i = d.fc.time.indexOf(L.iso(date));
  const x = i < 0 || !d.fc[RAIN] ? null : d.fc[RAIN][i];
  const chance = i < 0 || !d.fc[CHANCE] ? null : d.fc[CHANCE][i];
  const r = L.rain(L.sameDates(d.clim, RAIN, [date[1], date[2]]), x);
  p.dataset.band = r.band;
  if (r.band === 'none') { p.hidden = true; return; }
  p.hidden = false;
  const b = document.createElement('b'); b.textContent = L.amount(x, u);
  const odds = chance == null ? '' : ` (${Math.round(chance)}% chance of rain)`;
  const past = `Around ${L.dateWords(date)}, ${r.wet} of the ${r.n} past days (${Math.round(r.pWet)}%) were wet, meaning ${L.amount(L.WET, u)} or more`;
  const rank = r.rank == null ? '' : `; ${L.amount(x, u)} is more than ${Math.round(r.rank)}% of those wet days`;
  p.replaceChildren('Rain forecast: ', b, `${odds}, ${r.words}. ${past}${rank}.`);
}

// Snow is compared as it stands too, for the same reason as rain.
function drawSnow(date) {
  const d = state.data, u = state.unit, p = $('snow');
  const i = d.fc.time.indexOf(L.iso(date));
  const x = i < 0 || !d.fc[SNOW] ? null : d.fc[SNOW][i];
  const r = d.clim[SNOW] ? L.snow(L.sameDates(d.clim, SNOW, [date[1], date[2]]), x) : { band: 'none' };
  p.dataset.band = r.band;
  if (r.band === 'none') { p.hidden = true; return; }
  p.hidden = false;
  const b = document.createElement('b'); b.textContent = L.snowAmount(x, u);
  const past = r.snowy
    ? `Around ${L.dateWords(date)}, ${r.snowy} of the ${r.n} past days (${Math.round(r.pSnowy)}%) had ${L.snowAmount(L.SNOWY, u)} of snow or more`
    : `Around ${L.dateWords(date)}, none of the ${r.n} past days had ${L.snowAmount(L.SNOWY, u)} of snow or more`;
  const rank = r.rank == null ? '' : `; ${L.snowAmount(x, u)} is more than ${Math.round(r.rank)}% of those snowy days`;
  p.replaceChildren('Snow forecast: ', b, `, ${r.words}. ${past}${rank}.`);
}

// Wind: the forecast's strongest wind, ranked among the 450 days once its record is in. The
// record is a fourth 30-year request, and Open-Meteo weighs requests by length x variables per
// minute: three variables plus snow already fill most of what two towns in a minute may use
// (ftd-snow measured the 429), so a wind record fetched on every load would make the NEXT
// town fail. It is fetched when asked for, once per town.
function drawWind(date) {
  const d = state.data, u = state.unit, p = $('wind');
  const i = d.fc.time.indexOf(L.iso(date));
  const raw = i < 0 || !d.fc[WIND] ? null : d.fc[WIND][i];
  if (raw == null) { p.hidden = true; p.dataset.band = 'none'; return; }
  p.hidden = false;
  const b = document.createElement('b'); b.textContent = L.speed(raw, u);
  if (!d.clim[WIND]) {
    p.dataset.band = 'none';
    const ask = document.createElement('button');
    ask.type = 'button'; ask.id = 'windAsk';
    ask.textContent = d.windAsked ? 'Fetching 30 years of wind…' : d.windFailed ? 'Could not fetch it: try again' : 'Compare with 1991–2020';
    ask.disabled = !!d.windAsked;
    ask.addEventListener('click', () => { const place = state.at; loadWind(place, d).then(() => { if (state.data === d) drawWind(theDate()); }); drawWind(theDate()); });
    p.replaceChildren('Wind forecast: ', b, ' at its strongest. ', ask);
    return;
  }
  const off = d.off.wind, x = Math.max(0, raw - (off.short ? 0 : off.by));
  const w = L.wind(L.sameDates(d.clim, WIND, [date[1], date[2]]), x);
  p.dataset.band = w.band;
  if (w.band === 'none') { p.replaceChildren('Wind forecast: ', b, ` at its strongest; ${w.words}.`); return; }
  const gap = off.short || Math.abs(off.by) < 0.5 ? ''
    : ` Ranked after taking ${L.speed(Math.abs(off.by), u)} ${off.by > 0 ? 'off' : 'onto'} the forecast: over the last ${off.n} days it ran ${off.by > 0 ? 'above' : 'below'} the record here.`;
  p.replaceChildren('Wind forecast: ', b, ` at its strongest, ${w.words} for the date. Windier than ${Math.round(w.pct)}% of the ${w.sum.n} days around ${L.dateWords(date)} in 1991–2020 (typical: ${L.speed(w.sum.median, u)} by the same model, which reads lower than an anemometer).${gap}`);
}
function loadWind(place, d) {
  if (d.clim[WIND] || d.windAsked) return Promise.resolve();
  d.windAsked = true; d.windFailed = false;
  return getJSON(ARCHIVE, { latitude: place.lat, longitude: place.lon, daily: WIND, timezone: place.tz, start_date: L.climRange().start, end_date: L.climRange().end })
    .then((s) => { if (s.time.length === d.clim.time.length && s.time[0] === d.clim.time[0]) d.clim[WIND] = s[WIND]; else d.windFailed = true; })
    .catch(() => { d.windFailed = true; })
    .finally(() => { d.windAsked = false; });
}

// The snow record, fetched after the page has drawn and only where snow is possible this
// week (L.maySnow, or snow in the forecast). A failure leaves the line hidden, nothing else.
function loadSnow(place, d) {
  if (d.clim[SNOW] || d.snowAsked) return Promise.resolve();
  if (!L.wantSnow(d.fc, d.clim, weekOf(d.fc), SNOW)) return Promise.resolve();
  d.snowAsked = true;
  return getJSON(ARCHIVE, { latitude: place.lat, longitude: place.lon, daily: SNOW, timezone: place.tz, start_date: L.climRange().start, end_date: L.climRange().end })
    .then((s) => { if (s.time.length === d.clim.time.length && s.time[0] === d.clim.time[0]) d.clim[SNOW] = s[SNOW]; })
    .catch(() => { d.snowAsked = false; });
}

// 2021-2025 against the 30 years: a fixed record like them, so it is kept in Cache Storage too,
// and fetched after the page has drawn (about 26 of the 600 calls a minute). A failure hides
// the line and nothing else.
function loadRecent(place, d) {
  if (d.past5 || d.past5Asked) return Promise.resolve();
  d.past5Asked = true;
  return getJSON(ARCHIVE, { latitude: place.lat, longitude: place.lon, daily: `${KEYS.hi},${KEYS.lo}`, timezone: place.tz, start_date: L.recentRange().start, end_date: L.recentRange().end })
    .then((s) => { d.past5 = s; d.past5Count = {}; })
    .catch(() => { d.past5Asked = false; });
}
// The trend the chart last drew, for the 2021-25 line to say when the two disagree.
let chartTrend = null;
function drawRecent() {
  const d = state.data, p = $('recent');
  const k = key();
  if (!d || !d.clim || !d.past5) { p.hidden = true; return; }
  if (!(k in d.past5Count)) d.past5Count[k] = L.recentYears(d.clim, d.past5, k);
  const words = L.recentWords(d.past5Count[k], state.low, chartTrend);
  p.hidden = !words; p.textContent = words || '';
}

function drawChart(f) {
  chartTrend = null;
  if (!f.sum || f.x == null) { $('chartCard').hidden = true; return; }
  $('chartCard').hidden = false;
  const u = state.unit, cv = (c) => (u === 'F' ? L.toF(c) : c);
  const narrow = $('chart').clientWidth < 560; // a phone: fewer, bigger units, so the labels stay legible
  const W = narrow ? 400 : 730, H = narrow ? 300 : 260, bot = 22, left = 30, right = 6;
  const lo = Math.floor(Math.min(cv(f.sum.min), cv(f.x)) - 1), hi = Math.ceil(Math.max(cv(f.sum.max), cv(f.x)) + 1);
  const X = (y) => left + ((y - L.FROM + 0.5) / (L.TO - L.FROM + 1)) * (W - left - right);
  const t = L.trend(f.samples);
  chartTrend = t.perDecade;
  const what = state.low ? 'lows' : 'highs';
  // Drawn with the plot starting at `top`; drawn again lower when the day's label has nowhere
  // clear on its line and goes in a band above the plot instead.
  const paint = (top) => {
    const Y = (c) => top + (1 - (cv(c) - lo) / (hi - lo)) * (H - top - bot);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('role', 'img');
    const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.append(e); return e; };
    const step = hi - lo > 30 ? 10 : 5;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const y = top + (1 - (v - lo) / (hi - lo)) * (H - top - bot);
      el('line', { class: 'grid', x1: left, x2: W - right, y1: y, y2: y });
      el('text', { x: left - 4, y: y + 4, 'text-anchor': 'end' }).textContent = `${v}°`;
    }
    for (const y of narrow ? [1991, 2005, 2020] : [1991, 2000, 2010, 2020]) el('text', { x: X(y), y: H - 6, 'text-anchor': 'middle' }).textContent = y;
    const slot = (W - left - right) / (L.TO - L.FROM + 1);
    for (const s of f.samples) el('circle', { class: 'd', cx: (X(s.year) + (s.off / 16) * slot).toFixed(1), cy: Y(s.v).toFixed(1), r: narrow ? 1.8 : 2.4 });
    const mean = t.pts.map((p) => ({ x: X(p.year), y: Y(p.mean) }));
    el('path', { class: 'mean', d: mean.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('') });
    el('line', { class: 'now', x1: left, x2: W - right, y1: Y(f.x), y2: Y(f.x) });
    const lab = el('text', { class: 'lab', x: W - right - 2, y: Y(f.x) - 5, 'text-anchor': 'end' });
    lab.textContent = `${L.deg(f.x, u)} this ${L.iso(theDate()) === L.iso(today()) ? 'day' : L.weekday(theDate())}`;
    svg.setAttribute('aria-label', `${f.sum.n} past ${what} around ${L.dateWords(theDate())} in ${state.at.label}, 1991 to 2020, with this day's ${L.deg(f.x, u)}`);
    $('chart').replaceChildren(svg);
    return { el, Y, mean, lab, top };
  };
  let c = paint(10);
  // Measured in the page (the label's width in the chart's units), then kept off the average line.
  const wide = c.lab.getComputedTextLength() || c.lab.textContent.length * 7;
  const spot = L.labelSpot(c.Y(f.x), c.mean, wide, left + 4, W - right - 2, c.top, H - bot);
  if (spot.crowded) {
    // The average hugs the day's line all the way across (a day near usual often does): the
    // label goes above the plot, after a short stroke of the day's line, so nothing crosses it.
    c = paint(26);
    c.lab.setAttribute('y', '15');
    c.el('line', { class: 'now', x1: (W - right - 8 - wide - 16).toFixed(1), x2: (W - right - 8 - wide).toFixed(1), y1: 11, y2: 11 });
  } else {
    c.lab.setAttribute('x', spot.x.toFixed(1)); c.lab.setAttribute('y', spot.y.toFixed(1));
  }
  c.lab.dataset.crowded = spot.crowded;
  $('cTitle').textContent = `${state.low ? 'Lows' : 'Highs'} around ${L.dateWords(theDate())}, 1991–2020`;
  $('trend').textContent = t.perDecade == null ? ''
    : `Around this date, the yearly average of these ${what} changed by ${L.degDiff(t.perDecade, u)} a decade over the 30 years (a straight-line fit; one place's fortnight is noisy, so read it as a hint rather than a measurement).`;
}

// The last 30 days, each against its own date. Read from the archive (the same model as the
// 30 years), so unlike the week there is no gap to take off; the days the archive has not
// reached yet come from the forecast model with its gap taken off (L.fillRecent).
const monthRecord = (d) => L.fillRecent(d.recent, d.fc, { [KEYS.hi]: d.off.hi, [KEYS.lo]: d.off.lo }, [KEYS.hi, KEYS.lo, RAIN]);
function drawMonth() {
  const d = state.data, u = state.unit, what = state.low ? 'low' : 'high';
  const rec = monthRecord(d), m = L.month(d.clim, rec, key());
  if (!m.n) { $('monthCard').hidden = true; return; }
  $('monthCard').hidden = false;
  const first = m.days[0].date, last = m.days.at(-1).date;
  const strip = $('days'); strip.replaceChildren();
  // A cell is a button, and a tap, a click or a finger dragged along the strip names its day
  // in the line under it; the pick survives the unit and high/low toggles, not a new town.
  if (!m.days.some((day) => L.iso(day.date) === state.mDay)) state.mDay = null;
  for (const day of m.days) {
    const i = document.createElement('button'); i.type = 'button'; i.dataset.band = day.band;
    const k = L.iso(day.date), line = L.monthDay(day, u, what);
    i.dataset.day = k; if (day.fc) i.dataset.fc = '1'; i.title = line; i.setAttribute('aria-label', line); i.setAttribute('aria-pressed', String(k === state.mDay));
    strip.append(i);
  }
  const pick = m.days.find((day) => L.iso(day.date) === state.mDay);
  $('mDay').textContent = pick ? L.monthDay(pick, u, what) : `Tap a day for its ${what}.`;
  $('mDay').classList.toggle('hint', !pick);
  $('mTitle').textContent = `The last ${m.days.length} days, each against its own date`;
  const b = document.createElement('b'); b.textContent = `${m.above} of ${m.n}`;
  $('mSum').replaceChildren(b, ` days from ${L.dateWords(first)} to ${L.dateWords(last)} had a ${what} above the typical one for their date: ${m.warm} warmer than usual and ${m.cool} cooler than usual.`);
  strip.setAttribute('aria-label', `${m.days.length} days of ${what}s in ${state.at.label}, ${L.dateWords(first)} to ${L.dateWords(last)}: ${m.warm} warmer than usual, ${m.cool} cooler, ${m.n - m.warm - m.cool} about usual`);
  $('mFrom').textContent = L.dateWords(first); $('mTo').textContent = L.dateWords(last);
  drawMonthRain(rec);
  const fc = m.days.filter((day) => day.fc), off = d.off[state.low ? 'lo' : 'hi'];
  const filled = fc.length ? ` The record runs about a week behind, so the last ${fc.length === 1 ? 'day' : `${fc.length} days`} (striped, from ${L.dateWords(fc[0].date)}) ${fc.length === 1 ? 'is' : 'are'} the forecast model's own reading${fc.length === 1 ? '' : 's'}, with its gap of ${L.degDiff(off.by, u)} here taken off as for the week.` : '';
  const behind = L.iso(last) < L.iso(L.addDays(today(), -1)) ? ` The record runs a few days behind, so the strip ends on ${L.dateWords(last)}.` : '';
  $('mMore').textContent = `Each day's ${what} from the historical record, ranked among the 450 ${what}s of its own fortnight in 1991–2020, coloured as the week above. "Usual" is the middle 40%.${filled}${behind}`;
}

// The same card's rain: the total over the last 30 days on record, against the same days of
// each year 1991-2020. The archive's own model on both sides, so no gap to take off.
function drawMonthRain(rec) {
  const d = state.data, u = state.unit, p = $('mRain');
  const r = L.monthRain(d.clim, rec, RAIN);
  p.dataset.band = r.band;
  if (r.band === 'none') { p.hidden = true; return; }
  p.hidden = false;
  const b = document.createElement('b'); b.textContent = L.amount(r.x, u);
  const gap = r.had < r.days ? ` (${r.days - r.had} of the ${r.days} days have no record and are left out of every year)` : '';
  const same = r.n - r.less - r.more;
  const fc = r.fc ? ` The last ${r.fc === 1 ? 'day is' : `${r.fc} days are`} the forecast model's, as it stands.` : '';
  p.replaceChildren('Rain: ', b, ` from ${L.dateWords(r.first)} to ${L.dateWords(r.last)}${gap}, ${r.words}. The same days brought less in ${r.less} of the ${r.n} years 1991–2020${same ? `, as much in ${same}` : ''} and more in ${r.more}; the median was ${L.amount(r.median, u)}.${fc}`);
}

function draw() {
  $('hi').setAttribute('aria-pressed', String(!state.low));
  $('lo').setAttribute('aria-pressed', String(state.low));
  $('unit').textContent = `°${state.unit}`;
  $('unit').setAttribute('aria-label', `Show °${state.unit === 'C' ? 'F' : 'C'}`);
  if (!state.data) return;
  drawWeek();
  if (!state.data.clim) { drawCard(); $('chartCard').hidden = true; $('monthCard').hidden = true; $('rain').hidden = true; $('snow').hidden = true; $('wind').hidden = true; sync(); return; }
  drawChart(drawCard());
  drawRain(theDate());
  drawSnow(theDate());
  drawWind(theDate());
  drawMonth();
  drawRecent();
  sync();
}

// Share the shown day. A phone gets its share sheet, a mouse the clipboard (as Which Way
// Next does); read at click time as well as at render, so the label and the action agree.
// Where the clipboard refuses, the text itself is shown to copy by hand.
const sheet = () => matchMedia('(pointer: coarse)').matches && typeof navigator.share === 'function';
function noShare() { state.shown = null; $('shareRow').hidden = true; }
async function share() {
  const s = state.shown;
  if (!s) return;
  const text = L.shareText(s), url = new URL(L.shareQuery(s), location.href.split(/[?#]/)[0]).href;
  if (sheet()) {
    try { await navigator.share({ title: 'For the Date', text, url }); $('shared').textContent = ''; return; }
    catch (e) { if (e && e.name === 'AbortError') return; } // dismissed; anything else falls back to copying
  }
  try { await navigator.clipboard.writeText(`${text}\n${url}`); $('shared').textContent = 'Copied.'; }
  catch { $('shared').textContent = `${text} ${url}`; }
}

function setDate(k) {
  state.date = k && L.iso(k) !== L.iso(today()) ? k : null;
  draw();
}

// Open-Meteo's limit for the minute (clim-logic.js limitOf): wait it out where the reader can
// see it, keeping whatever is drawn, then ask again on its own, LIMIT_TRIES times at most.
let limitTimer = null;
function waitOut(place, tries, kept) {
  if (!kept) {
    state.data = null; $('week').replaceChildren(); $('chartCard').hidden = true;
    $('big').replaceChildren(Object.assign(document.createElement('span'), { className: 'msg' }));
  }
  let left = L.LIMIT_WAIT;
  const tick = () => {
    if (state.at !== place) return; // a later pick won
    if (left <= 0) { state.climWait = null; choose(place, tries + 1); return; }
    state.climWait = left;
    const m = $('big').querySelector('.msg');
    if (m) m.textContent = L.limitWords('minute', left);
    left -= 1; limitTimer = setTimeout(tick, 1000);
  };
  tick();
}
const tryAgain = (id) => {
  const b = document.createElement('button'); b.type = 'button'; b.id = id; b.textContent = 'Try again';
  b.addEventListener('click', () => choose(state.at));
  return b;
};
const failWords = (e, what) => (e.limit ? L.limitWords(e.limit) : `Could not ${what} (${e.message}). `);

async function choose(place, tries = 0) {
  clearTimeout(limitTimer); state.climWait = null;
  state.at = place; $('at').value = place.label;
  const asked = place.label;
  state.climFailed = null;
  $('head').textContent = place.label;
  $('big').replaceChildren(Object.assign(document.createElement('span'), { className: 'msg', textContent: 'Fetching 30 years of weather…' }));
  $('facts').hidden = true; $('weekKey').hidden = true; $('rain').hidden = true; $('snow').hidden = true; $('wind').hidden = true; $('monthCard').hidden = true; $('more').textContent = ''; state.mDay = null; noShare();
  const show = (data) => {
    state.data = data;
    const week = weekOf(data.fc).map(L.iso);
    if (state.date && !week.includes(L.iso(state.date))) state.date = null;
    draw();
  };
  let early = null;
  try {
    const p = load(place);
    const q = await p.quick;
    if (state.at.label !== asked) return; // a later pick won
    // The forecast first, unless the 30 years are already in (kept in Cache Storage, or a
    // town picked before): then there is nothing to wait for and no half page to flash.
    if (!p.climIn) { show(q); early = q; }
    const data = await p.full;
    if (state.at.label !== asked) return;
    show(data);
    loadSnow(place, data).then(() => { if (state.data === data) drawSnow(theDate()); });
    loadRecent(place, data).then(() => { if (state.data === data) drawRecent(); });
  } catch (e) {
    if (state.at.label !== asked) return;
    // The week is drawn and only the 30 years failed: keep the week, say so, offer a retry
    // (load() has dropped the failed record, so a retry asks again).
    const kept = !!early && state.data === early;
    if (e.limit === 'minute' && tries < L.LIMIT_TRIES) { waitOut(place, tries, kept); return; }
    if (kept) { state.climFailed = failWords(e, 'fetch the 30 years to compare it with'); draw(); return; }
    state.data = null; $('week').replaceChildren(); $('weekKey').hidden = true; $('chartCard').hidden = true; $('rain').hidden = true; $('snow').hidden = true; $('wind').hidden = true; $('monthCard').hidden = true;
    $('big').replaceChildren(Object.assign(document.createElement('span'), { className: 'msg', textContent: failWords(e, 'reach Open-Meteo') }), tryAgain('again'));
  }
}

// ---- the town box (as in Daylight) ----------------------------------------------------

function combo(boxId, listId, onPick) {
  const box = $(boxId), ul = $(listId);
  let opts = [], active = -1;
  const close = () => { opts = []; active = -1; ul.hidden = true; box.setAttribute('aria-expanded', 'false'); box.removeAttribute('aria-activedescendant'); };
  const drawOpts = () => {
    ul.replaceChildren();
    opts.forEach((p, i) => {
      const li = document.createElement('li');
      li.id = `${listId}${i}`; li.setAttribute('role', 'option'); li.dataset.i = i;
      li.setAttribute('aria-selected', String(i === active));
      li.textContent = L.placeLabel(p);
      const typed = box.value.split(',')[0].trim();
      if (!L.fold(p[L.P.NAME]).startsWith(L.fold(typed))) li.append(Object.assign(document.createElement('span'), { className: 'aka', textContent: ` \u00b7 also \u201c${typed}\u201d` }));
      ul.append(li);
    });
    if (!opts.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = MORE || 'No town by that name. Try a bigger place nearby.'; ul.append(li); }
    ul.hidden = false;
    box.setAttribute('aria-expanded', 'true');
    if (active >= 0) { box.setAttribute('aria-activedescendant', `${listId}${active}`); $(`${listId}${active}`).scrollIntoView({ block: 'nearest' }); }
  };
  const pick = (p) => { close(); onPick(L.toPlace(p, ZONES)); };
  box.addEventListener('input', () => {
    if (!box.value.trim()) { close(); return; }
    altAsked ||= getData('data/alt.json').then((d) => { ALT = d; if (document.activeElement === box && box.value.trim()) box.dispatchEvent(new Event('input')); }, () => {});
    opts = L.matchPlaces(PLACES, box.value, 8, altFor(PLACES)); active = opts.length ? 0 : -1; drawOpts();
  });
  box.addEventListener('keydown', (e) => {
    if (ul.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!opts.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length; drawOpts(); e.preventDefault();
    } else if (e.key === 'Enter') { if (opts[active]) pick(opts[active]); e.preventDefault(); }
    else if (e.key === 'Escape') { close(); e.preventDefault(); }
  });
  ul.addEventListener('mousedown', (e) => e.preventDefault());
  ul.addEventListener('click', (e) => { const i = e.target.closest('li[data-i]')?.dataset.i; if (i != null && opts[i]) pick(opts[i]); });
  return { close, box };
}

function wire() {
  const a = combo('at', 'atList', (p) => { state.date = null; $('nearNote').textContent = ''; keep(p.label); choose(p); });
  $('nearMe').addEventListener('click', nearMe);
  a.box.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== a.box) { a.close(); a.box.value = state.at.label; } }, 150));
  const pickDay = (e) => {
    const c = (e.clientX != null && e.type !== 'click' ? document.elementFromPoint(e.clientX, e.clientY) : e.target)?.closest?.('#days button');
    if (c && c.dataset.day !== state.mDay) { state.mDay = c.dataset.day; drawMonth(); }
  };
  $('days').addEventListener('click', pickDay);
  $('days').addEventListener('pointerdown', pickDay);
  $('days').addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'touch') pickDay(e); });
  $('hi').addEventListener('click', () => { state.low = false; draw(); });
  $('lo').addEventListener('click', () => { state.low = true; draw(); });
  $('share').addEventListener('click', share);
  $('unit').addEventListener('click', () => { state.unit = state.unit === 'C' ? 'F' : 'C'; draw(); });
}

// The first screen draws from data/seed.json (the biggest town in each zone plus the
// fallbacks: ~15 KB gzipped, preloaded by index.html) instead of waiting on all of places.json (~770 KB, measured
// 6.8 s before anything drew on Lighthouse's phone profile). The full list follows for
// search. A link naming a town the seed lacks waits for the full list, so a shared link
// never opens on the wrong town.
const getData = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
function loadPlaces(wanted) {
  // The full list starts only once the seed is in: on a slow link the two would split it.
  const seed = getData('data/seed.json');
  const full = seed.then(() => getData('data/places.json'), () => getData('data/places.json'));
  full.catch(() => {});
  return seed.then(
    (seed) => (wanted.some((l) => l && !L.placeByLabel(seed.places, l)) ? full.then((d) => [d, null]) : [seed, full]),
    () => full.then((d) => [d, null]));
}
// Swap the full list in when it lands: search then covers every town, and an open list redraws.
function swapIn(rest, redraw) {
  if (!rest) return;
  MORE = 'Still loading the full list of towns…';
  const reopen = () => { const a = document.activeElement; if (a && a.getAttribute('role') === 'combobox' && a.value.trim()) a.dispatchEvent(new Event('input')); };
  rest.then((d) => { PLACES = d.places; MORE = null; reopen(); if (redraw) redraw(); },
    () => { MORE = 'Could not load the full list of towns, so only big cities can be found. Reload to try again.'; reopen(); });
}

// The browser's position never leaves the page: it only picks the nearest town in the list.
const kmWords = (km) => (km < 10 ? `${km.toFixed(1)}\u00a0km` : `${Math.round(km).toLocaleString('en-US')}\u00a0km`);
function nearMe() {
  const note = $('nearNote');
  if (!navigator.geolocation) { note.textContent = 'This browser cannot share its location. Type your town instead.'; return; }
  note.textContent = 'Finding you…';
  navigator.geolocation.getCurrentPosition(async (pos) => {
    let d;
    try { d = await FULL; } catch { note.textContent = 'Could not load the full list of towns. Reload to try again.'; return; }
    const r = L.nearest(d.places, pos.coords.latitude, pos.coords.longitude);
    if (!r) return;
    const place = L.toPlace(r[0], d.zones);
    keep(place.label); state.date = null;
    note.textContent = `Nearest town of 15,000+ people: ${kmWords(r[1])} from you${r[1] > 30 ? ', so your own weather may differ from its forecast' : ''}.`;
    choose(place);
  }, (e) => {
    note.textContent = e && e.code === 1 ? 'Location is turned off for this page. Type your town instead.'
      : 'Could not find your location. Type your town instead.';
  }, { timeout: 15000, maximumAge: 600000 });
}

async function main() {
  DEF_UNIT = L.unitFor(navigator.language);
  const want = L.decodeState(location.search);
  let doc, rest;
  const kept = saved();
  try { [doc, rest] = await loadPlaces([want.at, kept]); } catch (e) { $('big').textContent = `Could not load the list of towns (${e.message}). Reload to try again.`; return; }
  PLACES = doc.places; ZONES = doc.zones; FULL = rest || Promise.resolve(doc); FULL.catch(() => {});
  const find = (label) => { const p = label && L.placeByLabel(PLACES, label); return p ? L.toPlace(p, ZONES) : null; };
  let mine = null;
  try { mine = L.biggestIn(PLACES, ZONES, Intl.DateTimeFormat().resolvedOptions().timeZone); } catch { /* no zone: London */ }
  state.date = want.date; state.low = want.low; state.unit = want.unit || DEF_UNIT;
  wire();
  draw();
  swapIn(rest);
  await choose(find(L.startLabel(want.at, kept, mine && L.placeLabel(mine), (l) => !!find(l))));
}
main();
