// node site/clim-logic.test.mjs — the window, percentile and trend against values computed
// independently in Python (fixtures/facts.py) from a real Open-Meteo archive download, then
// the page's small logic, then the shipped towns. Exit 1 on any failure.
//   test/plant.sh   # mutates a copy of the logic; each mutant must FAIL this suite
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const L = await import(process.env.LOGIC ? pathToFileURL(process.env.LOGIC).href : './clim-logic.js');
const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// --- bounded date walks --------------------------------------------------------------
// Every date walk below advances with L.addDays -- a function under mutation -- so the
// loop's own exit condition IS the mutant. Break addDays and the condition never goes
// false: the suite hangs with its failures still in the buffer, bin/mutate sees only a
// timeout, and mutwatch books a mutant this suite genuinely CAUGHT as UNSCORED -- coverage
// nobody earned (projects/mutation-audit/NOTES.md, 2026-12-26; clim-logic was the worst
// case in the sandbox at 10 such loops, per mutation-audit/selfdriven.py).
// The step count is independent of the date maths, so no date mutant can defeat it, and it
// THROWS rather than breaking: a break would silently shorten the reference arrays and
// weaken every check built on them, while a throw exits non-zero, which is exactly a kill.
// 20000 against a MEASURED largest real walk of 11,020 steps (1990-12-01..2021-01-31, the
// 30-year synthetic record) -- measured with CLIM_WALK_REPORT=1, not estimated: the sibling
// fix in whos-off shipped a cap sized by estimate and its control failed to fire because the
// real walk was half the guess. Controls for this bound are in NOTES.md.
const WALK_CAP = Number(process.env.CLIM_WALK_CAP || 20000);
let WALK_MAX = 0;
const stepping = () => {
  let n = 0;
  return (k, by = 1) => {
    if (++n > WALK_CAP) throw new Error(`walk exceeded ${WALK_CAP} steps: a date primitive under test is not advancing`);
    if (n > WALK_MAX) WALK_MAX = n;
    return L.addDays(k, by);
  };
};
if (process.env.CLIM_WALK_REPORT) process.on('exit', () => console.error('WALK_MAX', WALK_MAX));


let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
// JSON.stringify writes NaN and +-Infinity as null, which would let a NaN pass for a deliberate
// null (it hid a live mutant in daily-ngrams); J() tags non-finite numbers instead.
const J = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? `#${x}` : x));
const eq = (name, a, b) => ok(name, J(a) === J(b), `got ${J(a)} want ${J(b)}`);
const near = (name, a, b, tol = 1e-9) => ok(name, a != null && Math.abs(a - b) <= tol, `got ${a} want ${b}`);

// --- against Python, on Palo Alto's real archive (fixtures exist only in the source tree) --
const FX = here('../fixtures/');
if (existsSync(FX + 'facts.json')) {
  const facts = JSON.parse(readFileSync(FX + 'facts.json', 'utf8'));
  const clim = JSON.parse(readFileSync(FX + 'palo-alto-clim.json', 'utf8')).daily;
  eq('the fixture is the range the page asks for', [clim.time[0], clim.time.at(-1)], [L.climRange().start, L.climRange().end]);
  for (const [name, key, md] of [['oct26_hi', 'temperature_2m_max', [10, 26]], ['oct26_lo', 'temperature_2m_min', [10, 26]],
    ['feb29_hi', 'temperature_2m_max', [2, 29]], ['jan2_hi', 'temperature_2m_max', [1, 2]], ['dec31_lo', 'temperature_2m_min', [12, 31]]]) {
    const f = facts[name], w = L.sameDates(clim, key, md), s = L.summary(w), t = L.trend(w);
    eq(`${name}: ${f.n} days`, w.length, f.n);
    eq(`${name}: years`, [w[0].year, w.at(-1).year], f.years);
    eq(`${name}: min and max`, [s.min, s.max], [f.min, f.max]);
    near(`${name}: mean`, s.mean, f.mean);
    near(`${name}: median`, s.median, f.median);
    near(`${name}: percentile of ${f.x}`, L.percentile(w, f.x), f.pct);
    near(`${name}: per decade`, t.perDecade, f.perDecade);
    eq(`${name}: 30 yearly means`, t.pts.length, 30);
  }
  const fc = JSON.parse(readFileSync(FX + 'palo-alto-forecast.json', 'utf8')).daily;
  const rc = JSON.parse(readFileSync(FX + 'palo-alto-recent.json', 'utf8')).daily;
  for (const k of ['max', 'min']) {
    const o = L.offset(fc, rc, `temperature_2m_${k}`), f = facts[`offset_${k}`];
    near(`offset ${k}`, o.by, f.by); eq(`offset ${k} days`, o.n, f.n);
  }
  for (const [name, md] of [['rain_oct26', [10, 26]], ['rain_oct28', [10, 28]], ['rain_jan15', [1, 15]], ['rain_jul15', [7, 15]]]) {
    const f = facts[name], r = L.rain(L.sameDates(clim, 'precipitation_sum', md), f.x);
    eq(`${name}: ${f.wet} of ${f.n} days wet`, [r.n, r.wet], [f.n, f.wet]);
    near(`${name}: share wet`, r.pWet, f.pWet);
    if (f.x >= L.WET && f.rank != null) near(`${name}: rank of ${f.x} mm among wet days`, r.rank, f.rank);
    if (f.wetMedian != null) near(`${name}: median wet day`, r.wetSum.median, f.wetMedian);
  }
  // Palo Alto, about 9% of late-October days wet: a dry day is usual, 12 mm is not.
  eq('rain: dry 26 Oct is usual', L.rain(L.sameDates(clim, 'precipitation_sum', [10, 26]), 0).band, 'dry');
  eq('rain: 12 mm on 28 Oct is unusual', L.rain(L.sameDates(clim, 'precipitation_sum', [10, 28]), 12).band, 'wet-rare');
  eq('rain: 10 mm on 15 Jan (25% wet) is usual', L.rain(L.sameDates(clim, 'precipitation_sum', [1, 15]), 10).band, 'wet');
  const jul = L.rain(L.sameDates(clim, 'precipitation_sum', [7, 15]), 3);
  eq('rain: a wet 15 July with no wet day in 30 years has no rank, and is unusual', [jul.band, jul.rank, jul.wetSum], ['wet-rare', null, null]);
  // The last 30 days (ftd-month), against Python on the same recent archive.
  for (const k of ['max', 'min']) {
    const m = L.month(clim, rc, `temperature_2m_${k}`), f = facts[`month_${k}`];
    eq(`month ${k}: first and last day`, [L.iso(m.days[0].date), L.iso(m.days.at(-1).date)], [f.first, f.last]);
    eq(`month ${k}: ${f.n} days, ${f.above} above the median, ${f.warm} warm, ${f.cool} cool`, [m.n, m.above, m.warm, m.cool], [f.n, f.above, f.warm, f.cool]);
    ok(`month ${k}: every percentile`, m.days.every((d, i) => Math.abs(d.pct - f.pcts[i]) < 1e-9), JSON.stringify(m.days.map((d) => d.pct).slice(0, 4)));
  }
  // 2021-2025 (ftd-recent), against Python on the recorded 2021-25 archive (source tree only).
  if (existsSync(FX + 'palo-alto-2021-25.json') && facts.recent_max) {
    const r5 = JSON.parse(readFileSync(FX + 'palo-alto-2021-25.json', 'utf8')).daily;
    eq('recent: the fixture is the range the page asks for', [r5.time[0], r5.time.at(-1)], [L.recentRange().start, L.recentRange().end]);
    for (const k of ['max', 'min']) {
      const r = L.recentYears(clim, r5, `temperature_2m_${k}`), f = facts[`recent_${k}`];
      eq(`recent ${k}: ${f.n} days, ${f.warm} warm, ${f.cool} cool`, [r.n, r.warm, r.cool, r.enough], [f.n, f.warm, f.cool, true]);
      const i = r5.time.indexOf('2024-02-29');
      near(`recent ${k}: 29 Feb 2024 against its 450`, L.percentile(L.sameDates(clim, `temperature_2m_${k}`, [2, 29]), r5[`temperature_2m_${k}`][i]), f.feb29);
    }
    eq('recent: the words, highs', L.recentWords(L.recentYears(clim, r5, 'temperature_2m_max'), false), 'In 2021–2025, 31% of days here were warmer than usual for their date and 27% cooler (in 1991–2020 itself, about 30% and 30%, by design).');
    eq('recent: the words, lows', L.recentWords(L.recentYears(clim, r5, 'temperature_2m_min'), true), 'In 2021–2025, 29% of nights here were warmer than usual for their date and 24% cooler (in 1991–2020 itself, about 30% and 30%, by design).');
  }
  // The last 30 days' rain (ftd-rain-month), against Python on the same archives.
  {
    const r = L.monthRain(clim, rc, 'precipitation_sum'), f = facts.month_rain;
    eq('month rain: first and last day', [L.iso(r.first), L.iso(r.last)], [f.first, f.last]);
    near('month rain: the total', r.x, f.x);
    eq(`month rain: ${f.n} years, ${f.less} with less and ${f.more} with more`, [r.n, r.less, r.more], [f.n, f.less, f.more]);
    near('month rain: the median year', r.median, f.median);
    eq('month rain: Palo Alto, 22 of 30 drier, is about usual', r.band, 'usual');
  }
} else console.log('(fixtures not present: the Python cross-check is skipped)');

// --- the window, by hand -----------------------------------------------------------------
{
  // A synthetic archive where every day's value is its own day of the month: the window
  // for 3 March in each year is 24 Feb..10 March, so it must hold 24..28/29 and 1..10.
  const time = [], v = [];
  for (let k = [2000, 2, 1], nx_k = stepping(); k[0] === 2000 && k[1] <= 3; k = nx_k(k)) { time.push(L.iso(k)); v.push(k[2]); }
  const w = L.sameDates({ time, v }, 'v', [3, 3], { from: 2000, to: 2000 });
  eq('window is 15 days centred on the date', w.map((s) => s.v), [25, 26, 27, 28, 29, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  eq('window offsets run -7..7', [w[0].off, w.at(-1).off], [-7, 7]);
  const nul = L.sameDates({ time, v: v.map((x, i) => (i === 31 ? null : x)) }, 'v', [3, 3], { from: 2000, to: 2000 });
  eq('a null is skipped, not counted as zero', nul.length, 14);
  // 29 Feb in a year without one: centred on the 28th, still 15 days.
  const t2 = [], v2 = [];
  for (let k = [2001, 2, 1], nx_k = stepping(); k[1] <= 3; k = nx_k(k)) { t2.push(L.iso(k)); v2.push(k[1] * 100 + k[2]); }
  const w2 = L.sameDates({ time: t2, v: v2 }, 'v', [2, 29], { from: 2001, to: 2001 });
  eq('29 Feb in 2001 centres on the 28th', [w2.length, w2[7].v], [15, 228]);
  const t3 = [], v3 = [];
  for (let k = [1900, 2, 20], nx_k = stepping(); k[1] <= 3; k = nx_k(k)) { t3.push(L.iso(k)); v3.push(k[1] * 100 + k[2]); }
  eq('1900 had no 29 Feb (century rule)', L.sameDates({ time: t3, v: v3 }, 'v', [2, 29], { from: 1900, to: 1900 })[7].v, 228);
  eq('sampleDate: 29 Feb, 1900 is the 28th', L.sampleDate({ year: 1900, off: 0 }, [2, 29]), [1900, 2, 28]);
  eq('sampleDate: 29 Feb, 2001, three days on', L.sampleDate({ year: 2001, off: 3 }, [2, 29]), [2001, 3, 3]);
  eq('sampleDate: 29 Feb, 2004', L.sampleDate({ year: 2004, off: 0 }, [2, 29]), [2004, 2, 29]);
  eq('sampleDate: across the year end', L.sampleDate({ year: 2020, off: 5 }, [12, 30]), [2021, 1, 4]);
}

// --- percentile, verdict ------------------------------------------------------------------
{
  const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => ({ v }));
  eq('percentile: below all', L.percentile(s, 0), 0);
  eq('percentile: above all', L.percentile(s, 11), 100);
  eq('percentile: a tie counts half', L.percentile(s, 5), 45);
  eq('percentile: between', L.percentile(s, 5.5), 50);
  eq('percentile of nothing', L.percentile([], 3), null);
  const sum = L.summary(s);
  eq('summary', [sum.n, sum.min, sum.max, sum.median, sum.mean], [10, 1, 10, 5.5, 5.5]);
  near('p90 interpolates', sum.p90, 9.1);
  eq('verdict: equal to the coldest is not a record', L.verdict(5, 1, sum).band, 'much-cooler');
  eq('verdict: just over each line', [30.5, 10.5].map((p) => L.verdict(p, 5, sum).band), ['usual', 'cooler']);
  eq('verdict: no percentile or no record is none', [L.verdict(null, 5, sum).band, L.verdict(50, 5, null).band], ['none', 'none']);
  // Days tie at 0.1°: the warmest and coldest named are the first such day in the record.
  const tied = L.summary([{ year: 2000, v: 5 }, { year: 2001, v: 9 }, { year: 2002, v: 9 }, { year: 2003, v: 1 }, { year: 2004, v: 1 }]);
  eq('ties: the first warmest and coldest', [tied.warm.year, tied.cold.year], [2001, 2003]);
  eq('verdict: record warm', L.verdict(100, 11, sum).band, 'record-warm');
  eq('verdict: equal to the warmest is not a record', L.verdict(95, 10, sum).band, 'much-warmer');
  eq('verdict: record cold', L.verdict(0, 0, sum).band, 'record-cold');
  eq('verdict: 90 is much warmer', L.verdict(90, 9.5, sum).band, 'much-warmer');
  eq('verdict: 85 is only warmer', L.verdict(85, 9, sum).band, 'warmer');
  eq('verdict: 70 is warmer', L.verdict(70, 7.5, sum).band, 'warmer');
  eq('verdict: 50 is usual', L.verdict(50, 5.5, sum).band, 'usual');
  eq('verdict: 30 is cooler', L.verdict(30, 3.5, sum).band, 'cooler');
  eq('verdict: 10 is much cooler', L.verdict(10, 1.5, sum).band, 'much-cooler');
  ok('verdict: record words name the count', /any of the 10 past days/.test(L.verdict(100, 11, sum).words));
}

// --- offset -----------------------------------------------------------------------------
{
  const days = Array.from({ length: 12 }, (_, i) => L.iso(L.addDays([2026, 10, 1], i)));
  const fc = { time: days, t: days.map((_, i) => 10 + i) };
  const ar = { time: days, t: days.map((_, i) => 9 + i) };
  eq('offset: forecast 1° warm', L.offset(fc, ar, 't'), { by: 1, n: 12 });
  const holes = { time: days, t: days.map((_, i) => (i < 3 ? null : 9 + i)) };
  eq('offset: too few shared days is flagged, not used', L.offset(fc, holes, 't'), { by: 0, n: 9, short: true });
  eq('offset: NaN on either side is not a shared day', [L.offset({ ...fc, t: fc.t.map((v, i) => (i ? v : NaN)) }, ar, 't').n, L.offset(fc, { ...ar, t: ar.t.map((v, i) => (i ? v : NaN)) }, 't').n], [11, 11]);
  const shifted = { time: days.slice(2), t: days.slice(2).map((_, i) => 12 + i) }; // same values, matched by date
  eq('offset: matched by date, not position', L.offset(fc, { time: [...shifted.time, '2026-10-13'], t: [...shifted.t, 0] }, 't'), { by: 0, n: 10 });
}

// --- trend ------------------------------------------------------------------------------
{
  const s = [];
  for (let y = 2000; y <= 2009; y++) for (let k = 0; k < 3; k++) s.push({ year: y, v: (y - 2000) * 0.2 + k });
  near('trend: 0.2°/yr is 2°/decade', L.trend(s).perDecade, 2);
  eq('trend: too few years', L.trend(s.filter((x) => x.year < 2002)).perDecade, null);
  near('trend: three years are enough', L.trend(s.filter((x) => x.year < 2003)).perDecade, 2);
  eq('trend: each year\'s mean, in year order whatever the input order', L.trend([...s].reverse()).pts.slice(0, 2).map((p) => [p.year, +p.mean.toFixed(6)]), [[2000, 1], [2001, 1.2]]);
}

// --- units, words, URL --------------------------------------------------------------------
eq('deg C', L.deg(20.4, 'C'), '20°C');
eq('deg F', L.deg(20, 'F'), '68°F');
eq('deg F rounds', L.deg(-40, 'F'), '-40°F');
eq('a difference scales and keeps its sign', [L.degDiff(1.2, 'C'), L.degDiff(-1, 'F'), L.degDiff(0, 'C')], ['+1.2°C', '−1.8°F', '±0.0°C']);
eq('a difference under one degree is still positive', [L.degDiff(0.5, 'C'), L.degDiff(-0.5, 'C')], ['+0.5°C', '−0.5°C']);
// A zero rounding is said in words, never as ±0.0 (Tromsø lows, 2026-12-14). Edges: 0.05 °C
// prints +0.1 (toFixed rounds the binary 0.05000000000000000277 up), 0.04 prints ±0.0; in °F
// the cutoff is 0.05/1.8 = 0.0278 °C, so 0.03 °C is a +0.1°F trend and 0.02 °C is not.
eq('nilDiff at each rounding edge', [L.nilDiff(0, 'C'), L.nilDiff(0.04, 'C'), L.nilDiff(-0.04, 'C'), L.nilDiff(0.05, 'C'), L.nilDiff(-0.06, 'C'), L.nilDiff(0.02, 'F'), L.nilDiff(0.03, 'F'), L.nilDiff(0.04, 'F')], [true, true, true, false, false, true, false, false]);
eq('a flat trend is said in words', [L.trendWords(0.02, 'C'), L.trendWords(-0.01, 'F'), L.trendWords(0.7, 'C'), L.trendWords(-0.5, 'F')],
  ['hardly changed (by less than 0.05°C a decade)', 'hardly changed (by less than 0.05°F a decade)', 'changed by +0.7°C a decade', 'changed by −0.9°F a decade']);
// The Fahrenheit edge sits at c = 0.05 * 5/9 = 0.027777..., which is NOT a round number.
// The F cases on the "each rounding edge" line above (0.02, 0.03, 0.04) all sit clear of
// it, so the 9/5 factor could move a long way without any of them noticing -- the
// format-helper boundary trap: the test picked round values, not the edge. mutwatch found
// exactly that on 2026-12-26: `9 -> 10` on nilDiff's own line SURVIVED, and the
// equivalence sweep called it "same" because no input of its ever landed in the band.
// It is not equivalent. For 0.025 <= c < 0.027778 the mutant reports "not nil", and
// trendWords then takes the other arm and prints "changed by \u00b10.0\u00b0F a decade" -- precisely
// the glitch nilDiff was written to prevent (Tromso lows, 2026-12-14, see its comment).
// The pair straddles the edge so the factor is pinned from BOTH sides: 9->10 makes 0.0277
// read false, 9->8 makes 0.0278 read true. Values verified against (c*9)/5 to 6 places.
eq('nilDiff pins the 9/5 factor at the real F edge, both sides',
  [L.nilDiff(0.0277, 'F'), L.nilDiff(0.0278, 'F')], [true, false]);
// And the same thing where a reader would see it, not just in the predicate.
eq('a trend inside the F edge band is still said in words, never as \u00b10.0',
  [L.trendWords(0.0262, 'F')], ['hardly changed (by less than 0.05\u00b0F a decade)']);
eq('a nil model gap leaves the forecast as it stands', L.gapWords({ n: 55, by: 0.01, raw: 30.2, x: 30.19 }, 'C'),
  "Over the last 55 days the forecast model and the record agreed here to within 0.05°C, so the forecast's 30°C is used as it stands.");
eq('a real model gap is stated and taken off', L.gapWords({ n: 55, by: 1.1, raw: 20.6, x: 19.5 }, 'F'),
  "Over the last 55 days the forecast model ran +2.0°F against the record here, so the forecast's 69°F is read as 67°F.");
eq('the strip names a gap only when there is one', [L.fillWords(0, 'C'), L.fillWords(3.17, 'F')],
  ['with no gap to take off here (the two models agreed)', 'with its gap of +5.7°F here taken off as for the week']);
eq('unit: en-US is F', L.unitFor('en-US'), 'F');
eq('unit: bare en is F (the US is its likely region)', L.unitFor('en'), 'F');
eq('unit: en-GB is C', L.unitFor('en-GB'), 'C');
eq('unit: rubbish is C', L.unitFor('!!'), 'C');
eq('dateWords', L.dateWords([2026, 10, 26]), '26 October');
eq('weekday', L.weekday([2026, 10, 26]), 'Mon');
eq('climRange', L.climRange(), { start: '1990-12-25', end: '2021-01-07' });
eq('sameDates skips a NaN day', L.sameDates({ time: ['2000-10-26', '2000-10-27'], t: [NaN, 4] }, 't', [10, 26], { half: 1, from: 2000, to: 2000 }).map((x) => x.v), [4]);
eq('another day, same month or same day of the month, is in the URL', [L.encodeState({ at: 'X', date: [2026, 10, 27], today: [2026, 10, 26], unit: 'C', defUnit: 'C' }), L.encodeState({ at: 'X', date: [2026, 11, 26], today: [2026, 10, 26], unit: 'C', defUnit: 'C' })], ['?at=X&d=2026-10-27', '?at=X&d=2026-11-26']);
eq('names are cut at 120', L.decodeState('?at=' + 'y'.repeat(130)).at.length, 120);
{
  const s = L.encodeState({ at: 'Reykjavík, Capital Region, Iceland', date: [2026, 10, 28], today: [2026, 10, 26], low: true, unit: 'F', defUnit: 'C' });
  eq('encode', s, '?at=Reykjav%C3%ADk%2C+Capital+Region%2C+Iceland&d=2026-10-28&lo=1&u=F');
  eq('decode', L.decodeState(s), { at: 'Reykjavík, Capital Region, Iceland', date: [2026, 10, 28], low: true, unit: 'F' });
  eq('encode: today and the default unit drop out', L.encodeState({ at: 'X', date: [2026, 10, 26], today: [2026, 10, 26], low: false, unit: 'C', defUnit: 'C' }), '?at=X');
  eq('decode: a bad date and unit are dropped', L.decodeState('?d=2026-02-30&u=K'), { at: null, date: null, low: false, unit: null });
}

// --- rain, by hand ---------------------------------------------------------------------------
{
  const S = (vs) => vs.map((v, i) => ({ year: 2000 + i, off: 0, v }));
  const r = L.rain(S([0, 0, 2.5, 2.4, 10, 0, 0, 0, 0, 0]), 10);
  eq('2.5 mm counts as wet, 2.4 does not', r.wet, 2);
  near('a tie with the wettest counts half', r.rank, 75);
  eq('wet share exactly 20% is not rare', r.band, 'wet');
  eq('wet share under 20% is rare', L.rain(S([0, 0, 0, 0, 0, 0, 0, 0, 0, 3]), 5).band, 'wet-rare');
  eq('dry share under 20% is rare', L.rain(S([3, 3, 3, 3, 3, 3, 3, 3, 3, 0]), 0).band, 'dry-rare');
  eq('dry share exactly 20% is not rare', L.rain(S([3, 3, 3, 3, 3, 3, 3, 3, 0, 0]), 0).band, 'dry');
  eq('no forecast: none', L.rain(S([0, 3]), null).band, 'none');
  eq('no record: none', L.rain([], 3).band, 'none');
  eq('mm under 10 to one place', L.amount(2.54, 'C'), '2.5 mm');
  eq('mm from 10 whole', L.amount(12.4, 'C'), '12 mm');
  eq('exactly 10 mm is whole, not 10.0', L.amount(10, 'C'), '10 mm');
  eq('10.5 mm rounds up', L.amount(10.5, 'C'), '11 mm');
  eq('inches where the page is in °F', L.amount(L.WET, 'F'), '0.10 in');
  eq('an inch is 25.4 mm', L.amount(25.4, 'F'), '1.00 in');
  eq('a trace under 2.5 mm is a dry day', L.rain(S([3, 3, 3, 3, 3, 3, 3, 3, 3, 0]), 1.2).band, 'dry-rare');
}

// --- snow, against Python (Palo Alto never snows; Reykjavik does) and by hand --------------
if (existsSync(FX + 'facts.json')) {
  const facts = JSON.parse(readFileSync(FX + 'facts.json', 'utf8'));
  const towns = { pa: JSON.parse(readFileSync(FX + 'palo-alto-clim.json', 'utf8')).daily, rk: JSON.parse(readFileSync(FX + 'reykjavik-snow.json', 'utf8')).daily };
  eq('the snow fixture is the range the page asks for', [towns.rk.time[0], towns.rk.time.at(-1)], [L.climRange().start, L.climRange().end]);
  for (const town of ['pa', 'rk']) for (const [name, md] of [['oct26', [10, 26]], ['oct26s', [10, 26]], ['oct28', [10, 28]], ['jan15', [1, 15]], ['mar1', [3, 1]]]) {
    const f = facts[`snow_${town}_${name}`], r = L.snow(L.sameDates(towns[town], 'snowfall_sum', md), f.x);
    eq(`snow ${town} ${name}: ${f.snowy} of ${f.n} snowy`, [r.n, r.snowy], [f.n, f.snowy]);
    near(`snow ${town} ${name}: share`, r.pSnowy, f.pSnowy);
    if (f.x >= L.SNOWY && f.rank != null) near(`snow ${town} ${name}: rank of ${f.x} cm`, r.rank, f.rank);
  }
  for (const k of ['oct26', 'jan15', 'dec20']) near(`maySnow Palo Alto ${k}`, L.maySnow(towns.pa, k === 'oct26' ? [10, 26] : k === 'jan15' ? [1, 15] : [12, 20]), facts[`may_${k}`]);
  let top = 0;
  for (let m = 1; m <= 12; m++) for (let d = 1; d <= [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]; d++) top = Math.max(top, L.maySnow(towns.pa, [m, d]));
  near('maySnow: Palo Alto\'s highest over the year', top, facts.may_max);
  const noSnow = { time: ['2026-01-15', '2026-01-16'], snowfall_sum: [0, 1] };
  eq('wantSnow: Palo Alto in January with none forecast asks nothing', L.wantSnow(noSnow, towns.pa, [[2026, 1, 15], [2026, 1, 16]]), false);
  eq('wantSnow: snow forecast on any day asks', L.wantSnow({ ...noSnow, snowfall_sum: [0, 2.54] }, towns.pa, [[2026, 1, 15], [2026, 1, 16]]), true);
  eq('wantSnow: snow forecast off the dates does not', L.wantSnow({ ...noSnow, snowfall_sum: [0, 2.54] }, towns.pa, [[2026, 1, 15]]), false);
  eq('wantSnow: a forecast with no snow field asks nothing in Palo Alto', L.wantSnow({ time: noSnow.time }, towns.pa, [[2026, 1, 15]]), false);
  const at = (town, md, x) => L.snow(L.sameDates(towns[town], 'snowfall_sum', md), x).band;
  eq('snow: Palo Alto with none forecast has no line', at('pa', [1, 15], 0), 'none');
  eq('snow: 6 cm in Palo Alto is unusual', at('pa', [10, 28], 6), 'snowy-rare');
  eq('snow: Reykjavik 26 Oct (4% snowy) has no line', at('rk', [10, 26], 0), 'none');
  eq('snow: Reykjavik 28 Oct (5.1% snowy) does', at('rk', [10, 28], 0), 'clear');
}
{
  const S = (vs) => vs.map((v, i) => ({ year: 2000 + i, off: 0, v }));
  const r = L.snow(S([0, 0, 2.54, 2.5, 10, 0, 0, 0, 0, 0]), 10);
  eq('2.54 cm counts as snowy, 2.5 does not', r.snowy, 2);
  near('a tie with the snowiest counts half', r.rank, 75);
  eq('snowy share exactly 20% is not rare', r.band, 'snowy');
  eq('snowy share under 20% is rare', L.snow(S([0, 0, 0, 0, 0, 0, 0, 0, 0, 3]), 5).band, 'snowy-rare');
  eq('no snow with 10% snowy days is shown', L.snow(S([0, 0, 0, 0, 0, 0, 0, 0, 0, 3]), 0).band, 'clear');
  eq('no snow under 5% snowy days is not', L.snow(S([...Array(19).fill(0), 3, 0]), 0).band, 'none');
  eq('no snow at exactly 5% is shown', L.snow(S([...Array(19).fill(0), 3]), 0).band, 'clear');
  eq('no snow where 80%+ are snowy is unusual', L.snow(S([3, 3, 3, 3, 3, 3, 3, 3, 3, 0]), 0).band, 'clear-rare');
  eq('no snow at exactly 80% snowy is not', L.snow(S([3, 3, 3, 3, 3, 3, 3, 3, 0, 0]), 0).band, 'clear');
  eq('a dusting under an inch is not a snowy day', L.snow(S([3, 3, 3, 3, 3, 3, 3, 3, 3, 0]), 2.5).band, 'clear-rare');
  eq('snow: no forecast, none', L.snow(S([0, 3]), null).band, 'none');
  eq('snow: no record, none', L.snow([], 3).band, 'none');
  eq('cm under 10 to one place', L.snowAmount(L.SNOWY, 'C'), '2.5 cm');
  eq('cm from 10 whole', L.snowAmount(12.4, 'C'), '12 cm');
  eq('exactly 10 cm is whole, not 10.0', L.snowAmount(10, 'C'), '10 cm');
  eq('an inch of snow under °F', L.snowAmount(L.SNOWY, 'F'), '1.0 in');
  eq('inches to one place', L.snowAmount(15, 'F'), '5.9 in');
}

// --- the snow gate, by hand: 30 years of dry, mild days, with some planted at the edges ----
{
  const { start, end } = L.climRange();
  const time = [];
  for (let d = L.parseIso(start), nx_d = stepping(); L.iso(d) <= end; d = nx_d(d)) time.push(L.iso(d));
  const make = (plant) => {
    const c = { time, precipitation_sum: time.map(() => 0), temperature_2m_min: time.map(() => 10) };
    plant.forEach(([y, pr, lo]) => { const i = time.indexOf(`${y}-01-15`); c.precipitation_sum[i] = pr; c.temperature_2m_min[i] = lo; });
    return c;
  };
  const years = (n, pr, lo) => Array.from({ length: n }, (_, k) => [1991 + k, pr, lo]);
  near('maySnow: 2 mm at 5 °C counts (both edges)', L.maySnow(make(years(9, 2, 5)), [1, 15]), 2);
  near('maySnow: 1.9 mm does not', L.maySnow(make(years(9, 1.9, 5)), [1, 15]), 0);
  near('maySnow: a low of 5.1 °C does not', L.maySnow(make(years(9, 2, 5.1)), [1, 15]), 0);
  const fc = { time: ['2026-01-15'], snowfall_sum: [0] };
  eq('wantSnow: 23 of 450 possible (5.1%) asks', L.wantSnow(fc, make(years(23, 5, 0)), [[2026, 1, 15]]), true);
  const sparse = make([[1991, 5, 0], ...Array.from({ length: 19 }, (_, k) => [1992 + k, 0, 10])]);
  sparse.precipitation_sum = sparse.precipitation_sum.map((v, i) => (time[i].endsWith('-01-15') && +time[i].slice(0, 4) <= 2010 ? v : null));
  near('maySnow: nulls are left out of the share', L.maySnow(sparse, [1, 15]), 5);
  eq('wantSnow: exactly 5% asks', L.wantSnow(fc, sparse, [[2026, 1, 15]]), true);
  eq('wantSnow: 22 of 450 (4.9%) does not', L.wantSnow(fc, make(years(22, 5, 0)), [[2026, 1, 15]]), false);
}

// --- edges mutwatch found unpinned (2026-11-03): every boundary on its exact value ---------
{
  const S = (vs) => vs.map((v, i) => ({ year: 2000 + i, off: 0, v }));
  const of = (n, k, v) => [...Array(k).fill(v), ...Array(n - k).fill(0)];
  eq('rain: exactly 2.5 mm is a wet day', L.rain(S(of(10, 0, 0)), 2.5).band, 'wet-rare');
  eq('rain: 81 of 100 wet, a dry day is rare', L.rain(S(of(100, 81, 3)), 0).band, 'dry-rare');
  eq('snow: exactly an inch is a snowy day', L.snow(S(of(10, 0, 0)), 2.54).band, 'snowy-rare');
  eq('snow: 81 of 100 snowy, no snow is rare', L.snow(S(of(100, 81, 3)), 0).band, 'clear-rare');
  const w = S(Array.from({ length: 100 }, (_, i) => i));
  eq('wind: the 31st percentile is usual', [L.wind(w, 30.5).pct, L.wind(w, 30.5).band], [31, 'usual']);
  const none = { time: [], precipitation_sum: [], temperature_2m_min: [] };
  eq('maySnow: no record is 0', L.maySnow(none, [1, 15]), 0);
  eq('wantSnow: an inch forecast on the first day asks', L.wantSnow({ time: ['2026-01-15'], snowfall_sum: [2.54] }, none, [[2026, 1, 15]]), true);

  const { start, end } = L.climRange();
  const time = [];
  for (let d = L.parseIso(start), nx_d = stepping(); L.iso(d) <= end; d = nx_d(d)) time.push(L.iso(d));
  const yr = (t) => +t.slice(0, 4) - 1991;
  // Every date of year y reads y - 1991, so the 450 days around 1 Oct hold 15 of each 0..29:
  // 8.5 has 135 below it, the 30th percentile exactly.
  const clim = { time, k: time.map(yr) };
  const one = (x) => ({ time: ['2026-10-01'], k: [x] });
  eq('month: the 30th percentile is cool', [L.month(clim, one(8.5), 'k').days[0].pct, L.month(clim, one(8.5), 'k').cool], [30, 1]);
  // The tap line under the strip: the day's own value, band and rank, in the shown unit.
  const md = (x, u, w = 'high') => L.monthDay(L.month(clim, one(x), 'k').days[0], u, w);
  eq('month day: cooler, ranked of 450', md(8.5, 'C'), '1 October: a high of 9°C, cooler than usual (warmer than 30% of the 450 past highs around the date).');
  eq('month day: in °F, and the low says low', md(20.2, 'F', 'low'), '1 October: a low of 68°F, warmer than usual (warmer than 70% of the 450 past lows around the date).');
  // 1.5 has 30 of 450 below it, 6.67%: the rank rounds to 7, and a floor would say 6 (12-11)
  ok('month day: the rank rounds to nearest, not down', md(1.5, 'C').includes('warmer than 7% of the 450'), md(1.5, 'C'));
  eq('month day: a record needs no rank', md(31, 'C'), '1 October: a high of 31°C, warmer than any of the 450 past days.');
  const short = { time: time.filter((t) => t < '2020-01-01'), k: time.filter((t) => t < '2020-01-01').map(yr) };
  eq('month day: a shorter record counts its own days', L.monthDay(L.month(short, one(8.5), 'k').days[0], 'C', 'high'), '1 October: a high of 9°C, about usual (warmer than 31% of the 435 past highs around the date).');
  eq('month day: a blank day says so', L.monthDay({ date: [2026, 10, 3], x: null }, 'C', 'low'), '3 October: no low on record for this day.');
  eq('month: nothing on record, no days', L.month(clim, { time: ['2026-10-01', '2026-10-02'], k: [null, null] }, 'k').days, []);
  // 1 Oct rain: 10, 20 .. 240 mm in 1991..2014, nothing recorded after, so 24 past years.
  const wet = { time, k: time.map((t) => (yr(t) < 24 ? 10 * (yr(t) + 1) : null)) };
  const mr = (x, c = wet) => L.monthRain(c, one(x), 'k');
  eq('monthRain: one day on record is a month', [mr(55).n, mr(55).band], [24, 'usual']);
  near('monthRain: 5 of 24 below is past the 20th percentile', mr(55).pct, 2500 / 120);
  eq('monthRain: a tie is not less', [mr(50).less, mr(50).more], [4, 19]);
  eq('monthRain: equal to the driest is not a record', mr(10).band, 'dry');
  eq('monthRain: 2.5 mm where none ever fell is a record', mr(2.5, { time, k: time.map(() => 0) }).band, 'record-wet');
  eq('monthRain: none where the median is 2.5 mm is a record', mr(0, { time, k: time.map(() => 2.5) }).band, 'record-dry');
}

// --- the towns: same as Daylight's, and the picker finds them ------------------------------
{
  const doc = JSON.parse(readFileSync(here('data/places.json'), 'utf8'));
  ok('places: 30,000+ towns', doc.places.length > 30000, doc.places.length);
  eq('"tromso" finds Tromsø', L.placeLabel(L.matchPlaces(doc.places, 'tromso')[0]), 'Tromsø, Troms, Norway');
  eq('"reykjavik" finds Reykjavík', L.placeLabel(L.matchPlaces(doc.places, 'reykjavik')[0]), 'Reykjavík, Capital Region, Iceland');
  eq('"palo alto, cal" narrows by region', L.placeLabel(L.matchPlaces(doc.places, 'palo alto, cal')[0]), 'Palo Alto, California, United States');
  const pa = L.placeByLabel(doc.places, 'palo alto, california, united states');
  // Two towns, one label (two Hayes in England): each its own line, link and share (Daylight 504cd497).
  const labels = doc.places.map((p) => L.fold(L.placeLabel(p)));
  const seen = new Set(), dup = labels.filter((l) => seen.has(l) || !seen.add(l));
  eq('shipped: no two towns share a label', [dup.length, dup.slice(0, 3)], [0, []]);
  const small = doc.places.find((p) => p[0] === 'Hayes' && p[L.P.NEAR]);
  eq('the smaller Hayes is named by its neighbour, and its link opens it', [L.placeLabel(small), L.placeByLabel(doc.places, 'Hayes (near Beckenham), England, United Kingdom') === small], ['Hayes (near Beckenham), England, United Kingdom', true]);
  eq('the bare label still opens the bigger one, as old links did', L.placeByLabel(doc.places, 'Hayes, England, United Kingdom')[L.P.POP], 93928);
  eq('placeByLabel folds case', pa && L.toPlace(pa, doc.zones).tz, 'America/Los_Angeles');
  eq('biggestIn Europe/London is London', L.placeLabel(L.biggestIn(doc.places, doc.zones, 'Europe/London')), 'London, England, United Kingdom');
  eq('biggestIn the first zone', L.biggestIn(doc.places, doc.zones, doc.zones[0]) && L.biggestIn(doc.places, doc.zones, doc.zones[0])[L.P.TZ], 0);
  eq('toPlace reads lat and lon', [pa[L.P.LAT], pa[L.P.LON]].map(Math.round), [37, -122]);
  eq('eight towns at most', L.matchPlaces(doc.places, 'san').length, 8);
  eq('labels skip an empty or repeated region', [L.placeLabel(['Monaco', '', 'Monaco']), L.placeLabel(['Singapore', 'Singapore', 'Singapore'])], ['Monaco, Monaco', 'Singapore, Singapore']);
  // An exact name outranks a bigger town it merely prefixes, as in Daylight.
  eq('an exact name comes first', L.matchPlaces([['Springfield Gardens', '', 'US', 0, 0, 9, 0], ['Springfield', '', 'US', 0, 0, 1, 0]], 'springfield').map((p) => p[0]), ['Springfield', 'Springfield Gardens']);
}

// --- other names (data/alt.json, build_alt.py) and region codes: what people type -----------
{
  const raw = readFileSync(here('data/places.json'));
  const doc = JSON.parse(raw.toString('utf8'));
  const A = JSON.parse(readFileSync(here('data/alt.json'), 'utf8'));
  const { createHash } = await import('node:crypto');
  eq('alt.json indexes this places.json', [A.places_sha256, A.n], [createHash('sha256').update(raw).digest('hex'), doc.places.length]);
  const bad = Object.keys(A.alt).filter((k) => L.fold(k) !== k);
  eq('alt.json keys are folded as the page folds a query', [bad.length, bad.slice(0, 3)], [0, []]);
  const first = (q) => { const r = L.matchPlaces(doc.places, q, 8, A.alt); return r.length ? L.placeLabel(r[0]) : null; };
  const all = (q) => L.matchPlaces(doc.places, q, 8, A.alt).map((p) => p[0]);
  eq('"bombay" finds Mumbai', first('bombay'), 'Mumbai, Maharashtra, India');
  eq('"peking" finds Beijing', first('peking'), 'Beijing, China');
  eq('"nyc" finds New York City', first('nyc'), 'New York City, New York, United States');
  eq('"kiev" finds Kyiv', first('kiev'), 'Kyiv, Kyiv City, Ukraine');
  eq('"Saigon" finds Ho Chi Minh City', first('Saigon'), 'Ho Chi Minh City, Ho Chi Minh City (HCMC), Vietnam');
  eq('"München" finds Munich', first('München'), 'Munich, Bavaria, Germany');
  eq('"washington dc" finds Washington', first('washington dc'), 'Washington, District of Columbia, United States');
  eq('without the other names, "bombay" finds nothing', L.matchPlaces(doc.places, 'bombay').length, 0);
  // A smaller town owns the name: it stays first, and the big city still makes the list.
  eq('"canton": the towns named Canton first, Guangzhou after them', [all('canton').indexOf('Guangzhou'), all('canton').length - 1, L.placeLabel(L.matchPlaces(doc.places, 'canton', 8, A.alt)[0])], [all('canton').length - 1, all('canton').length - 1, 'Canton, Michigan, United States']);
  eq('"linc": the list\'s own matches first, Linz last', [all('linc').slice(0, 6), all('linc').at(-1)], [L.matchPlaces(doc.places, 'linc').slice(0, 6).map((p) => p[0]), 'Linz']);
  eq('"calcutta, india" narrows the other names by country too', first('calcutta, india'), 'Kolkata, West Bengal, India');
  eq('"calcutta, peru" finds nothing', L.matchPlaces(doc.places, 'calcutta, peru', 8, A.alt).length, 0);
  eq('"paris, tx" is Paris, Texas', first('paris, tx'), 'Paris, Texas, United States');
  eq('"portland, or" is Oregon\'s', first('portland, or'), 'Portland, Oregon, United States');
  // The `exact.length >= limit` break, at a limit small enough for it to bite. With `>` the
  // loop collects one exact match too many; that extra place is then in `own`, so the alt
  // entry matching it is filtered out of `also` by `!own.includes(p)` and the answer changes.
  // Only reachable below the limit the app actually uses: the break needs at least `limit`
  // places whose folded name is exactly the head, and of the 57,667 alt heads exactly one
  // ("victoria") has 8 or more, which does not separate at 8 — so nothing the page does can
  // hit this, but matchPlaces takes `limit` as a parameter and its contract should hold.
  // (Pinning current behaviour: at limit 1 `limit - ALT_SLOTS` is -1, so `own.slice(0, -1)`
  // empties a one-element own and the alt entry takes the only slot. Odd, but it is shipped.)
  eq('one slot: the other-name entry takes it, not a second town of the same name',
     [L.placeLabel(L.matchPlaces(doc.places, 'victoria', 1, A.alt)[0]),
      L.placeLabel(L.matchPlaces(doc.places, 'san pablo', 1, A.alt)[0])],
     ['Hong Kong, Hong Kong', 'Saint Paul, Minnesota, United States']);
  eq('"london, uk" is London, England', first('london, uk'), 'London, England, United Kingdom');
  eq('"springfield, usa" stays in the US', L.matchPlaces(doc.places, 'springfield, usa').every((p) => p[2] === 'United States'), true);
  // Hand cases: the slots, the order, the guards.
  const T = [['Aa', 'R', 'X', 0, 0, 9, 0], ['Ab', 'R', 'X', 0, 0, 8, 0], ['Ac', 'R', 'X', 0, 0, 7, 0], ['Zed', 'Q', 'Y', 0, 0, 6, 0], ['Zoo', 'Q', 'Y', 0, 0, 5, 0], ['Zap', 'S', 'Y', 0, 0, 4, 0]];
  const names = (q, alt, n = 8) => L.matchPlaces(T, q, n, alt).map((p) => p[0]);
  eq('alt: a full list keeps ALT_SLOTS for the other names', names('a', { a: [3, 4, 5] }, 4), ['Aa', 'Ab', 'Zed', 'Zoo']);
  eq('alt: one other name takes one slot', names('a', { a: [5] }, 3), ['Aa', 'Ab', 'Zap']);
  eq('alt: room to spare keeps every own match', names('a', { a: [3] }), ['Aa', 'Ab', 'Ac', 'Zed']);
  eq('alt: a town already listed is not listed twice', names('a', { a: [0, 3] }), ['Aa', 'Ab', 'Ac', 'Zed']);
  eq('alt: only the whole head, not a prefix of it', names('ze', { zed: [0] }), ['Zed']);
  eq('alt: an index past the list is skipped', names('q', { q: [99, 4] }), ['Zoo']);
  eq('alt: inherited keys are not names', names('constructor', {}), []);
  eq('alt: the region part applies', names('q, s', { q: [3, 5] }), ['Zap']);
  eq('a state code is a US state only', L.matchPlaces([['Reyes', 'Texas', 'Mexico', 0, 0, 2, 0], ['Reyes', 'Texas', 'United States', 0, 0, 1, 0]], 'reyes, tx').map((p) => p[2]), ['United States']);
}

// --- the last 30 days, by hand ----------------------------------------------------------
{
  // 30 years where every day is 10; the recent record ends in two nulls (the archive's lag)
  // and has one inside. 10 ties at the 50th percentile, so it is neither above nor warm.
  const time = [], v = [];
  for (let k = [1990, 12, 20], nx_k = stepping(); k[0] < 2021 || (k[0] === 2021 && k[1] === 1 && k[2] <= 10); k = nx_k(k)) { time.push(L.iso(k)); v.push(10); }
  const clim = { time, v };
  const rt = [], rv = [];
  for (let i = 0, k = [2026, 9, 1]; i < 40; i++, k = L.addDays(k, 1)) { rt.push(L.iso(k)); rv.push(i < 38 ? 5 + i % 12 : null); }
  rv[30] = null;
  const m = L.month(clim, { time: rt, v: rv }, 'v');
  eq('month: ends at the newest day with a value', L.iso(m.days.at(-1).date), rt[37]);
  eq('month: 30 calendar days, a null inside kept as a blank', [m.days.length, m.n, m.days.findIndex((d) => d.band === 'none')], [30, 29, 22]);
  eq('month: 10 ties the median; over it is above and record-warm', [m.days.find((d) => d.x === 10).pct, m.days.find((d) => d.x === 11).band, m.days.find((d) => d.x === 9).band], [50, 'record-warm', 'record-cold']);
  eq('month: above, warm and cool counted', [m.above, m.warm, m.cool], [m.days.filter((d) => d.x > 10).length, m.days.filter((d) => d.x > 10).length, m.days.filter((d) => d.x != null && d.x < 10).length]);
  eq('month: a shorter record is all of it', L.month(clim, { time: rt.slice(0, 5), v: rv.slice(0, 5) }, 'v').n, 5);
  eq('month: an empty record', L.month(clim, { time: [], v: [] }, 'v').n, 0);
}

// --- the archive's lag bridged by the forecast model (fillRecent) --------------------------
{
  const days = (from, n) => { const t = []; for (let i = 0, k = from; i < n; i++, k = L.addDays(k, 1)) t.push(L.iso(k)); return t; };
  // The archive: 8 days, an inner blank on day 3, its lag from day 6. The forecast starts a day
  // EARLIER, so reading it by position instead of by date shows; its values are all distinct.
  const recent = { time: days([2026, 11, 1], 8), h: [1, 2, null, 4, 5, null, null, null], l: [7, 7, 7, 7, 7, null, null, null], r: [0, 1, 2, 3, 4, 5, null, null], e: [null, null, null, null, null, null, null, null] };
  const fc = { time: days([2026, 10, 31], 9), h: [100, 101, 102, 103, 104, 105, 106, 107, 108], l: [50, 51, 52, 53, 54, 55, 56, 57, 58], r: [20, 21, 22, 23, 24, 25, 26, 27, 28], e: [9, 9, 9, 9, 9, 9, 9, 9, 9] };
  const f = L.fillRecent(recent, fc, { h: { by: 1.5, n: 20 }, l: { by: 0, n: 3, short: true } }, ['h', 'l', 'r', 'e']);
  eq('fill: the trailing gap from the forecast by date, gap taken off; the inner blank kept', f.h, [1, 2, null, 4, 5, 104.5, 105.5, 106.5]);
  eq('fill: the filled days are marked, and only they', f.fromFc.h, [false, false, false, false, false, true, true, true]);
  eq('fill: rain as it stands, no gap', [f.r, f.fromFc.r], [[0, 1, 2, 3, 4, 5, 27, 28], [false, false, false, false, false, false, true, true]]);
  eq('fill: a gap too short to measure fills nothing', [f.l, f.fromFc.l.includes(true)], [[7, 7, 7, 7, 7, null, null, null], false]);
  eq('fill: no archive reading at all fills nothing', [f.e, f.fromFc.e.includes(true)], [recent.e, false]);
  eq('fill: the raw record is untouched (the gap is measured on it)', recent.h, [1, 2, null, 4, 5, null, null, null]);
  eq('fill: a negative gap is added back', L.fillRecent(recent, fc, { h: { by: -2, n: 20 } }, ['h']).h.slice(5), [108, 109, 110]);
  const holes = { ...fc, time: fc.time.slice(0, 8), h: [100, 101, 102, 103, 104, 105, 106, null] }; // 7 Nov blank, 8 Nov absent
  const fh = L.fillRecent(recent, holes, { h: { by: 0, n: 20 } }, ['h']);
  eq('fill: a forecast blank or a missing date stays blank and unmarked', [fh.h.slice(5), fh.fromFc.h.slice(5)], [[106, null, null], [true, false, false]]);
  eq('fill: a key the forecast lacks is left alone', L.fillRecent(recent, { time: fc.time }, {}, ['r']).r, recent.r);
  // Every key above either ends in blanks or is blank throughout, so `last` lands in the same
  // place whether it starts at the end of the array or one short of it, and the walk-back
  // hides the difference. Two shapes it cannot hide: an archive that has CAUGHT UP (it does,
  // between runs -- nothing to bridge, and getting it wrong relabels the last measured day as
  // the forecast's), and one reading followed by nothing, the only shape that tells `last < 0`
  // (no reading at all) from `last <= 0` (one).
  const edge = { time: recent.time, c: [1, 2, 3, 4, 5, 6, 7, 8], o: [7, null, null, null, null, null, null, null] };
  const fe = L.fillRecent(edge, { time: fc.time, c: fc.h, o: fc.h }, { c: { by: 0, n: 20 }, o: { by: 0, n: 20 } }, ['c', 'o']);
  eq('fill: an archive that has caught up keeps its last reading, marked as its own',
    [fe.c, fe.fromFc.c.includes(true)], [[1, 2, 3, 4, 5, 6, 7, 8], false]);
  eq('fill: one reading and then nothing is still a lag to bridge',
    [fe.o, fe.fromFc.o], [[7, 102, 103, 104, 105, 106, 107, 108], [false, true, true, true, true, true, true, true]]);
  // Through month() and monthRain(): every 10 over 30 years, so 104.5 is a record-warm day.
  const ct = [], cv = [];
  for (let k = [1990, 12, 20], nx_k = stepping(); k[0] < 2021 || (k[0] === 2021 && k[1] === 1 && k[2] <= 10); k = nx_k(k)) { ct.push(L.iso(k)); cv.push(10); }
  const clim = { time: ct, h: cv, r: cv };
  const m = L.month(clim, f, 'h');
  eq('fill: the strip runs to the last forecast day, its days flagged', [L.iso(m.days.at(-1).date), m.days.map((d) => d.fc)], ['2026-11-08', [false, false, false, false, false, true, true, true]]);
  eq('fill: an unfilled record flags nothing', L.month(clim, recent, 'h').days.some((d) => d.fc), false);
  eq('fill: a filled day says where it came from', L.monthDay(m.days[5], 'C', 'high'), '6 November: a high of 105°C, warmer than any of the 450 past days. From the forecast model, gap taken off: the record does not reach this day yet.');
  eq('fill: an archive day says nothing of the forecast', /forecast/.test(L.monthDay(m.days[4], 'C', 'high')), false);
  const mr = L.monthRain(clim, f, 'r');
  eq('fill: month rain counts its forecast days and sums them', [mr.fc, mr.x, L.iso(mr.last)], [2, 0 + 1 + 2 + 3 + 4 + 5 + 27 + 28, '2026-11-08']);
  eq('fill: unfilled month rain has no forecast days', L.monthRain(clim, recent, 'r').fc, 0);
  // 40 days, so the 30-day window starts at index 10: the 3 forecast days are counted where they sit.
  const lt = days([2026, 10, 1], 40), long = { time: lt, r: lt.map((t, i) => (i < 37 ? 1 : null)) };
  const lf = L.fillRecent(long, { time: lt, r: lt.map(() => 2) }, {}, ['r']), lr = L.monthRain(clim, lf, 'r');
  eq('fill: month rain over a longer record counts the forecast days in its window', [lr.fc, lr.x, lr.days], [3, 27 * 1 + 3 * 2, 30]);
}

// --- the last 30 days' rain, by hand -------------------------------------------------------
{
  // Every past day brings 1 mm, except year Y's days, which bring Y - 1990 (so 1 to 30 mm a
  // day): the 30 yearly totals are then distinct and ranked by year.
  const mk = (f) => { const time = [], v = []; for (let k = [1990, 12, 1], nx_k = stepping(); L.iso(k) <= '2021-01-31'; k = nx_k(k)) { time.push(L.iso(k)); v.push(f(k)); } return { time, v }; };
  const clim = mk((k) => k[0] - 1990);
  const rec = (start, vals) => { const time = []; for (let i = 0, k = start; i < vals.length; i++, k = L.addDays(k, 1)) time.push(L.iso(k)); return { time, v: vals }; };
  const thirty = (x) => Array(30).fill(x);
  const r15 = L.monthRain(clim, rec([2026, 9, 1], thirty(15.5)), 'v'); // 465 mm: between 1005's 450 and 2006's 480
  eq('month rain: ranked among the yearly totals', [r15.x, r15.n, r15.less, r15.more, r15.band], [465, 30, 15, 15, 'usual']);
  eq('month rain: wetter than 24 of 30 is wet, 23 is usual', [L.monthRain(clim, rec([2026, 9, 1], thirty(24.5)), 'v').band, L.monthRain(clim, rec([2026, 9, 1], thirty(23.5)), 'v').band], ['wet', 'usual']);
  eq('month rain: drier than 24 of 30 is dry, 23 is usual', [L.monthRain(clim, rec([2026, 9, 1], thirty(6.5)), 'v').band, L.monthRain(clim, rec([2026, 9, 1], thirty(7.5)), 'v').band], ['dry', 'usual']);
  eq('month rain: past every year is the wettest, under every year the driest', [L.monthRain(clim, rec([2026, 9, 1], thirty(31)), 'v').band, L.monthRain(clim, rec([2026, 9, 1], thirty(0.5)), 'v').band], ['record-wet', 'record-dry']);
  eq('month rain: equal to the top year is not a record', L.monthRain(clim, rec([2026, 9, 1], thirty(30)), 'v').band, 'wet');
  // Trailing nulls (the archive's lag) move the window back; a null inside is left out of
  // the past years too, so 29 days are summed on both sides.
  const vals = [...thirty(15.5), 15.5, 15.5, null, null]; vals[10] = null;
  const g = L.monthRain(clim, rec([2026, 9, 1], vals), 'v');
  eq('month rain: ends at the newest day with a value', [L.iso(g.first), L.iso(g.last), g.days, g.had], ['2026-09-03', '2026-10-02', 30, 29]);
  eq('month rain: a missing day is left out of every year', [g.x, g.less, g.more], [29 * 15.5, 15, 15]);
  // A past year with a gap on one of the days is dropped, not summed short.
  const holed = mk((k) => (L.iso(k) === '1995-09-10' ? null : k[0] - 1990));
  eq('month rain: a past year with a gap is dropped', L.monthRain(holed, rec([2026, 9, 1], thirty(15.5)), 'v').n, 29);
  // A window across New Year reads into the next calendar year of each past year.
  const ny = mk((k) => (k[1] === 1 ? 100 : k[0] - 1990));
  const n = L.monthRain(ny, rec([2026, 12, 17], thirty(1)), 'v');
  eq('month rain: across New Year, 15 December days and 15 January ones', [n.n, n.median], [30, 15 * 15.5 + 15 * 100]);
  // A window starting on 29 February starts on the 28th in a year without one.
  const leap = L.monthRain(clim, rec([2028, 2, 29], thirty(15.5)), 'v');
  eq('month rain: a 29 February start reads every year', [leap.n, leap.less, leap.more], [30, 15, 15]);
  // Only 28 February rains: a non-leap year's window must start there and catch it (22 of the
  // 30 years), so the median is 1 mm; started on 1 March instead it would be 0.
  const feb = L.monthRain(mk((k) => (k[1] === 2 && k[2] === 28 ? 1 : 0)), rec([2028, 2, 29], thirty(0)), 'v');
  eq('month rain: a 29 February start is the 28th in other years', [feb.n, feb.median, feb.more], [30, 1, 22]);
  // Under 2.5 mm where the median is too: dry as usual, not drier than usual.
  const dryClim = mk((k) => (k[0] < 2010 ? 0 : 0.5));
  // 19 years with none and 11 with 15 mm: 1.5 mm is dry as usual, 6 mm is about usual, 30 the wettest.
  eq('month rain: a usually dry month', [0, 0.05, 0.2, 1].map((x) => L.monthRain(dryClim, rec([2026, 9, 1], thirty(x)), 'v').band), ['dry-usual', 'dry-usual', 'usual', 'record-wet']);
  eq('month rain: an empty record, or one of nulls', [L.monthRain(clim, { time: [], v: [] }, 'v').band, L.monthRain(clim, rec([2026, 9, 1], [null, null]), 'v').band], ['none', 'none']);
}

// --- wind, against Python on Palo Alto's archive, then by hand ----------------------------
if (existsSync(FX + 'palo-alto-wind.json')) {
  const facts = JSON.parse(readFileSync(FX + 'facts.json', 'utf8'));
  const wd = JSON.parse(readFileSync(FX + 'palo-alto-wind.json', 'utf8')).daily;
  eq('the wind fixture is the range the page asks for', [wd.time[0], wd.time.at(-1)], [L.climRange().start, L.climRange().end]);
  for (const [name, md] of [['wind_oct26', [10, 26]], ['wind_jan15', [1, 15]], ['wind_jul15', [7, 15]], ['wind_feb29', [2, 29]]]) {
    const f = facts[name], r = L.wind(L.sameDates(wd, 'wind_speed_10m_max', md), f.x);
    eq(`${name}: ${f.n} days`, r.sum.n, f.n);
    near(`${name}: rank of ${f.x} km/h`, r.pct, f.pct);
    eq(`${name}: max`, r.sum.max, f.max);
    near(`${name}: median`, r.sum.median, f.median);
  }
  eq('wind: 20 km/h on 26 Oct in Palo Alto is much windier', L.wind(L.sameDates(wd, 'wind_speed_10m_max', [10, 26]), 20).band, 'much-windier');
}
{
  const S = (vs) => vs.map((v, i) => ({ year: 1991 + i, off: 0, v }));
  const ten = S([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  eq('wind: over the max is a record', L.wind(ten, 10.5).band, 'record-windy');
  eq('wind: equal to the max is not', L.wind(ten, 10).band, 'much-windier');
  eq('wind: 90th exactly is much windier', L.wind(ten, 9.5).band, 'much-windier');
  eq('wind: under 90th is windier', L.wind(ten, 9).band, 'windier');
  eq('wind: 70th exactly is windier', L.wind(ten, 7.5).band, 'windier');
  eq('wind: under 70th is usual', L.wind(ten, 7).band, 'usual');
  eq('wind: 30th exactly is calmer', L.wind(ten, 3.5).band, 'calmer');
  eq('wind: over 30th is usual', L.wind(ten, 4).band, 'usual');
  eq('wind: calmer than any past day is calmer, not a record', L.wind(ten, 0).band, 'calmer');
  eq('wind: no forecast, none', L.wind(ten, null).band, 'none');
  eq('wind: no record, none', L.wind([], 5).band, 'none');
  eq('wind: the record words count the days', L.wind(ten, 11).words, 'windier than any of the 10 past days');
  eq('km/h rounded', L.speed(19.6, 'C'), '20 km/h');
  eq('mph from km/h', L.speed(32.2, 'F'), '20 mph');
  eq('mph not km/h / 1.6 rounded wrong', L.speed(100, 'F'), '62 mph');
  // 33 km/h is 20.5 mph and 10.6 km/h rounds to 11: neither unit floors (12-11)
  eq('speed rounds to nearest in both units', [L.speed(33, 'F'), L.speed(10.6, 'C')], ['21 mph', '11 km/h']);
}

// --- how far ahead the verdict holds (ftd-trust): the table is the measurement's, leads 0..6 --
if (existsSync(FX + 'hold.json')) {
  const h = JSON.parse(readFileSync(FX + 'hold.json', 'utf8'));
  for (const k of ['hi', 'lo']) for (const t of ['call', 'usual']) eq(`hold ${k} ${t} is measure.py's`, L.HOLD[k][t], h[k][t].slice(0, 7));
}
{
  eq('today needs no hedge', L.trust(0, 'warmer'), null);
  eq('a day not in the week gets none', L.trust(-1, 'warmer'), null);
  eq('no hedge past the table', L.trust(7, 'warmer'), null);
  eq('no band, no hedge', L.trust(3, 'none'), null);
  eq('hi warm 6 out: 363/522', L.trust(6, 'warmer').tenths, 7);
  eq('hi record-cold counts as a cold call', L.trust(6, 'record-cold').tenths, 7);
  eq('hi usual 6 out: 93/206', L.trust(6, 'usual').tenths, 5);
  eq('hi usual 1 out: 150/208', L.trust(1, 'usual').tenths, 7);
  eq('lo warm 2 out: 337/501', L.trust(2, 'much-warmer', 'lo').tenths, 7);
  eq('lo usual 2 out: 115/227', L.trust(2, 'usual', 'lo').tenths, 5);
  eq('lo usual 6 out: 110/231', L.trust(6, 'usual', 'lo').tenths, 5);
  eq('hi warm 1 out: 442/520 is 8.5, rounds up', L.trust(1, 'much-warmer').tenths, 9);
  eq('hedge words, warm, plural', L.trust(6, 'warmer').words, 'This is a forecast 6 days out. In 8 towns this autumn, a warm call made that far ahead held 7 times in 10.');
  eq('hedge words, usual, singular', L.trust(1, 'usual').words, 'This is a forecast 1 day out. In 8 towns this autumn, an “about usual” made that far ahead held 7 times in 10 (the rest turned warm or cold).');
  eq('hedge words, cold', L.trust(4, 'cooler', 'lo').words.includes('a cold call'), true);
}

// --- 2021-2025 by hand (ftd-recent) -------------------------------------------------------
{
  // A past where every day of year Y reads Y - 1991 (0..29): each date's 450 days are 15 of
  // each value, so x = 20.5 sits at exactly the 70th percentile and 8.5 at exactly the 30th.
  const clim = { time: [], v: [] };
  for (let t = L.parseIso(L.climRange().start), nx_t = stepping(); L.iso(t) <= L.climRange().end; t = nx_t(t)) { clim.time.push(L.iso(t)); clim.v.push(Math.min(29, Math.max(0, t[0] - 1991))); }
  const past = (vals) => {
    const p = { time: [], v: [] };
    let t = [2020, 12, 30];
    for (const x of vals) { p.time.push(L.iso(t)); p.v.push(x); t = L.addDays(t, 1); }
    return p;
  };
  // Mid-June, away from the year's turn (where a window mixes two years' values); two days of
  // 2026 and one of 2020 are outside the five years.
  const days = ['2020-06-14', '2021-06-14', '2021-06-15', '2022-06-15', '2023-06-15', '2024-06-15', '2025-06-15', '2025-06-16', '2026-06-15'];
  const r = L.recentYears(clim, { time: days, v: [25, 25, 20.5, 8.5, 9, 15, null, 30, -1] }, 'v');
  eq('recent: days outside 2021-25 left out; 70th and 30th count; a null is a day without a value', [r.days, r.n, r.warm, r.cool], [7, 6, 3, 1]);
  eq('recent: a week is not enough to speak for five years', [r.enough, L.recentWords(r, false)], [false, null]);
  const all = [];
  for (let t = [2021, 1, 1], nx_t = stepping(); t[0] <= 2025; t = nx_t(t)) all.push(t[1] === 2 && t[2] === 29 ? 31 : 30);
  const full = L.recentYears(clim, { time: [], v: [] }, 'v');
  eq('recent: nothing on record says nothing', [full.n, full.enough, L.recentWords(full, false)], [0, false, null]);
  const five = L.recentYears(clim, past([null, null, ...all]), 'v');
  eq('recent: five full years, 29 Feb 2024 included', [five.days, five.n, five.warm, five.cool, five.full, five.enough], [1826, 1826, 1826, 0, 1826, true]);
  const gap = [...all]; for (let i = 0; i < 182; i++) gap[i] = null;
  const g = L.recentYears(clim, past([null, null, ...gap]), 'v');
  eq('recent: 90% of the 1826 days (1643.4) is enough, one fewer is not', [g.n, g.enough, L.recentYears(clim, past([null, null, ...gap.map((x, i) => (i === 182 ? null : x))]), 'v').enough], [1644, true, false]);
  eq('recent: rounded shares in the words', L.recentWords({ n: 3, warm: 2, cool: 1, enough: true }, false), 'In 2021–2025, 67% of days here were warmer than usual for their date and 33% cooler (in 1991–2020 itself, about 30% and 30%, by design).');
  const base = 'In 2021–2025, 67% of days here were warmer than usual for their date and 33% cooler (in 1991–2020 itself, about 30% and 30%, by design).';
  const odd = ' That leans the other way from the trend above, and both can hold: the trend is one fortnight\'s 30 years, these are every date of the five since.';
  const wc = { n: 3, warm: 2, cool: 1, enough: true }, cw = { n: 3, warm: 1, cool: 2, enough: true };
  eq('recent vs trend: warmer years, cooling trend, says so', L.recentWords(wc, false, -0.3), base + odd);
  eq('recent vs trend: cooler years, warming trend, says so', L.recentWords(cw, true, 0.6), base.replace('67%', '33%').replace('33% cooler', '67% cooler').replace('days', 'nights') + odd);
  eq('recent vs trend: agreeing either way says nothing more', [L.recentWords(wc, false, 0.3), L.recentWords(cw, false, -0.3)], [base, base.replace('67%', '33%').replace('33% cooler', '67% cooler')]);
  eq('recent vs trend: 0.1 a decade is enough, 0.099 is flat', [L.recentWords(wc, false, -0.1), L.recentWords(wc, false, -0.099)], [base + odd, base]);
  eq('recent vs trend: no trend says nothing more', [L.recentWords(wc, false, null), L.recentWords(wc, false)], [base, base]);
  eq('recent vs trend: shares equal as shown (300 vs 301 of 1000) lean neither way', L.recentWords({ n: 1000, warm: 300, cool: 301, enough: true }, false, 0.5), 'In 2021–2025, 30% of days here were warmer than usual for their date and 30% cooler (in 1991–2020 itself, about 30% and 30%, by design).');
}

// --- today's date in the town's zone: what the page opens on (app.js) --------------------
{
  // 2026-11-11 07:30 UTC: still the 10th in California, already the 11th in Kiritimati.
  const t = Date.UTC(2026, 10, 11, 7, 30);
  eq('ymdIn: UTC', L.ymdIn(t, 'UTC'), [2026, 11, 11]);
  eq('ymdIn: behind UTC', L.ymdIn(t, 'America/Los_Angeles'), [2026, 11, 10]);
  eq('ymdIn: same zone again (cached formatter)', L.ymdIn(t, 'America/Los_Angeles'), [2026, 11, 10]);
  eq('ymdIn: UTC+14 at year end', L.ymdIn(Date.UTC(2026, 11, 31, 10, 0), 'Pacific/Kiritimati'), [2027, 1, 1]);
}

// --- sharing the day (app.js share()) ------------------------------------------------------
{
  const at = 'Reykjavík, Capital Region, Iceland';
  // The link names the day and the unit even when they are today and the sender's default.
  eq('share link: day and unit always named', L.shareQuery({ at, date: [2026, 11, 22], low: false, unit: 'C' }),
    '?at=Reykjav%C3%ADk%2C+Capital+Region%2C+Iceland&d=2026-11-22&u=C');
  eq('share link: lows and °F', L.shareQuery({ at: 'X', date: [2026, 1, 5], low: true, unit: 'F' }), '?at=X&d=2026-01-05&lo=1&u=F');
  eq('share link: the page reads it back as sent', L.decodeState(L.shareQuery({ at, date: [2026, 12, 1], low: true, unit: 'F' })),
    { at, date: [2026, 12, 1], low: true, unit: 'F' });
  const v = (pct, x, sum) => L.verdict(pct, x, sum);
  const sum = { n: 450, min: -12, max: 10 };
  eq('share text: today, a high, the ranking', L.shareText({ at, date: [2026, 11, 22], isToday: true, low: false, unit: 'C', x: 7.6, pct: 91.6, v: v(91.6, 7.6, sum), n: 450 }),
    'Reykjavík, Capital Region, Iceland, today, 22 November: a high of 8°C, much warmer than usual for the date. Warmer than 92% of the 450 highs from 15 November to 29 November in 1991–2020.');
  eq('share text: another day, a low in °F, a window across the year end', L.shareText({ at: 'X', date: [2026, 12, 28], isToday: false, low: true, unit: 'F', x: -5, pct: 20.2, v: v(20.2, -5, sum), n: 448 }),
    'X, Mon 28 December: a low of 23°F, cooler than usual for the date. Warmer than 20% of the 448 lows from 21 December to 4 January in 1991–2020.');
  eq('share text: a record says so and drops the ranking', L.shareText({ at: 'X', date: [2026, 11, 22], isToday: true, low: false, unit: 'C', x: 11, pct: 100, v: v(100, 11, sum), n: 450 }),
    'X, today, 22 November: a high of 11°C, warmer than any of the 450 past days for the date.');
  eq('share text: a cold record too', L.shareText({ at: 'X', date: [2026, 11, 22], isToday: true, low: true, unit: 'C', x: -13, pct: 0, v: v(0, -13, sum), n: 450 }),
    'X, today, 22 November: a low of -13°C, colder than any of the 450 past days for the date.');
}

// --- the chart's "N° this day" label (app.js drawChart) -----------------------------------
{
  // A 400 x 300 phone chart: plot from 10 to 278, the label spanning x 330..392 at the right.
  const flat = (y) => [{ x: 40, y }, { x: 200, y }, { x: 380, y }, { x: 394, y }];
  eq('label: above its line when the average is far below', L.labelY(100, flat(200), 330, 392, 10, 278), 95);
  eq('label: below when the average runs just above the line (Monterrey at 390 px)', L.labelY(100, flat(96), 330, 392, 10, 278), 112);
  eq('label: above when the average runs just below the line', L.labelY(100, flat(104), 330, 392, 10, 278), 95);
  // Exactly LAB_GAP of clearance is clear: box top 86, average at 82.
  eq('label: a gap of exactly LAB_GAP stays above', L.labelY(100, flat(82), 330, 392, 10, 278), 95);
  eq('label: a gap under LAB_GAP flips below', L.labelY(100, flat(83), 330, 392, 10, 278), 112);
  // Only the label's span counts: the average crosses the label's height far to the left.
  eq('label: the average elsewhere in the chart does not move it', L.labelY(100, [{ x: 40, y: 92 }, { x: 300, y: 200 }, { x: 394, y: 200 }], 330, 392, 10, 278), 95);
  // A segment that dips through the box between two vertices outside the span still counts.
  eq('label: a segment through the span counts though no vertex falls in it', L.labelY(100, [{ x: 40, y: 200 }, { x: 320, y: 92 }, { x: 394, y: 96 }], 330, 392, 10, 278), 112);
  // At the plot's top, above would leave it: below, though the average is clear of above.
  eq('label: below when above would leave the plot', L.labelY(14, flat(200), 330, 392, 10, 278), 26);
  // At the bottom, below would leave it: above, though the average sits on it.
  eq('label: above when below would leave the plot', L.labelY(270, flat(266), 330, 392, 10, 278), 265);
  // Neither side is clear: the clearer one. Average from 98 to 101: above is 1 clear, below 2.
  eq('label: neither side clear, the clearer wins', L.labelY(100, [{ x: 330, y: 98 }, { x: 394, y: 101 }], 330, 392, 10, 278), 112);
  eq('label: neither side clear, a tie stays above', L.labelY(100, [{ x: 330, y: 94 }, { x: 394, y: 106 }], 330, 392, 10, 278), 95);
  eq('label: no average line, above', L.labelY(100, [], 330, 392, 10, 278), 95);
  eq('label clear: outside the plot is -Infinity, not null', L.labelClear(14, [], 330, 392, 10, 278), -Infinity);
  eq('label clear: no average line is Infinity', L.labelClear(100, [], 330, 392, 10, 278), Infinity);
  // Sliding along the line. A zig-zag through both sides at the right end (Reykjavík at 390 px),
  // calm from x 200 to 300: the label slides left to the first clear span, in steps of 8.
  const zig = [{ x: 40, y: 200 }, { x: 200, y: 200 }, { x: 300, y: 200 }, { x: 320, y: 80 }, { x: 340, y: 120 }, { x: 360, y: 80 }, { x: 380, y: 120 }, { x: 394, y: 80 }];
  eq('label spot: clear at the right end, it stays there', L.labelSpot(100, flat(200), 62, 34, 392, 10, 278), { x: 392, y: 95, crowded: false });
  eq('label spot: flips below before it slides', L.labelSpot(100, flat(96), 62, 34, 392, 10, 278), { x: 392, y: 112, crowded: false });
  // Below at the right end beats sliding to a clear "above" further left.
  eq('label spot: below at the right end before sliding left', L.labelSpot(100, [{ x: 30, y: 200 }, { x: 300, y: 200 }, { x: 320, y: 96 }, { x: 394, y: 96 }], 62, 34, 392, 10, 278), { x: 392, y: 112, crowded: false });
  // The rise from 300 (y 200) to 320 (y 80) is at y 128 by x 312, still 31 clear of the box
  // above (86..97); by 320 it crosses. So the first right end 392 - 8k that is clear is 312.
  const z = L.labelSpot(100, zig, 62, 34, 392, 10, 278);
  eq('label spot: slides left off a zig-zag', z, { x: 312, y: 95, crowded: false });
  near('label spot: the slid label is clear', L.labelClear(z.y, zig, z.x - 62, z.x, 10, 278), 31);
  // The average hugging the line: 3 clear either side, under LAB_GAP everywhere.
  eq('label spot: nothing clear anywhere, the right end above', L.labelSpot(100, flat(100), 62, 34, 392, 10, 278), { x: 392, y: 95, crowded: true });
  // Clear only left of x 52, where a 62-wide label would run past the axis at 34.
  eq('label spot: never past the left edge', L.labelSpot(100, [{ x: 30, y: 200 }, { x: 50, y: 200 }, { x: 60, y: 100 }, { x: 394, y: 100 }], 62, 34, 392, 10, 278), { x: 392, y: 95, crowded: true });

  // --- the boundaries themselves (bin/mutwatch, 2026-12-02) -------------------------------
  // The cases above all sit clear of each bound, so six mutants lived: both comparisons in
  // labelClear's plot test, its Math.max(0, ...) floor, labelSpot's slide bound and its
  // >= LAB_GAP, and the span labelSpot hands labelY when nothing is clear. Each case below is
  // EXACTLY on one bound, with the next value out as its control.
  // The box is 9 above the baseline and 2 below, so it fits a 10..278 plot at base 19..276.
  eq('label clear: the box touching the plot top still fits', L.labelClear(19, flat(200), 330, 392, 10, 278), 179);
  eq('label clear: one px higher is outside', L.labelClear(18, flat(200), 330, 392, 10, 278), -Infinity);
  eq('label clear: the box touching the plot bottom still fits', L.labelClear(276, flat(50), 330, 392, 10, 278), 217);
  eq('label clear: one px lower is outside', L.labelClear(277, flat(50), 330, 392, 10, 278), -Infinity);
  // Touching the average is 0 clear, not 1: the floor is what tells "touching" from "clear by 1".
  eq('label clear: the average exactly on the box bottom is 0 clear', L.labelClear(100, flat(102), 330, 392, 10, 278), 0);
  eq('label clear: the average exactly on the box top is 0 clear', L.labelClear(100, flat(91), 330, 392, 10, 278), 0);
  eq('label clear: one px further off is 1 clear', L.labelClear(100, flat(103), 330, 392, 10, 278), 1);
  // A span whose ends are the wrong way round holds no points and reports Infinity; it must not
  // interpolate backwards across it. Vertices sit on BOTH ends here, which is the only case that
  // tells the two halves of the crossing test apart (for x0 <= x1 they are equivalent: a vertex
  // on an end is already counted by the inclusive p.x >= x0 && p.x <= x1 test above).
  eq('label clear: a backwards span holds no points', L.labelClear(100, [{ x: 330, y: 95 }, { x: 392, y: 150 }], 392, 330, 10, 278), Infinity);
  // The slide stops when the label's left end reaches xLeft, inclusive: 392 - 62 === 330 fits.
  eq('label spot: a label that exactly fills the span fits', L.labelSpot(100, flat(200), 62, 330, 392, 10, 278), { x: 392, y: 95, crowded: false });
  eq('label spot: one px wider than the span cannot', L.labelSpot(100, flat(200), 63, 330, 392, 10, 278), { x: 392, y: 95, crowded: true });
  // Clear by exactly LAB_GAP is clear enough: the average at y 101 leaves the box above (86..97)
  // exactly 4, and at y 82 leaves the box 4 the other way.
  eq('label spot: clear by exactly LAB_GAP is accepted', L.labelSpot(100, flat(101), 62, 34, 392, 10, 278), { x: 392, y: 95, crowded: false });
  eq('label spot: clear by exactly LAB_GAP above the line too', L.labelSpot(100, flat(82), 62, 34, 392, 10, 278), { x: 392, y: 95, crowded: false });
  // Where nothing is clear, the fallback asks labelY about the label's OWN span (xRight - w to
  // xRight). Widening past the plot makes that span backwards, which reports Infinity and would
  // wrongly read as "above is clear": a 352-wide label over 0..200 must still choose below.
  eq('label spot: the crowded fallback reads its own span, not a backwards one', L.labelSpot(100, flat(91), 352, 0, 200, 10, 278), { x: 200, y: 112, crowded: true });
}

// The week tiles' rank: an ordinal, never a bare percentage (which reads as a chance of rain).
{
  const want = { 0: '0th', 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 10: '10th', 11: '11th', 12: '12th', 13: '13th', 14: '14th',
    21: '21st', 22: '22nd', 23: '23rd', 50: '50th', 85: '85th', 91: '91st', 92: '92nd', 93: '93rd', 100: '100th', 101: '101st', 111: '111th', 112: '112th', 113: '113th' };
  for (const [n, w] of Object.entries(want)) eq(`ordinal ${n}`, L.ordinal(Number(n)), w);
  eq('week key: highs, today rounded', L.weekKey(84.6, 450, false), "Under each day, its rank among the 450 past highs around its date: today's 85th is warmer than 85 in 100.");
  eq('week key: lows, its own count', L.weekKey(22.5, 435, true), "Under each day, its rank among the 435 past lows around its date: today's 23rd is warmer than 23 in 100.");
  eq('week key: a 0th still has a key', L.weekKey(0, 450, false), "Under each day, its rank among the 450 past highs around its date: today's 0th is warmer than 0 in 100.");
  eq('week key: nothing before the 30 years', L.weekKey(null, 450, false), '');
  eq('week key: nothing with no record', L.weekKey(40, 0, false), '');
  ok('week key never says %', !/%/.test(L.weekKey(85, 450, false)));
}

// ---- opening on the reader's own town (ftd-here, 2026-12-02) ----
{
  const T = (name, lat, lon) => [name, '', 'X', lat, lon, 1, 0];
  const row = [T('A', 0, 0), T('B', 0, 1), T('C', 0, 2)];
  const r = L.nearest(row, 0, 1.4);
  eq('nearest: the middle of three, not the first or last', r[0][0], 'B');
  ok('nearest: 0.4 degrees on the equator is 44.5 km', Math.abs(r[1] - 44.48) < 0.05, r[1]);
  eq('nearest: a point past the last town', L.nearest(row, 0, 5)[0][0], 'C');
  eq('nearest: a point before the first', L.nearest(row.slice().reverse(), 0, -3)[0][0], 'A');
  // At 60 N a degree east is half a degree north: 55.6 km east beats 66.7 km north.
  eq('nearest: longitude shrinks with latitude', L.nearest([T('N', 60.6, 0), T('E', 60, 1)], 60, 0)[0][0], 'E');
  ok('nearest: on the town is 0 km', L.nearest(row, 0, 2)[1] === 0);
  eq('nearest: no towns', L.nearest([], 1, 1), null);
  // Two towns exactly as far away: the FIRST listed wins. Added 2026-12-03 — `h < bestH`
  // survived as `h <= bestH`, which silently hands a tie to the last town instead, and the
  // page prints that town's name. Equidistant towns are not exotic: a point halfway between
  // two is a tie to the last bit.
  eq('nearest: a tie goes to the first town listed',
     [L.nearest([T('First', 0, -1), T('Second', 0, 1)], 0, 0)[0][0],
      L.nearest([T('Second', 0, 1), T('First', 0, -1)], 0, 0)[0][0]], ['First', 'Second']);
  eq('nearest: two towns at the same spot pick the first', L.nearest([T('First', 10, 10), T('Second', 10, 10)], 10, 10)[0][0], 'First');
  // The Math.min(1, ...) clamp before asin is load-bearing, and the coordinates below are
  // not decorative — they are the ones that make it fire. Math.asin of anything over 1 is
  // NaN, so without the clamp this returns [town, NaN] and the page shows "NaN km".
  //
  // Getting here took two measurements, because the first measured the wrong quantity.
  // The haversine term h exceeds 1 often — 21,630 of 519,841 EXACT-antipode grid points —
  // but the clamp guards Math.sqrt(h), and for every one of those sqrt rounds back to
  // exactly 1.0, so asin is fine and the mutant survives. sqrt(h) > 1 needs
  // h >= 1 + 2*2^-52, which exact antipodes never reach: 0 of 12,967,201 grid points.
  // It takes a NEAR-antipodal pair, about 3 in 4,000,000 jittered ones. This is such a
  // pair, found by that search; keep the digits.
  ok('nearest: a town just off the antipodes is half the world away, not NaN',
     Math.abs(L.nearest([T('Anti', 64.20786763911987, -130.6119150146863)], -64.2078675314369, 49.38808561027875)[1] - 20015.11) < 0.05,
     L.nearest([T('Anti', 64.20786763911987, -130.6119150146863)], -64.2078675314369, 49.38808561027875)[1]);
  eq('nearest: and an exactly antipodal town is too', Math.round(L.nearest([T('Anti', 82, 0)], -82, -180)[1] * 100) / 100, 20015.11);
  const PL = JSON.parse(readFileSync(here("data/places.json"), "utf8"));
  const pa = PL.places.find((p) => p[0] === 'Palo Alto' && p[2] === 'United States');
  const near = L.nearest(PL.places, pa[3] + 0.01, pa[4] - 0.01);
  eq('nearest: beside Palo Alto is Palo Alto', L.placeLabel(near[0]), 'Palo Alto, California, United States');
  ok('nearest: ~1.4 km from it', Math.abs(near[1] - 1.41) < 0.05, near[1]);
  const has = (l) => l !== 'Gone';
  eq('start: the link first', L.startLabel('W', 'S', 'M', has), 'W');
  eq('start: then the town this browser last picked', L.startLabel(null, 'S', 'M', has), 'S');
  eq('start: then the biggest in the zone', L.startLabel(null, null, 'M', has), 'M');
  eq('start: a kept town no longer listed is skipped', L.startLabel(null, 'Gone', 'M', has), 'M');
  eq('start: a link to a town not listed falls to the kept one', L.startLabel('Gone', 'S', 'M', has), 'S');
  eq('start: nothing at all is London', L.startLabel(null, null, null, has), 'London, England, United Kingdom');
}

// --- the rate limit (ftd-limit) -------------------------------------------------------------
eq('limit: not a 429 is no limit', L.limitOf(500, 'Minutely API request limit exceeded.'), null);
eq('limit: 200 is no limit', L.limitOf(200, ''), null);
eq('limit: the minute, as Open-Meteo words it (live 2026-12-08)', L.limitOf(429, '{"error":true,"reason":"Minutely API request limit exceeded. Please try again in one minute."}'), 'minute');
eq('limit: the hour', L.limitOf(429, '{"reason":"Hourly API request limit exceeded. Please try again in the next hour."}'), 'hour');
eq('limit: the day', L.limitOf(429, '{"reason":"Daily API request limit exceeded. Please try again tomorrow."}'), 'day');
eq('limit: the month', L.limitOf(429, '{"reason":"Monthly API request limit exceeded."}'), 'month');
eq('limit: a 429 naming no window is the minute', L.limitOf(429, ''), 'minute');
eq('limit: a 429 with no body is the minute', L.limitOf(429, undefined), 'minute');
eq('limit: "one minute" in an hourly reason is still the hour', L.limitOf(429, 'Hourly limit; not one minute'), 'hour');
ok('limit: the wait covers the 28 s the refusal was measured to last', L.LIMIT_WAIT >= 28 && L.LIMIT_WAIT <= 60, L.LIMIT_WAIT);
ok('limit: the tries together reach past one minute', L.LIMIT_WAIT * L.LIMIT_TRIES > 60 && L.LIMIT_TRIES <= 4, L.LIMIT_TRIES);
// Both ranges above hold at 31 s and 4 tries as well as at 30 and 3, so they say why these
// numbers are allowed without saying which were chosen -- and the countdown Open-Meteo's
// refusal shows ("Trying again in 30 s") is the first one. Pinned beside the reasons, so a
// retune is a line someone changed on purpose rather than a drift nothing reported.
eq('limit: the wait and the tries are the measured ones', [L.LIMIT_WAIT, L.LIMIT_TRIES], [30, 3]);
eq('limit words: the minute counts down', L.limitWords('minute', 27), 'Open-Meteo, which serves the weather, takes only a few new towns a minute from one connection, and this one has had them. Trying again in 27 s…');
eq('limit words: the hour', L.limitWords('hour', 5), 'Open-Meteo, which serves the weather, has taken all it takes from this connection for the hour. Try again within the hour.');
eq('limit words: the day', L.limitWords('day'), 'Open-Meteo, which serves the weather, has taken all it takes from this connection for the day. Try again tomorrow.');
eq('limit words: the month', L.limitWords('month'), 'Open-Meteo, which serves the weather, has taken all it takes from this connection for the month. Try again next month.');

// --- the rain line's words (ftd-odds, 2026-12-09) ---------------------------------------
// "1.1 mm (92% chance of rain), a dry day" read as a contradiction on 1 town-day in 12; the
// line now calls printed rain under 2.5 mm light, and says so when the chance and amount part.
{
  const S = (vs) => vs.map((v, i) => ({ year: 2000 + i, off: 0, v }));
  const of = (n, k, v) => [...Array(k).fill(v), ...Array(n - k).fill(0)];
  const D = [2026, 12, 9], dry = S(of(100, 10, 5)), wetland = S(of(100, 85, 5));
  const line = (pool, x, c, u = 'C') => L.rainRest(L.rain(pool, x), x, c, u, D);
  const tail = ' Around 9 December, 10 of the 100 past days (10%) were wet, meaning 2.5 mm or more.';
  eq('rain line: 0 mm at a low chance is a plain dry day', line(dry, 0, 5), ' (5% chance of rain), a dry day, as is usual for the date.' + tail);
  eq('rain line: 1.1 mm at 92% is light rain, not "a dry day"', line(dry, 1.1, 92),
    ' (92% chance of rain), only light rain, under the 2.5 mm that makes a wet day, so a dry day, as is usual for the date.' + tail);
  eq('rain line: light rain where wet days are the rule says unusual', line(wetland, 1.1, 92),
    ' (92% chance of rain), only light rain, under the 2.5 mm that makes a wet day, so a dry day, which is unusual for the date. Around 9 December, 85 of the 100 past days (85%) were wet, meaning 2.5 mm or more.');
  eq('rain line: 0 mm at 80% says the two disagree, and the chance is not repeated', line(dry, 0, 80),
    ', a dry day, as is usual for the date. But the forecast also gives an 80% chance of rain: the chance comes from about 30 runs of a coarser model and the amount from the main one, and here they disagree, so do not count on the dry day.' + tail);
  ok('rain line: exactly 50% is a clash', line(dry, 0, 50).includes(' But the forecast also gives a 50% chance'));
  eq('rain line: 49% is not', line(dry, 0, 49), ' (49% chance of rain), a dry day, as is usual for the date.' + tail);
  ok('rain line: 49.6% rounds to 50 and clashes, as printed', line(dry, 0, 49.6).includes('a 50% chance'));
  const wetTail = ' Around 9 December, 10 of the 100 past days (10%) were wet, meaning 2.5 mm or more; 12 mm is more than 100% of those wet days.';
  eq('rain line: 12 mm at 10% says not to count on the rain', line(dry, 12, 10),
    ', a wet day, which is unusual for the date. But the forecast gives only a 10% chance of rain: the chance comes from about 30 runs of a coarser model and the amount from the main one, and here they disagree, so do not count on the rain.' + wetTail);
  eq('rain line: 12 mm at exactly 20% does not clash', line(dry, 12, 20), ' (20% chance of rain), a wet day, which is unusual for the date.' + wetTail);
  ok('rain line: 12 mm at 19% does', line(dry, 12, 19).includes('only a 19% chance'));
  eq('rain line: light rain never clashes, whatever the chance', line(dry, 1.1, 0).startsWith(' (0% chance of rain), only light rain'), true);
  eq('rain line: no chance in the forecast, no parenthesis', line(dry, 0, null), ', a dry day, as is usual for the date.' + tail);
  // "Light" is what the reader sees: 0.12 mm prints 0.00 in but 0.1 mm.
  ok('rain line: 0.12 mm in inches prints 0.00 and is a dry day', line(dry, 0.12, 5, 'F').startsWith(' (5% chance of rain), a dry day'));
  ok('rain line: 0.13 mm in inches prints 0.01 and is light', line(dry, 0.13, 5, 'F').startsWith(' (5% chance of rain), only light rain, under the 0.10 in'));
  ok('rain line: 0.04 mm prints 0.0 mm, a dry day', line(dry, 0.04, 5).startsWith(' (5% chance of rain), a dry day'));
  ok('rain line: 0.05 mm prints 0.1 mm, light', line(dry, 0.05, 5).startsWith(' (5% chance of rain), only light'));
  for (const [c, a] of [[8, 'an'], [11, 'an'], [18, 'an'], [80, 'an'], [89, 'an'], [50, 'a'], [9, 'a'], [90, 'a'], [100, 'a'], [1, 'a']])
    ok(`rain line: ${a} ${c}%`, line(dry, 0, Math.max(c, 50)).includes(` ${Math.max(c, 50) === c ? a : 'a'} ${Math.max(c, 50)}% chance`) && L.an(c) === a, L.an(c));
  eq('rain line: the clash threshold is the measured one', L.CLASH, 50);
}

eq('a nil gap names the same degree the card shows (raw 10.5, by 0.04 -> 10)', L.gapWords({ n: 7, by: 0.04, raw: 10.5, x: 10.46 }, 'C'),
  "Over the last 7 days the forecast model and the record agreed here to within 0.05°C, so the forecast's 10°C is used as it stands.");
console.log(`${fail ? 'FAILED' : 'ok'}: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
