// MARKET-CONTEXT CORRECTNESS — the last closed 4H bar, on every chart, measured
// over windows that are lengths of time.
//
// Every candle here is SYNTHETIC: the seeded generator in tests/fixtures, with
// bars removed, repeated or altered per scenario. No market data is read.
// Every expected value comes from an ORACLE below — plain JavaScript that looks
// bars up by TIMESTAMP in a Map — and never from the script under test. The
// oracle knows nothing about bar counts, buffers or request.security, which is
// the point: "the close 24 hours earlier" is defined once, by time, and the
// indicator either agrees with it or prints nothing.
//
// A reading is always compared against the oracle FOR THE BAR THE SCRIPT SAYS IT
// HOLDS (its own reported context-bar time). Which bar that should be is asserted
// separately, through the feed status. That keeps "is this number right for its
// bar" and "is this the right bar" as two questions with two answers.

import { pathToFileURL } from 'node:url';
import {
  run, ser, eq, fin, check, note, section, results, CHART, ALT,
  BASE, RAW, asMode, setConst, setInput, readTable, bser, decode, buildSeries, dailyOf, dailySeries, enable, extMaster, wire,
} from './harness.mjs';
import { generate, START } from './fixtures/synthetic.mjs';

const H4 = 14_400_000;
const DAY = 86_400_000;
const T0 = START;                            // 00:00 UTC, so bar 0 opens a day

// ------------------------------------------------------------- the candles ---
// The seeded generator's own rows, taken from its first bar: always synthetic,
// whatever BTC_DATA points the rest of the suite at.
const GEN = generate().rows;
const mk = (n) => GEN.slice(0, n).map((r) => ({ ...r }));
const without = (rows, ...idx) => rows.filter((_, i) => !idx.includes(i));
const patch = (rows, i, p) => rows.map((r, j) => (j === i ? { ...r, ...p } : r));

// `parts` chart bars per 4H bar. Their shape is irrelevant to the context, which
// is requested from the real 4H series; it only has to be a different series.
const split = (rows, parts) => rows.flatMap((r) => Array.from({ length: parts }, (_, n) => {
  const c = r.open + ((r.close - r.open) * (n + 1)) / parts;
  const k = r.spotClose / r.close;
  return {
    ...r, t: r.t + (n * H4) / parts, open: c, high: c * 1.001, low: c * 0.999, close: c, volume: r.volume / parts,
    spotOpen: c * k, spotHigh: c * k, spotLow: c * k, spotClose: c * k, spotVolume: r.spotVolume / parts,
  };
}));

// --------------------------------------------------------------- the runs ----
// Extra observation points, appended like the harness's own. All five names exist
// on both sides of this change, so the same file runs against the old source.
const PROBES = ['rT', 'spotT', 'oiT', 'premN', 'dSma200'];
// `+ 0`: the offline runtime skips a plot whose value is undefined, which is what
// a request leaves behind on a chart bar the feed has no bar for, and every later
// value of that plot would then sit one bar early. Arithmetic turns it into NaN.
const probed = (src) => src + PROBES.map((v) => `\nplot(${v} + 0, "x_${v}", display = display.none)`).join('') + '\n';
const SRC = probed(BASE);

// Each feed gets its own rows, so a fault can be injected into one and not the
// others. The chart runs on an unrelated symbol with every bar present.
const TFNAME = { 1: '240', 4: '60', 16: '15', 48: '5' };
async function scene({ chart, ref = chart, spot = chart, oi = chart, source = SRC, parts = 1, usdOI = false, days = false, noDay = [], ...opts }) {
  const feeds = {
    'BTCUSDT.P': buildSeries(ref)['BTCUSDT.P'],
    BTCUSDT: buildSeries(spot).BTCUSDT,
    'BTCUSDT.P_OI': buildSeries(oi, { usdOI })['BTCUSDT.P_OI'],
    [ALT]: buildSeries(chart)[ALT],
  };
  const bars = parts === 1 ? chart : split(chart, parts);
  const byTf = { '240': feeds };
  // days: serve real daily bars of the reference rows, less the ones in `noDay`,
  // instead of letting the runtime count six 4H bars to a day.
  if (days) byTf.D = dailySeries(dailyOf(ref).filter((r) => !noDay.includes(r.t)));
  if (parts !== 1) byTf[TFNAME[parts]] = { ...buildSeries(bars) };
  const ctx = await run(bars, { source, chart: ALT, tf: TFNAME[parts], byTf, ...opts });
  // One value per 4H PERIOD — the first chart bar of each — so index k means
  // "the 4H period that opens at chart[k].t" whatever the chart timeframe is.
  const per = (a) => a.filter((_, j) => j % parts === 0);
  const d = decode(ctx);
  for (const g of Object.values(d)) for (const k of Object.keys(g)) g[k] = per(g[k]);
  return { ctx, bars, d, v: (hook) => per(ser(ctx, hook)), b: (name) => per(bser(ctx, name)) };
}

// HOW A FAULT IS INJECTED, and why only these ways.
//   outage   the bar is missing from the chart AND every feed. The request then
//            returns the previous existing bar, exactly as on TradingView.
//   one feed a bar is missing from ONE feed, but never the bar the chart is
//            inside when it is read: for a chart bar with no bar at all in the
//            feed the offline runtime returns nothing, where TradingView carries
//            the last value forward. That one difference is a manual check.
const outage = (rows, ...idx) => without(rows, ...idx);

// ---------------------------------------------------------------- oracle -----
const mapOf = (rows) => new Map(rows.map((r) => [r.t, r]));
const NaNor = (x) => (x == null || !Number.isFinite(x) ? NaN : x);

const O = {
  px24: (ref, T) => {
    const a = ref.get(T), b = ref.get(T - DAY);
    return a && b && b.close > 0 ? a.close / b.close - 1 : NaN;
  },
  // Mean volume of the same time of day over the previous 28 days, released on
  // at least `minDays` of them. Zero volume is not an observation.
  slot: (m, T, key, minDays = 21) => {
    const cur = m.get(T)?.[key];
    let acc = 0, n = 0;
    for (let k = 1; k <= 28; k++) { const v = m.get(T - k * DAY)?.[key]; if (v > 0) { acc += v; n += 1; } }
    return cur > 0 && n >= minDays ? cur / (acc / n) : NaN;
  },
  premium: (ref, spot, T) => {
    const a = ref.get(T), b = spot.get(T);
    return a && b && a.close > 0 && b.spotClose > 0 ? a.close / b.spotClose - 1 : NaN;
  },
  oiChg: (ref, oi, T, span) => {
    const ok = (t) => ref.has(t) && oi.get(t)?.oi > 0;
    return ok(T) && ok(T - span) ? oi.get(T).oi / oi.get(T - span).oi - 1 : NaN;
  },
  // z-score and sample count of `f` over the 30 DAYS ending at T: every context
  // bar inside that span that carried a value. Population sd, as in the script.
  norm: (f, T, minN = 45) => {
    const xs = [];
    for (let j = 0; j < 180; j++) { const v = f(T - j * H4); if (Number.isFinite(v)) xs.push(v); }
    const cur = f(T), n = xs.length;
    if (n < minN || !Number.isFinite(cur)) return { z: NaN, p: NaN, n };
    const m = xs.reduce((s, x) => s + x, 0) / n;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / n);
    // Rank among the OTHER samples of the window (xs[0] is the value itself).
    const le = xs.slice(1).filter((x) => x <= cur).length;
    return { z: sd > 0 ? (cur - m) / sd : NaN, p: sd > 0 ? (100 * le) / (n - 1) : NaN, n };
  },
  // Wilder's ATR over CONSECUTIVE, PRICED 4H bars, keyed by bar time. A missing
  // or repeated bar, or one whose price is zero or negative, ends the run: the
  // average starts again from the next usable bar and exists once `len` of them
  // follow each other. The first bar of a run has no previous close to range
  // against, so its true range is high minus low.
  atr: (rows, len = 14) => {
    const out = new Map();
    let a = NaN, sum = 0, n = 0, prev = null;
    for (const r of rows) {
      const ok = r.close > 0 && r.high > 0 && r.low > 0;
      const cont = ok && prev?.ok && r.t - prev.t === H4;
      if (!cont) { a = NaN; sum = 0; n = 0; }
      if (ok) {
        const tr = cont ? Math.max(r.high - r.low, Math.abs(r.high - prev.close), Math.abs(r.low - prev.close)) : r.high - r.low;
        n += 1;
        if (n <= len) { sum += tr; if (n === len) a = sum / len; } else a = (a * (len - 1) + tr) / len;
        if (n >= len) out.set(r.t, a);
      }
      prev = { ...r, ok };
    }
    return out;
  },
  // The daily bar the runtime aggregates from 4H bars: the close of the last 4H
  // bar present in that UTC day, absent if the day has no bar at all.
  dayClose: (ref, D) => {
    for (let s = 5; s >= 0; s--) { const r = ref.get(D + s * H4); if (r) return r.close; }
    return NaN;
  },
  // Value as of the last CLOSED day before chart time t, over `len` consecutive days.
  mom: (ref, t, len = 84) => {
    const D = t - (t % DAY) - DAY;
    for (let k = 0; k <= len; k++) if (!Number.isFinite(O.dayClose(ref, D - k * DAY))) return NaN;
    if (!(O.dayClose(ref, D) > 0 && O.dayClose(ref, D - len * DAY) > 0)) return NaN;
    return O.dayClose(ref, D) / O.dayClose(ref, D - len * DAY) - 1;
  },
  sma: (ref, t, len = 200) => {
    const D = t - (t % DAY) - DAY;
    let s = 0;
    // A close of zero or below is not a price, and a mean over one is not a mean.
    for (let k = 0; k < len; k++) { const c = O.dayClose(ref, D - k * DAY); if (!(c > 0)) return NaN; s += c; }
    return s / len;
  },
};

const near = (a, b, tol = 1e-8) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
// Compare a plotted series against oracle(T) at every chart bar that holds a
// context bar. Returns [bars compared, bars wrong, first wrong bar].
//
// A bar on which a feed the reading `needs` is not usable is skipped: the oracle
// says what the number is for a bar, not whether the feed was fit to show it,
// and that second question is asserted on its own through the status codes.
function against(sc, hook, oracle, { tol = 1e-8, needs = ['ref'] } = {}) {
  const got = sc.v(hook), rT = sc.v('x_rT');
  let n = 0, bad = 0, first = '';
  for (let i = 0; i < got.length; i++) {
    if (!Number.isFinite(rT[i]) || needs.some((f) => sc.d.stat[f][i] < 3)) continue;
    const want = NaNor(oracle(rT[i], i));
    n += 1;
    if (!near(NaNor(got[i]), want, tol)) { bad += 1; first ||= `bar ${i}: got ${got[i]}, want ${want}`; }
  }
  return [n, bad, first];
}
const row = (ctx, name) => readTable(ctx).find((l) => l.startsWith(name + ' |')) ?? '(row absent)';
const head = (ctx) => readTable(ctx)[1] ?? '';

// Everything the context computes, read on every chart timeframe.
const FIELDS = [
  't_refClose', 't_atr14', 't_rvol30', 't_volPct', 't_trendDist', 't_mom12w', 't_px24',
  't_oiChg4', 't_oiChg24', 't_oiZ4', 't_oiZ24', 't_oiZ24s', 't_oiP4', 't_oiP24', 't_oiN24',
  't_premium', 't_premZ', 't_premP', 't_partRaw', 't_partZ', 't_partP',
  't_rvolSpot', 't_rvolSpotZ', 't_rvolSpotP', 't_rvolPerp', 't_rvolPerpZ', 't_rvolPerpP',
  't_trSt', 't_oi24St', 't_trendScore', 't_anomCount', 't_evPush', 't_evDup',
  't_statPack', 't_dirPack', 't_lvlPack', 'x_rT', 'x_spotT', 'x_oiT', 'x_premN', 'x_dSma200',
];
const tryConst = (src, name, v) => { try { return setConst(src, name, v); } catch { return src; } };

// ============================================================================
// 1. ONE READING PER MOMENT, ON EVERY CHART
async function parityChecks() {
  section('CONTEXT 1 — the same closed 4H reading on 5m, 15m, 1H and 4H at the same moment');

  // Field by field against the 4H chart. `rows` must span whatever daily window
  // the source is carrying, or the daily fields would agree by both being empty.
  const parity = async (label, parts, rows, source) => {
    const four = (await scene({ chart: rows, source })).ctx;
    const { ctx, bars } = await scene({ chart: rows, source, parts });
    let n = 0, bad = 0, first = '';
    const live = new Set();
    for (const f of FIELDS) {
      const a = ser(ctx, f), b = ser(four, f);
      for (let j = 0; j < bars.length; j++) {
        const k = Math.floor(j / parts);
        n += 1;
        if (Number.isFinite(a[j])) live.add(f);
        if (!eq(a[j], b[k])) { bad += 1; first ||= `${f} at ${label} bar ${j} (4H bar ${k}): ${a[j]} vs ${b[k]}`; }
      }
    }
    check(bad === 0, `${label} chart equals the 4H chart on all ${FIELDS.length} fields at every bar (${n} comparisons, ${bad} differ)`);
    if (first) note(first);
    const empty = FIELDS.filter((f) => !live.has(f));
    check(empty.length === 0, `${label}: every compared field carries data, so equal is not "both empty" (empty: ${empty.join(', ') || 'none'})`);
    return { ctx, four, bars };
  };

  // 1H over 230 days, with the real 200-day and 12-week windows.
  const long = mk(1380);
  const vol60 = setConst(SRC, 'VOL_PCT_WIN', 60);
  const h1 = await parity('1H', 4, long, vol60);

  // Around a 4H boundary: the reading is held through the last chart bar of the
  // period and steps on the first bar of the next, never in between.
  const ref1 = ser(h1.ctx, 't_refClose');
  let midStep = 0, edgeStep = 0;
  for (let j = 8; j < h1.bars.length; j++) {
    if (eq(ref1[j], ref1[j - 1])) continue;
    if (j % 4 === 0) edgeStep += 1; else midStep += 1;
  }
  check(midStep === 0 && edgeStep > 1000, `1H: the context steps only on the first bar of a 4H period (${edgeStep} steps there, ${midStep} elsewhere)`);

  // Around a daily rollover: the daily values step on the first bar of the UTC
  // day and only there, and are the previous CLOSED day's on both charts.
  const refMap = mapOf(long);
  for (const [name, hook, oracle] of [['12W momentum', 't_mom12w', O.mom], ['200-day mean', 'x_dSma200', O.sma]]) {
    const v = ser(h1.ctx, hook);
    let offDay = 0, onDay = 0, wrong = 0, seen = 0;
    for (let j = 1; j < h1.bars.length; j++) {
      const t = h1.bars[j].t;
      if (!eq(v[j], v[j - 1])) { if (t % DAY === 0) onDay += 1; else offDay += 1; }
      if (Number.isFinite(v[j])) { seen += 1; if (!near(v[j], oracle(refMap, t), 1e-7)) wrong += 1; }
    }
    check(offDay === 0 && onDay > 20, `1H: ${name} changes only on the first bar of a UTC day (${onDay} rollovers, ${offDay} changes elsewhere)`);
    check(seen > 0 && wrong === 0, `1H: ${name} is the last closed day's value by the oracle (${seen} bars)`);
  }

  // 15m and 5m over a shorter span. The daily windows are shortened so they
  // still fill; the 4H windows are the shipped ones.
  const short = mk(260);
  const shortSrc = tryConst(tryConst(vol60, 'D_MA_LEN', 12), 'D_MOM_DAYS', 9);
  await parity('15m', 16, short, shortSrc);
  await parity('5m', 48, short, shortSrc);
}

// ============================================================================
// 2. NO LOOKAHEAD, NO REPAINTING
async function repaintChecks() {
  section('CONTEXT 2 — deleting the future changes nothing; the forming 4H bar changes nothing');

  const rows = mk(400);
  const diff = (a, b, upto, map = (i) => i) => {
    let n = 0, bad = 0, first = '';
    for (const f of FIELDS) {
      const x = ser(a, f), y = ser(b, f);
      for (let i = 0; i < upto; i++) { n += 1; if (!eq(x[i], y[map(i)])) { bad += 1; first ||= `${f} at bar ${i}: ${x[i]} vs ${y[map(i)]}`; } }
    }
    return [n, bad, first];
  };

  // The forming bar. Same history, a different last 4H bar in every feed: the
  // reading on that bar must not move, because it describes the bar before it.
  const moved = patch(rows, 399, {
    close: rows[399].close * 1.09, high: rows[399].high * 1.12, volume: rows[399].volume * 6,
    spotClose: rows[399].spotClose * 0.95, spotVolume: rows[399].spotVolume * 4, oi: rows[399].oi * 1.2,
  });
  const a = (await scene({ chart: rows })).ctx, b = (await scene({ chart: moved })).ctx;
  let n = 0, bad = 0, first = '';
  for (const f of FIELDS) { n += 1; if (!eq(ser(a, f)[399], ser(b, f)[399])) { bad += 1; first ||= `${f}: ${ser(a, f)[399]} vs ${ser(b, f)[399]}`; } }
  check(bad === 0, `4H chart: changing the forming bar's price, volume and OI moves none of ${n} readings on it (${bad} moved)`);
  if (first) note(first);

  // Truncation at a bar boundary, 4H chart.
  const cut = (await scene({ chart: rows.slice(0, 300) })).ctx;
  const [n4, bad4, first4] = diff(cut, a, 300);
  check(bad4 === 0, `4H chart: deleting 100 future bars leaves all ${n4} earlier values identical, the last bar included`);
  if (first4) note(first4);

  // Truncation INSIDE a 4H period, 1H chart: the chart stops two hours into 4H
  // bar 300, and the 4H feed's last bar is the half-formed one.
  const full = await scene({ chart: rows, parts: 4 });
  const half = { ...rows[300], close: rows[300].open * 1.01, high: rows[300].open * 1.02, volume: rows[300].volume / 2, spotClose: rows[300].spotOpen * 1.01 };
  const upto = 300 * 4 + 2;
  const feeds = [...rows.slice(0, 300), half];
  const part = await run(split(rows, 4).slice(0, upto), {
    source: SRC, chart: ALT, tf: '60',
    byTf: { '240': { ...buildSeries(feeds), [ALT]: buildSeries(feeds)[ALT] }, '60': buildSeries(split(rows, 4).slice(0, upto)) },
  });
  const [nL, badL, firstL] = diff(part, full.ctx, upto);
  check(badL === 0, `1H chart: cutting the data two hours into a 4H bar leaves all ${nL} earlier values identical`);
  if (firstL) note(firstL);

  // An adapter is a chart-timeframe plot. Its sample for a closed context bar is
  // the value it held when that bar closed, not the one on the forming bar.
  let fund = enable(extMaster(SRC), 'funding');
  fund = wire(fund, 'Aggregated funding rate', 'extFunding = (close - open) / open * 0.01');
  const fa = (await scene({ chart: rows, source: fund })).ctx, fb = (await scene({ chart: moved, source: fund })).ctx;
  const ra = ser(fa, 't_fundRaw')[399], rb = ser(fb, 't_fundRaw')[399];
  check(Number.isFinite(ra) && eq(ra, rb), `external adapter: the forming bar's plot value does not reach the reading (${ra} vs ${rb})`);
  const wantFund = ((buildSeries(rows)[ALT][398].close - buildSeries(rows)[ALT][398].open) / buildSeries(rows)[ALT][398].open) * 0.01;
  check(near(ra, wantFund, 1e-9), 'external adapter: the sample is the plot value on the last closed chart bar');
}

// ============================================================================
// 3. WINDOWS ARE LENGTHS OF TIME
async function windowChecks() {
  section('CONTEXT 3 — a missing bar stretches no window: every duration is checked by timestamp');

  // One 4H bar missing everywhere — an exchange outage.
  const whole = mk(330), GAP = 280;
  const rows = outage(whole, GAP), ref = mapOf(rows);
  const sc = await scene({ chart: rows });
  const rT = sc.v('x_rT');
  const at = (k) => rT.findIndex((t) => t === whole[k].t);

  // The bar after the gap is where "six bars back" and "24 hours back" part.
  const after = at(GAP + 1);
  check(after > 0, 'the context reaches the bar after the missing one');
  const px = sc.v('t_px24');
  note(`PRICE 24H on the bar after the gap: ${px[after]} — 24h by timestamp ${O.px24(ref, whole[GAP + 1].t)}, six bars back ${whole[GAP + 1].close / whole[GAP - 6].close - 1}`);

  let [n, bad, first] = against(sc, 't_px24', (T) => O.px24(ref, T));
  check(n > 300 && bad === 0, `PRICE 24H is the change against the bar 24 hours earlier, or absent (${n} bars, ${bad} wrong)`);
  if (first) note(first);
  // Six bars after the gap the earlier endpoint IS the missing bar.
  check(Number.isNaN(px[at(GAP + 6)]) && Number.isFinite(px[at(GAP + 7)]), 'PRICE 24H is absent when the bar 24 hours earlier does not exist, not taken from 28 hours earlier');

  [n, bad, first] = against(sc, 't_rvolPerp', (T) => O.slot(ref, T, 'volume'));
  check(n > 300 && bad === 0 && fin(sc.v('t_rvolPerp')).length > 150, `PERP RVOL compares against the same time of day by timestamp (${n} bars, ${bad} wrong)`);
  if (first) note(first);
  [n, bad, first] = against(sc, 't_rvolSpot', (T) => O.slot(ref, T, 'spotVolume'));
  check(n > 300 && bad === 0, `SPOT RVOL likewise (${n} bars, ${bad} wrong)`);
  if (first) note(first);

  [n, bad, first] = against(sc, 't_oiChg24', (T) => O.oiChg(ref, ref, T, DAY));
  check(n > 300 && bad === 0, `OI 24H is the change over 24 hours of context time (${n} bars, ${bad} wrong)`);
  if (first) note(first);
  [n, bad, first] = against(sc, 't_oiChg4', (T) => O.oiChg(ref, ref, T, H4));
  check(n > 300 && bad === 0, `OI 4H is the change over 4 hours of context time (${n} bars, ${bad} wrong)`);
  if (first) note(first);

  // Built-ins that count bars: released only while the bars are consecutive.
  const atr = sc.v('t_atr14'), rv = sc.v('t_rvol30');
  const count = (a, lo, hi) => a.slice(lo, hi).filter(Number.isFinite).length;
  check(count(atr, after, after + 13) === 0 && Number.isFinite(atr[after + 13]) && Number.isFinite(atr[after - 1]),
    'ATR(14) is withheld until 14 consecutive bars exist again after the gap, and returns on the 14th');
  check(count(rv, after, after + 30) === 0 && Number.isFinite(rv[after + 30]) && Number.isFinite(rv[after - 1]),
    'realised volatility is withheld until 30 consecutive returns exist again, and returns on the 31st bar');
  // The chart bar after the outage expects the missing bar and holds the one before it.
  const held = at(GAP - 1);
  check(rows[held].t === whole[GAP + 1].t && sc.d.stat.ref[held] === 3 && sc.d.stat.spot[held] === 3,
    'on the chart bar after the outage every feed reads 1 BAR OLD: it holds the bar before the missing one and says so');

  // The volatility percentile, at a window short enough to test.
  const short = setConst(SRC, 'VOL_PCT_WIN', 60);
  const v = await scene({ chart: rows, source: asMode(short, 'Detailed') });
  const vp = v.v('t_volPct');
  check(Number.isFinite(vp[after - 1]) && count(vp, after, after + 90) === 0,
    'the volatility percentile is withheld until its whole window is consecutive again (60 + 30 bars), not ranked across the gap');
  check(/INSUFFICIENT SAMPLE/.test(row(v.ctx, 'VOLATILITY')), `...and the row says INSUFFICIENT SAMPLE rather than NORMAL (${row(v.ctx, 'VOLATILITY')})`);
  const clean = await scene({ chart: whole, source: short });
  const firstVp = clean.v('t_volPct').findIndex(Number.isFinite);
  check(clean.v('x_rT')[firstVp] === whole[90].t && Number.isFinite(clean.v('t_volPct').at(-1)),
    'with no bar missing it appears on the first bar with 60 + 30 consecutive returns behind it, and stays');

  // The normalisation window is 30 DAYS. Two days of missing bars leave 168
  // samples in it, not 180 reaching two days further back.
  const many = outage(mk(430), ...Array.from({ length: 12 }, (_, i) => 330 + i)), mm = mapOf(many);
  const m = await scene({ chart: many });
  const prem = (T) => O.premium(mm, mm, T);
  [n, bad, first] = against(m, 'x_premN', (T) => O.norm(prem, T).n);
  check(n > 400 && bad === 0, `the percentile / z window holds the samples of the last 30 days by timestamp (${n} bars, ${bad} wrong)`);
  if (first) note(first);
  note(`sample count on the last bar: ${m.v('x_premN').at(-1)} (30 days minus the 12 missing bars = 168)`);
  [n, bad, first] = against(m, 't_premZ', (T) => O.norm(prem, T).z, { tol: 2e-3 });
  check(n > 400 && bad === 0 && fin(m.v('t_premZ')).length > 300, `PREMIUM z equals the oracle's z over that 30-day window (${n} bars, ${bad} wrong)`);
  if (first) note(first);

  // Daily windows. A whole UTC day missing.
  const day = 20;
  const yr = outage(mk(1560), ...Array.from({ length: 6 }, (_, i) => day * 6 + i)), md = mapOf(yr);
  const dd = await scene({ chart: yr });
  const mom = dd.v('t_mom12w'), sma = dd.v('x_dSma200');
  let momBad = 0, smaBad = 0, momNa = 0, momOk = 0, smaOk = 0, firstD = '';
  for (let i = 0; i < yr.length; i++) {
    const wm = O.mom(md, yr[i].t), ws = O.sma(md, yr[i].t);
    if (!near(NaNor(mom[i]), wm, 1e-7)) { momBad += 1; firstD ||= `momentum at bar ${i}: got ${mom[i]}, want ${wm}`; }
    if (!near(NaNor(sma[i]), ws, 1e-7)) { smaBad += 1; firstD ||= `200MA at bar ${i}: got ${sma[i]}, want ${ws}`; }
    if (Number.isNaN(mom[i]) && yr[i].t > T0 + 86 * DAY) momNa += 1;
    if (Number.isFinite(mom[i])) momOk += 1;
    if (Number.isFinite(sma[i])) smaOk += 1;
  }
  check(momBad === 0 && momOk > 300 && momNa > 100, `MOMENTUM 12W spans 84 consecutive days or is absent (${momOk} bars with a value, ${momNa} withheld because the span crosses the missing day, ${momBad} wrong)`);
  check(smaBad === 0 && smaOk > 100, `the daily 200MA spans 200 consecutive days or is absent (${smaOk} bars with a value, ${smaBad} wrong)`);
  if (firstD) note(firstD);
}

// ============================================================================
// 4. HOW MANY DAYS MAKE A 28-DAY COMPARISON
async function slotChecks() {
  section('CONTEXT 4 — a "28-day" slot comparison is not released on five days');

  const rows = mk(200), ref = mapOf(rows);
  const sc = await scene({ chart: rows });
  const rv = sc.v('t_rvolPerp'), rT = sc.v('x_rT');
  const firstAt = rv.findIndex(Number.isFinite);
  const days = (rT[firstAt] - T0) / DAY;
  check(Math.floor(days) === 21, `PERP RVOL first appears with 21 earlier same-slot days behind it (first value on day ${days.toFixed(2)})`);
  const [n, bad, first] = against(sc, 't_rvolPerp', (T) => O.slot(ref, T, 'volume'));
  check(bad === 0, `...and equals the oracle's 28-day same-slot ratio wherever it is shown (${n} bars)`);
  if (first) note(first);
  const [ns, bads] = against(sc, 't_rvolSpot', (T) => O.slot(ref, T, 'spotVolume'));
  check(bads === 0, `SPOT RVOL likewise (${ns} bars)`);
  check(/^RVOL_MIN_DAYS\s*=\s*21$/m.test(RAW), 'the floor is a named constant, 21 of 28 days');
}

// ============================================================================
// 5. ACROSS FEEDS: THE SAME BAR OR NOTHING
async function syncChecks() {
  section('CONTEXT 5 — spot against perp, and OI against price, only when their bars carry the same timestamp');

  // 220 days, so the daily feed is live and the header can say more than ISSUE.
  const rows = mk(1320), all = mapOf(rows);
  const i = rows.length - 1, iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString().slice(0, 16) : 'none');
  // Spot is missing the bar the last chart bar's context comes from.
  const spotRows = without(rows, i - 1), sp = mapOf(spotRows);
  const s = await scene({ chart: rows, spot: spotRows, source: asMode(SRC, 'Detailed') });
  note(`last bar: reference bar ${iso(s.v('x_rT')[i])} · spot bar ${iso(s.v('x_spotT')[i])} · spot status ${s.d.stat.spot[i]}`);
  check(s.d.stat.ref[i] === 4 && s.d.stat.spot[i] === 3, 'reference is FRESH and spot is 1 BAR OLD — both individually usable');
  check(Number.isNaN(s.v('t_premium')[i]), `PREMIUM is not computed from a perp bar and an older spot bar (got ${s.v('t_premium')[i]})`);
  check(Number.isNaN(s.v('t_partRaw')[i]) && Number.isNaN(s.v('t_rvolSpot')[i]), 'participation and spot RVOL are withheld with it');
  check(/TIME MISMATCH/.test(row(s.ctx, 'PREMIUM *')), `the PREMIUM row says TIME MISMATCH (${row(s.ctx, 'PREMIUM *')})`);
  check(/DATA DELAYED/.test(head(s.ctx)), `the header says DATA DELAYED, not DATA OK (${head(s.ctx)})`);
  let [n, bad, first] = against(s, 't_premium', (T) => O.premium(all, sp, T), { needs: ['ref', 'spot'] });
  check(n > 1300 && bad === 0 && fin(s.v('t_premium')).length > 1300, `on every bar, PREMIUM is perp and spot of one timestamp or absent (${n} bars, ${bad} wrong)`);
  if (first) note(first);

  // Open interest is missing that bar instead.
  const oiRows = without(rows, i - 1), om = mapOf(oiRows);
  const o = await scene({ chart: rows, oi: oiRows, source: asMode(SRC, 'Detailed') });
  check(o.d.stat.oi[i] === 3 && Number.isNaN(o.v('t_oiChg24')[i]) && Number.isNaN(o.v('t_oiChg4')[i]),
    'an OI bar older than the price bar produces no OI change');
  check(/TIME MISMATCH/.test(row(o.ctx, 'OI 4H *')) && !/NORMAL/.test(row(o.ctx, 'OI 4H *')), `the OI row says TIME MISMATCH, not NORMAL (${row(o.ctx, 'OI 4H *')})`);
  check(readTable(o.ctx).some((l) => /INSUFFICIENT DATA/.test(l)), 'market mechanics (price against OI) reads INSUFFICIENT DATA');
  [n, bad, first] = against(o, 't_oiChg24', (T) => O.oiChg(all, om, T, DAY), { needs: ['ref', 'oi'] });
  check(n > 1300 && bad === 0 && fin(o.v('t_oiChg24')).length > 1300, `on every bar, OI 24H uses two OI observations stamped with their own reference bars (${n} bars, ${bad} wrong)`);
  if (first) note(first);
  const dec = await scene({ chart: rows, oi: oiRows });
  check(!/\| Normal \|/.test(row(dec.ctx, 'POSITIONING')), `Decision: POSITIONING does not read Normal without a reading (${row(dec.ctx, 'POSITIONING')})`);
}

// ============================================================================
// 6. PERCENTILE AND Z AT THE EDGES
async function normChecks() {
  section('CONTEXT 6 — too few samples and zero variance are states, not NORMAL');

  // No variation: spot trades exactly at the perp price, so the premium is 0.
  const rows = mk(300).map((r) => ({ ...r, spotOpen: r.open, spotHigh: r.high, spotLow: r.low, spotClose: r.close }));
  const flat = await scene({ chart: rows, source: asMode(SRC, 'Detailed') });
  const z = flat.v('t_premZ').at(-1), p = flat.v('t_premP').at(-1);
  check(flat.v('t_premium').at(-1) === 0 && flat.v('x_premN').at(-1) === 180, 'a premium of exactly zero on 180 samples: the raw value is present');
  check(Number.isNaN(z) && Number.isNaN(p), `with zero standard deviation there is no z and no percentile (z ${z}, percentile ${p})`);
  check(/NO VARIATION/.test(row(flat.ctx, 'PREMIUM *')), `the row says NO VARIATION (${row(flat.ctx, 'PREMIUM *')})`);
  check(flat.d.lvl.pm.every((v) => v === 0), 'no intensity level is ever engaged by a flat window');

  // Too few samples. 40 bars is under the floor of 45.
  const few = await scene({ chart: mk(40), source: asMode(SRC, 'Detailed') });
  check(Number.isFinite(few.v('t_premium').at(-1)) && Number.isNaN(few.v('t_premZ').at(-1)), 'with 39 samples the premium has a raw value and no z');
  for (const name of ['PREMIUM *', 'OI 24H', 'OI 4H *']) {
    check(/INSUFFICIENT SAMPLE/.test(row(few.ctx, name)) && !/NORMAL/.test(row(few.ctx, name)), `${name} says INSUFFICIENT SAMPLE, not NORMAL (${row(few.ctx, name)})`);
  }
  const fewDec = await scene({ chart: mk(40) });
  check(/Not enough history/.test(row(fewDec.ctx, 'POSITIONING')), `Decision: POSITIONING says Not enough history (${row(fewDec.ctx, 'POSITIONING')})`);
  check(/Not enough history/.test(row(fewDec.ctx, 'VOLATILITY')), `Decision: VOLATILITY says Not enough history (${row(fewDec.ctx, 'VOLATILITY')})`);
  check(/Not enough history/.test(row(fewDec.ctx, 'MARKET')), `Decision: MARKET does not print a trend without a 200-day mean (${row(fewDec.ctx, 'MARKET')})`);

  // The floor itself: z appears with the 45th sample and not before.
  const edge = await scene({ chart: mk(60) });
  const pn = edge.v('x_premN'), pz = edge.v('t_premZ');
  const firstZ = pz.findIndex(Number.isFinite);
  check(pn[firstZ] === 45 && pn[firstZ - 1] === 44, `the first z is computed on exactly 45 samples (bar ${firstZ}: ${pn[firstZ - 1]} → ${pn[firstZ]})`);
}

// ============================================================================
// 7. BAD DATA, ONE KIND AT A TIME
async function injectionChecks() {
  section('CONTEXT 7 — repeated, out-of-order, stale, wrong-unit and zero data each produce their own state');

  const rows = mk(1320), all = mapOf(rows);
  const last = rows.length - 1;
  const D = (src) => asMode(src, 'Detailed');

  // --- a repeated bar: the same timestamp delivered twice ---
  const dupRows = [...rows.slice(0, 1251), { ...rows[1250] }, ...rows.slice(1251)];
  const dup = await scene({ chart: rows, ref: dupRows });
  const rTd = dup.v('x_rT');
  const ticks = dup.b('newCtx').filter((v) => v === 1).length, distinct = new Set(fin(rTd)).size;
  check(ticks === distinct && distinct > 1300, `repeated bar: the context clock steps once per distinct bar time (${ticks} steps, ${distinct} bar times)`);
  check(dup.v('x_premN').at(-1) === 180, `repeated bar: it is not counted twice in the 30-day sample (${dup.v('x_premN').at(-1)} samples)`);
  const shownOk = (sc, hook, oracle) => {
    const a = sc.v(hook), t = sc.v('x_rT');
    let shown = 0, wrong = 0;
    for (let k = 0; k < a.length; k++) if (Number.isFinite(a[k])) { shown += 1; if (!near(a[k], oracle(t[k]))) wrong += 1; }
    return [shown, wrong];
  };
  let [shown, wrong] = shownOk(dup, 't_px24', (T) => O.px24(all, T));
  check(wrong === 0 && shown > 1250, `repeated bar: PRICE 24H is the 24-hour change or absent, never a shifted one (${shown} shown, ${wrong} wrong)`);
  [shown, wrong] = shownOk(dup, 't_rvolPerp', (T) => O.slot(all, T, 'volume'));
  check(wrong === 0 && shown > 1100, `repeated bar: it is not counted twice in the slot average either (${shown} shown, ${wrong} wrong)`);
  const atrDup = dup.v('t_atr14'), dupAt = rTd.findIndex((t) => t === rows[1251].t);
  check(Number.isNaN(atrDup[dupAt]) && Number.isFinite(atrDup[dupAt + 14]), 'repeated bar: bar-counting windows restart, since their bars are no longer consecutive');

  // --- a timestamp that steps backwards ---
  const backRows = [...rows.slice(0, 1251), { ...rows[1240] }, ...rows.slice(1251)];
  const back = await scene({ chart: rows, ref: backRows });
  const rTb = back.v('x_rT'), ncb = back.b('newCtx');
  const reg = rTb.findIndex((t, k) => k > 0 && t < rTb[k - 1]);
  check(reg > 0 && ncb[reg] === 0, `out-of-order bar: an earlier timestamp arriving late does not step the clock (bar ${reg})`);
  const pnb = back.v('x_premN');
  check(pnb[reg] === 180 && pnb[reg + 1] === 179 && Math.max(...fin(pnb)) === 180,
    `out-of-order bar: no sample is appended for it, and the bar it displaced is simply absent from the window (${pnb[reg - 1]} → ${pnb[reg]} → ${pnb[reg + 1]})`);
  check(back.d.stat.ref[reg] === 2, 'out-of-order bar: the feed reads STALE while it reports the old bar');

  // --- stale: a feed whose latest closed bar is two periods old ---
  const stSpot = await scene({ chart: rows, spot: without(rows, last - 2, last - 1), source: D(SRC) });
  check(stSpot.d.stat.spot[last] === 2 && stSpot.d.stat.ref[last] === 4, `stale spot: status STALE, reference still FRESH (spot status ${stSpot.d.stat.spot[last]})`);
  check(Number.isNaN(stSpot.v('t_premium')[last]) && Number.isNaN(stSpot.v('t_rvolSpot')[last]), 'stale spot: no premium and no spot RVOL');
  check(/STALE/.test(row(stSpot.ctx, 'PREMIUM *')) && /DATA ISSUE/.test(head(stSpot.ctx)), `stale spot: the row says STALE and the header DATA ISSUE (${row(stSpot.ctx, 'PREMIUM *')})`);

  const stRef = await scene({ chart: rows, ref: without(rows, last - 2, last - 1), source: D(SRC) });
  check(stRef.d.stat.ref[last] === 2, 'stale reference: status STALE');
  check(['t_px24', 't_premium', 't_oiChg24', 't_rvolPerp', 't_rvolSpot', 't_trendDist'].every((f) => Number.isNaN(stRef.v(f)[last]) && Number.isFinite(stRef.v(f)[last - 3])), 'stale reference: every reading built on it is withheld');
  check(/STALE/.test(row(stRef.ctx, 'OI 24H')) && /STALE/.test(row(stRef.ctx, 'TREND')) && /DATA ISSUE/.test(head(stRef.ctx)), `stale reference: rows say STALE (${row(stRef.ctx, 'OI 24H')})`);
  check(['t_oiZ4', 't_oiZ24', 't_oiZ24s', 't_oiP4', 't_oiP24'].every((f) => Number.isNaN(stRef.v(f)[last]) && Number.isFinite(stRef.v(f)[last - 3])) && !/\dp|σ/.test(row(stRef.ctx, 'OI 24H')),
    `stale reference: the OI rows print no rank and no σ left over from the last good bar (${row(stRef.ctx, 'OI 24H')})`);
  check(/No data/.test(row((await scene({ chart: rows, ref: without(rows, last - 2, last - 1) })).ctx, 'POSITIONING')), 'stale reference: Decision POSITIONING says No data');

  // --- wrong unit: USD-notional open interest ---
  for (const [why, opts] of [['by magnitude', { usdOI: true }], ['by declared currency', { oiCurrency: 'USD' }]]) {
    const u = await scene({ chart: rows.slice(-300), source: D(SRC), ...opts });
    check(fin(u.v('t_oiChg24')).length === 0 && u.d.stat.oi.at(-1) === 0, `wrong unit ${why}: no OI reading on any bar`);
    check(/UNIT MISMATCH/.test(row(u.ctx, 'OI 4H *')) && /UNIT MISMATCH/.test(row(u.ctx, 'Open interest')), `wrong unit ${why}: the rows say UNIT MISMATCH (${row(u.ctx, 'OI 4H *')})`);
  }

  // --- zero values ---
  const zOi = await scene({ chart: rows, oi: patch(rows, 1270, { oi: 0 }) });
  const oc = zOi.v('t_oiChg24'), o4 = zOi.v('t_oiChg4'), rTz = zOi.v('x_rT');
  const at = (k) => rTz.findIndex((t) => t === rows[k].t);
  check([1270, 1276].every((k) => Number.isNaN(oc[at(k)])) && [1270, 1271].every((k) => Number.isNaN(o4[at(k)])) && fin(oc).every((v) => v > -0.5),
    'zero OI: no change is computed from it or against it — no −100%, no divide by zero');
  check(Number.isFinite(oc[at(1277)]) && Number.isFinite(o4[at(1272)]), 'zero OI: readings return as soon as both endpoints are real again');

  const zVol = await scene({ chart: rows, ref: patch(rows, last - 1, { volume: 0 }), source: D(SRC) });
  check(Number.isNaN(zVol.v('t_rvolPerp')[last]) && Number.isNaN(zVol.v('t_partRaw')[last]), `zero volume: no RVOL of 0.00x and no participation (got ${zVol.v('t_rvolPerp')[last]})`);
  check(/INSUFFICIENT SAMPLE/.test(row(zVol.ctx, 'PERP RVOL *')), `zero volume: the row says INSUFFICIENT SAMPLE (${row(zVol.ctx, 'PERP RVOL *')})`);

  const zPx = await scene({ chart: rows, spot: patch(rows, last - 1, { spotClose: 0 }), source: D(SRC) });
  check(zPx.d.stat.spot[last] === 0 && Number.isNaN(zPx.v('t_premium')[last]), 'zero price: the feed is UNAVAILABLE and nothing is divided by it');
  check(/DATA UNAVAILABLE/.test(row(zPx.ctx, 'PREMIUM *')) && /DATA ISSUE/.test(head(zPx.ctx)), `zero price: the row says DATA UNAVAILABLE (${row(zPx.ctx, 'PREMIUM *')})`);

  // --- a missing reference bar, read off the panel ---
  const miss = await scene({ chart: rows, ref: without(rows, last - 1), source: D(SRC) });
  check(miss.d.stat.ref[last] === 3 && /1 BAR OLD/.test(row(miss.ctx, 'Reference')), `missing bar: Reference reads 1 BAR OLD (${row(miss.ctx, 'Reference')})`);
  check(/DATA DELAYED/.test(head(miss.ctx)) && /closed 4h 0m ago/.test(head(miss.ctx)), `missing bar: the header gives the true age of the bar held (${head(miss.ctx)})`);
  const ok = await scene({ chart: rows, source: D(SRC) });
  check(/DATA OK/.test(head(ok.ctx)) && /closed at this bar's open/.test(head(ok.ctx)), `...and with nothing wrong it reads DATA OK (${head(ok.ctx)})`);
}

// ============================================================================
// 8. WHAT THE SOURCE ITSELF GUARANTEES
function sourceChecks() {
  section('CONTEXT 8 — one request path, nothing that reads an unfinished 4H bar');

  const code = RAW.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const reqs = code.match(/request\.security\(.*?calc_bars_count = \w+\)/gs) ?? [];
  check(reqs.length === 6, `${reqs.length} request.security() calls (13 before this change)`);
  const open = reqs.filter((r) => !/lookahead = barmerge\.lookahead_on/.test(r));
  check(open.length === 0, `every request uses lookahead_on (${open.length} do not)`);
  // Inside each request, every returned expression is offset by [1] — except
  // syminfo.currency, which is a property of the symbol and not of a bar.
  const loose = reqs.flatMap((r) => (r.match(/,\s*\[(.*?)\],\s*lookahead/s)?.[1] ?? 'no tuple').split(',')).filter((e) => !/\[1\]$/.test(e.trim()) && e.trim() !== 'syminfo.currency');
  check(loose.length === 0, `every requested value is the previous bar's (${loose.join(' | ') || 'all offset by [1]'})`);
  check(!/\bisLTF\b/.test(code), 'no chart-timeframe switch remains between a live and a closed reading');
  check(!/int\(time\[1\]\)/.test(code), 'bar time is requested through ctxT()[1], which the offline runtime resolves correctly');
  check(/^conf = newCtx and barstate\.isconfirmed$/m.test(code) && (code.match(/alert\(array\.join\(barAll, \" \+ \"\), alert\.freq_once_per_bar_close\)/g) ?? []).length === 1,
    'context events are sent and recorded once, at the close of the chart bar that first shows the new 4H bar');
}

// ============================================================================
// 9. EVERY TREND STATE, INCLUDING THE ONE THE DEFAULT WINDOW NEVER REACHES
async function trendChecks() {
  section('CONTEXT 9 — Strong downtrend (trendScore -2) is reached, is right, and is worded');

  // The whole generated series: its first half holds a long decline that the
  // suite's default window (the last 1,500 bars) starts too late to see.
  const sc = await scene({ chart: GEN });
  const score = sc.v('t_trendScore'), trSt = sc.v('t_trSt'), mom = sc.v('t_mom12w');
  const refC = sc.v('t_refClose'), sma = sc.v('x_dSma200'), rT = sc.v('x_rT');
  const ref = mapOf(GEN);
  const seen = [...new Set(fin(score).map(Math.round))].sort((x, y) => x - y);
  check([-2, -1, 0, 1, 2].every((v) => seen.includes(v)), `all five trend scores occur over ${GEN.length} bars (${seen.join(', ')})`);

  const down = score.map((v, i) => i).filter((i) => score[i] === -2);
  check(down.length > 50, `Strong downtrend holds on ${down.length} bars`);
  // By definition: below the 200-day mean AND 12-week momentum negative...
  check(down.every((i) => trSt[i] < 0 && mom[i] < 0), '...and on each of them the trend state is below and the 12-week momentum negative');
  // ...and both of those are true of the data, by the timestamp oracle.
  const wrong = down.filter((i) => !(O.mom(ref, rT[i] + H4) < 0 && refC[i] < O.sma(ref, rT[i] + H4) && near(sma[i], O.sma(ref, rT[i] + H4), 1e-7)));
  check(wrong.length === 0, `...which the data confirms: the closed 4H bar is under the 200-day mean and the 84-day change is negative (${wrong.length} bars disagree)`);
  // Never from one half of the definition alone.
  const half = score.map((v, i) => i).filter((i) => score[i] !== -2 && trSt[i] < 0 && mom[i] < 0);
  check(half.length === 0, `no bar that is below the mean with negative momentum reads anything else (${half.length})`);

  // What the user reads, on a chart whose last bar is in that state.
  const end = down.at(-1);
  const at = await scene({ chart: GEN.slice(0, end + 1) });
  check(at.v('t_trendScore').at(-1) === -2 && /Strong downtrend/.test(row(at.ctx, 'MARKET')), `Decision: MARKET reads Strong downtrend (${row(at.ctx, 'MARKET')})`);
  const lower = await scene({ chart: GEN.slice(0, end + 1), parts: 4 });
  check(/Strong downtrend/.test(row(lower.ctx, 'MARKET')), `...and the same on a 1H chart of the same moment (${row(lower.ctx, 'MARKET')})`);
}

// ============================================================================
// WHAT THE SCRIPT ANNOUNCES — alerts, RECENT EVENTS and WHAT CHANGED
//
// An event is sent and recorded by one call, so the alerts of a run ARE its
// event list. What they should be comes from the oracles below: the ladders the
// research froze, restated over readings looked up by timestamp, under one rule —
// A BAR WITHOUT A READING IS NOT A STATE. It announces nothing. The ladder
// starts again on the next bar that has a reading, and that bar is judged
// against the last one that had one. So an unchanged state is silent across a
// gap, and a state that did change is announced once, when a reading says so.
//
// One alert() call per bar carries every event of that bar, so the runs below use
// the alert exactly as shipped. Group 16 tests the message itself.
//
// The offline runtime prints "#.##" with every decimal place.
const pctS = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`;
const sgn2 = (x) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}`;
const pRank = (p) => `${p.toFixed(1)}p`;

// One message lists every event of its bar, joined by " + ".
const said = (ctx, re) => (ctx.alerts ?? []).flatMap((a) => a.message.split(' + ').filter((m) => re.test(m)).map((m) => `${a.bar_index}: ${m}`));
const span = (list, lo, hi) => list.filter((m) => { const i = parseInt(m, 10); return i >= lo && i <= hi; });
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const listCheck = (got, want, msg) => {
  const ok = check(same(got, want), `${msg} (${got.length} sent, ${want.length} expected)`);
  if (!ok) {
    note(`sent, not expected: ${got.filter((m) => !want.includes(m)).join(' | ') || 'none'}`);
    note(`expected, not sent: ${want.filter((m) => !got.includes(m)).join(' | ') || 'none'}`);
  }
  return ok;
};

// The panel as it stood on chart bar i: the same scene with every later bar
// deleted from the chart and from each feed.
async function panelAt(args, i) {
  const t = args.chart[i].t, cut = { ...args };
  for (const k of ['chart', 'ref', 'spot', 'oi']) if (args[k]) cut[k] = args[k].filter((r) => r.t <= t);
  const lines = readTable((await scene(cut)).ctx);
  const k = lines.findIndex((l) => l.startsWith('WHAT CHANGED'));
  return {
    lines, head: lines[1] ?? '', changed: k < 0 ? '' : lines[k + 1],
    row: (name) => lines.find((l) => l.startsWith(name + ' |')) ?? '(row absent)',
    // The WHAT CHANGED lines about one measure, without their NEW / CHANGED heading.
    about: (word) => (k < 0 ? '' : lines[k + 1].split('\n').filter((l) => l.startsWith('  ' + word)).join('\n')),
  };
}

// Chart bars on which the context clock stepped, with the bar time it stepped to.
const ticksOf = (sc) => {
  const out = [];
  let seen = -Infinity;
  sc.v('x_rT').forEach((T, i) => { if (Number.isFinite(T) && T > seen) { seen = T; out.push({ i, T }); } });
  return out;
};
// The OI observations the script was handed: a bar of the feed counts on the
// chart bar where it arrived stamped with the reference bar's own time.
const oiSeen = (sc, oiRows) => {
  const m = mapOf(oiRows), oT = sc.v('x_oiT'), out = new Map();
  for (const { i, T } of ticksOf(sc)) if (oT[i] === T && m.has(T)) out.set(T, m.get(T));
  return out;
};

// THE STATE CONTRACT, stated as a fact about the readings and not as a machine
// that steps through them. A state is on when the LAST READING THAT SETTLES THE
// QUESTION settled it that way: one at or past the entry threshold turns it on,
// one short of the exit threshold turns it off, and one in between settles
// nothing. `xs` holds readings only, oldest first. A bar without a reading is not
// in the list, so it can neither settle anything nor reset anything, and a list
// that starts late starts with no state.
const settled = (xs, on, off) => { const x = xs.findLast((v) => on(v) || off(v)); return x !== undefined && on(x); };
// Two intensities, each with its own pair: [enter, exit, extreme enter, extreme exit].
const level = (as, [e1, x1, e2, x2]) => (settled(as, (a) => a >= e2, (a) => a < x2) ? 2 : settled(as, (a) => a >= e1, (a) => a < x1) ? 1 : 0);
// Frozen in main.pine; restated here, not read from it.
const OI_LADDER = [1.0, 0.6, 2.0, 1.25], ETF_LADDER = OI_LADDER, FUND_LADDER = [1.5, 1.0, 2.5, 1.75], LIQ_LADDER = FUND_LADDER;

// reads[k] is { z, raw, p } for tick k, or null when it has no reading.
// kind: 0 nothing, 1 new, 2 back to normal, 3 changed — against the last reading.
function regime(ticks, reads, ladder) {
  const as = [];
  let was = { lvl: 0, dir: 0 };
  return ticks.map((tk, k) => {
    const r = reads[k];
    if (!r) return { ...tk, read: false, kind: 0 };
    as.push(Math.abs(r.z));
    const lvl = level(as, ladder), dir = Math.sign(r.raw), same = lvl === was.lvl && (lvl === 0 || dir === was.dir);
    const out = { ...tk, ...r, read: true, lvl, dir, pLvl: was.lvl, pDir: was.dir, kind: same ? 0 : was.lvl === 0 ? 1 : lvl === 0 ? 2 : 3 };
    was = { lvl, dir };
    return out;
  });
}

// OI 24H drives its ladder with a two-bar average of z: two CONSECUTIVE context
// bars. After a bar without a z it starts again, and its first bar back has no
// average yet — so no reading.
function oi24Reads(ticks, ref, seen) {
  const chg = (t) => O.oiChg(ref, seen, t, DAY);
  let ema = NaN, seed = NaN, lastT = NaN;
  return ticks.map(({ T }) => {
    const { z, p } = O.norm(chg, T);
    if (!Number.isFinite(z)) return null;
    if (T - lastT !== H4) { ema = NaN; seed = NaN; }
    lastT = T;
    if (Number.isNaN(ema) && Number.isNaN(seed)) { seed = z; return null; }
    ema = Number.isNaN(ema) ? (seed + z) / 2 : ema + (2 / 3) * (z - ema);
    return { z: ema, raw: chg(T), p };
  });
}
const oiWord = (lvl, dir) => (lvl === 0 ? 'normal' : `${lvl >= 2 ? 'extreme' : 'unusual'} ${dir > 0 ? 'expansion' : dir < 0 ? 'reduction' : 'flat'}`);
const oi24Alerts = (reg) => reg.flatMap((t) => [
  ...(t.kind !== 0 && t.lvl !== 0 ? [`${t.i}: OI 24H ${oiWord(t.lvl, t.dir)} ${pRank(t.p)} (${pctS(t.raw)})`] : []),
  ...(t.kind === 2 ? [`${t.i}: OI 24H returned to normal`] : []),
]);
const oi24Changed = (t) => (t.kind === 1 ? `NEW:\n  OI 24H entered ${oiWord(t.lvl, t.dir)}\n` : t.kind === 2 ? 'NORMALIZED:\n  OI 24H returned to normal\n'
  : t.kind === 3 ? `CHANGED:\n  OI 24H ${oiWord(t.pLvl, t.pDir)} → ${oiWord(t.lvl, t.dir)}\n` : '');
// OI 4H is an impulse: sent when a bar spikes and the last bar that had a
// reading did not.
function oi4Alerts(ticks, ref, seen) {
  const chg = (t) => O.oiChg(ref, seen, t, H4), out = [];
  let was = 0;
  for (const { i, T } of ticks) {
    const { z, p } = O.norm(chg, T);
    if (!Number.isFinite(z)) continue;
    const lvl = Math.abs(z) >= 2 ? 2 : Math.abs(z) >= 1 ? 1 : 0;
    if (lvl !== 0 && was === 0) out.push(`${i}: OI 4H ${oiWord(lvl, Math.sign(chg(T)))} ${pRank(p)} (${pctS(chg(T))})`);
    was = lvl;
  }
  return out;
}

// Trend: distance from the daily mean in ATR, through a signed Schmitt trigger
// (enter 0.5, exit 0.2). A reading needs a usable reference and daily feed, a
// mean, and an ATR over consecutive priced bars.
const trendWord = (st) => (st > 0 ? 'above 200d' : st < 0 ? 'below 200d' : 'near 200d');
function trendRegime(sc, refRows, len = 200) {
  const ref = mapOf(refRows), atr = O.atr(refRows);
  const xs = [];
  let was = 0, lastT = NaN;
  return ticksOf(sc).map(({ i, T }) => {
    const a = atr.get(T), m = O.sma(ref, sc.bars[i].t, len), c = ref.get(T)?.close;
    if (!(a > 0) || !Number.isFinite(m) || !(c > 0) || sc.d.stat.ref[i] < 3 || sc.d.stat.daily[i] < 3) return { i, T, read: false, kind: 0 };
    const x = (c - m) / a;
    // From one 4H bar to the next the trend leaves a side before it can take the
    // other, so a bar that jumps straight across only ends the old side. That is
    // the frozen rule, compared with the baseline on every bar elsewhere. Across a
    // gap there is no "next bar": the first reading back settles its own side.
    xs.push({ x, crossed: T - lastT === H4 && was * x < 0 });
    lastT = T;
    const st = settled(xs, (v) => v.x >= 0.5 && !v.crossed, (v) => v.x < 0.2) ? 1 : settled(xs, (v) => v.x <= -0.5 && !v.crossed, (v) => v.x > -0.2) ? -1 : 0;
    const out = { i, T, read: true, x, st, prev: was, kind: st === was ? 0 : was === 0 ? 1 : st === 0 ? 2 : 3 };
    was = st;
    return out;
  });
}
const trendAlerts = (reg) => reg.filter((t) => t.kind !== 0).map((t) => `${t.i}: Slow trend → ${trendWord(t.st)} (${sgn2(t.x)} ATR)`);
const trendChanged = (t) => (t.kind === 1 ? `  Trend entered ${trendWord(t.st)}` : t.kind === 2 ? '  Trend returned to near the 200D'
  : t.kind === 3 ? `  Trend ${trendWord(t.prev)} → ${trendWord(t.st)}` : '');

// ============================================================================
// 10. OPEN INTEREST EVENTS ACROSS A MISSING OR STALE FEED
async function oiEventChecks() {
  section('CONTEXT 10 — open interest: a bar without a reading announces nothing, and neither does coming back unchanged');

  // Open interest climbs 1.5% a bar for 20 bars: an extreme 24H expansion that
  // lasts for days, so a fault can be placed inside it.
  const rows = mk(420).map((r, i) => ({ ...r, oi: r.oi * 1.015 ** Math.max(0, Math.min(i - 299, 20)) }));
  const ref = mapOf(rows), G = 308;
  const study = async (oiRows) => {
    const args = { chart: rows, oi: oiRows, source: asMode(SRC, 'Detailed'), alertMode: 'historical' };
    const sc = await scene(args);
    const ticks = ticksOf(sc), seen = oiSeen(sc, oiRows);
    const reg = regime(ticks, oi24Reads(ticks, ref, seen), OI_LADDER);
    return {
      args, sc, reg, at: (i) => reg.find((t) => t.i === i) ?? {},
      want24: oi24Alerts(reg), got24: said(sc.ctx, /^OI 24H/), want4: oi4Alerts(ticks, ref, seen), got4: said(sc.ctx, /^OI 4H/),
    };
  };

  // --- nothing wrong: the genuine transitions, each announced once ---
  const ok = await study(rows);
  listCheck(ok.got24, ok.want24, 'no fault: the OI 24H alerts are exactly the oracle\'s, text and bar');
  listCheck(ok.got4, ok.want4, 'no fault: so are the OI 4H impulse alerts');
  const entered = ok.reg.find((t) => t.read && t.lvl === 2 && t.dir > 0 && t.pLvl !== 2) ?? {};
  const left = ok.reg.find((t) => t.i > G && t.kind === 2) ?? {};
  check(entered.i < G - 2 && [G - 1, G + 3, G + 9].every((i) => ok.at(i).lvl === 2 && ok.at(i).dir > 0) && left.i > G + 9,
    `the expansion turns extreme on bar ${entered.i}, is still extreme ten bars past bar ${G}, and genuinely ends on bar ${left.i}`);
  check(ok.got24.includes(`${entered.i}: OI 24H extreme expansion ${pRank(entered.p ?? NaN)} (${pctS(entered.raw ?? NaN)})`),
    `entering it is announced with the 24-hour change and its rank (${span(ok.got24, entered.i, entered.i).join(' | ')})`);
  check(ok.got24.includes(`${left.i}: OI 24H returned to normal`), 'a genuine return to normal, on a bar that has a reading, is announced');
  let p = await panelAt(ok.args, entered.i);
  check(p.changed === oi24Changed(entered) && p.changed !== '', `WHAT CHANGED on the bar it turns extreme: ${JSON.stringify(p.changed)}`);
  p = await panelAt(ok.args, left.i);
  check(p.changed === 'NORMALIZED:\n  OI 24H returned to normal\n', `WHAT CHANGED on the bar it genuinely ends: ${JSON.stringify(p.changed)}`);

  // --- one OI bar missing, inside the extreme expansion ---
  const miss = await study(without(rows, G));
  listCheck(miss.got24, miss.want24, 'one OI bar missing: the OI 24H alerts are exactly the oracle\'s');
  const quiet = miss.reg.filter((t) => t.i >= G && t.i <= G + 9 && !t.read).map((t) => t.i);
  check(quiet.length >= 4 && [G - 1, G + 3, G + 9].every((i) => miss.at(i).lvl === 2 && miss.at(i).dir > 0),
    `the state is extreme expansion before the gap, between the gap and its 24-hour echo, and after it (no reading on bars ${quiet.join(', ')})`);
  const noise = span(miss.got24, G, G + 9);
  check(noise.length === 0, `...so nothing is announced from the missing bar to ten bars later (sent: ${noise.join(' | ') || 'nothing'})`);
  let wrong = [];
  for (let i = G; i <= G + 9; i++) { const c = (await panelAt(miss.args, i)).changed; if (c !== oi24Changed(miss.at(i))) wrong.push(`bar ${i}: ${JSON.stringify(c)}`); }
  check(wrong.length === 0, `...and WHAT CHANGED is empty on each of those ten bars (${wrong.join(' ; ') || 'all empty'})`);
  // The first bar back has a 24-hour change and a z, but no two-bar average yet.
  const rawZ = miss.sc.v('t_oiZ24'), reset = miss.reg.find((t) => t.i > G && !t.read && Number.isFinite(rawZ[t.i])) ?? {};
  p = await panelAt(miss.args, reset.i ?? 0);
  const chg24 = O.oiChg(ref, oiSeen(miss.sc, without(rows, G)), reset.T, DAY);
  check(reset.i > G && Math.abs(rawZ[reset.i]) >= 2 && p.row('OI 24H').includes(pctS(chg24)) && /INSUFFICIENT SAMPLE/.test(p.row('OI 24H')) && !/NORMAL/.test(p.row('OI 24H')),
    `first bar back (bar ${reset.i}, z ${rawZ[reset.i]?.toFixed(2)}): the row shows the change and INSUFFICIENT SAMPLE, never NORMAL (${p.row('OI 24H')})`);
  check(miss.sc.d.lvl.oi24[reset.i] === 0 && !p.lines.some((l) => l.startsWith('OI 24H ') && !l.startsWith('OI 24H |')), '...and it is not listed as a current anomaly without a state');
  listCheck(miss.got4, miss.want4, 'one OI bar missing: an OI 4H spike that spans the gap is not announced a second time');

  // --- the OI feed absent for four bars, then one bar stale ---
  const stale = await study(without(rows, G, G + 1, G + 2, G + 3));
  listCheck(stale.got24, stale.want24, 'OI feed stale: the OI 24H alerts are exactly the oracle\'s');
  const during = span(stale.got24, G, G + 6);
  check(stale.sc.d.stat.oi[G] === 0 && stale.sc.d.stat.oi[G + 4] === 2 && during.length === 0,
    `no OI 24H announcement while the feed is unavailable or stale (sent: ${during.join(' | ') || 'nothing'})`);
  const health = said(stale.sc.ctx, /^Open interest/);
  check(same(health, [`${G + 4}: Open interest data became STALE`, `${G + 5}: Open interest data available again`]),
    `the data failure itself is still announced, and its recovery (${health.join(' | ')})`);
  wrong = [];
  for (const i of [G, G + 4, G + 5]) { const c = (await panelAt(stale.args, i)).changed; if (c !== '') wrong.push(`bar ${i}: ${JSON.stringify(c)}`); }
  check(wrong.length === 0, `WHAT CHANGED says nothing when the feed goes, turns stale or comes back (${wrong.join(' ; ') || 'empty on all three'})`);
}

// ============================================================================
// 11. TREND EVENTS ACROSS A MARKET-WIDE GAP
async function trendEventChecks() {
  section('CONTEXT 11 — trend: a missing 4H bar is not a return to the 200-day mean');

  // The real 200-day window. One 4H bar missing from the chart and every feed,
  // far below the mean: the ATR is withheld for the next 13 bars.
  //
  // OFFLINE LIMIT. The runtime builds daily bars by counting six 4H bars, so
  // after one missing 4H bar every later daily bar is four hours out of step and
  // the 200-day mean is withheld for the rest of this run. The bars before that
  // happens — the rest of the UTC day — are the ones the review reported; the
  // return of the ATR with a live daily mean is tested with whole days below,
  // and on a live chart.
  const whole = mk(1500), g = 1300, rows = outage(whole, g);
  const args = { chart: rows, source: asMode(SRC, 'Detailed'), alertMode: 'historical' };
  const sc = await scene(args), reg = trendRegime(sc, rows);
  const at = (i) => reg.find((t) => t.i === i) ?? {};
  const noAtr = sc.v('t_atr14').slice(g + 1, g + 5).every(Number.isNaN) && sc.d.stat.daily.slice(g + 1, g + 5).every((v) => v === 4);
  check(at(g - 1).st === -1 && at(g - 1).x < -10 && noAtr && !at(g + 1).read,
    `below the mean before the gap (${at(g - 1).x?.toFixed(2)} ATR); after it the daily mean is still FRESH and there is no ATR`);
  const got = said(sc.ctx, /^Slow trend/);
  listCheck(got, trendAlerts(reg), 'one 4H bar missing: the trend alerts are exactly the oracle\'s');
  check(span(got, g - 1, rows.length).length === 0, `nothing is announced once the ATR is withheld (sent: ${span(got, g - 1, rows.length).join(' | ') || 'nothing'})`);
  let p = await panelAt(args, g + 1);
  check(p.about('Trend') === '' && /INSUFFICIENT SAMPLE/.test(p.row('TREND')), `WHAT CHANGED has no trend line on the first bar without an ATR (${JSON.stringify(p.about('Trend'))}; ${p.row('TREND')})`);

  // A 12-day mean and a whole UTC day missing, so daily bars stay in step and the
  // reading comes back twelve days later. Before the gap the price climbs away
  // from its mean. After it, it either keeps climbing or falls away below.
  const src12 = asMode(setConst(SRC, 'D_MA_LEN', 12), 'Detailed');
  const g2 = 246, gone = Array.from({ length: 6 }, (_, k) => g2 + k);
  const scale = (r, k) => ({ ...r, open: r.open * k, high: r.high * k, low: r.low * k, close: r.close * k, spotOpen: r.spotOpen * k, spotHigh: r.spotHigh * k, spotLow: r.spotLow * k, spotClose: r.spotClose * k });
  const drift = (after) => outage(mk(420).map((r, i) => scale(r, i < 150 ? 1 : i <= g2 ? 1.004 ** (i - 150) : 1.004 ** (g2 - 150) * after ** (i - g2))), ...gone);
  const study = async (rows12) => {
    const a = { chart: rows12, source: src12, alertMode: 'historical' };
    const s = await scene(a), r = trendRegime(s, rows12, 12);
    return { a, r, got: said(s.ctx, /^Slow trend/), last: r.filter((t) => t.read && t.i < g2).at(-1) ?? {}, back: r.find((t) => t.i >= g2 && t.read) ?? {} };
  };

  const up = await study(drift(1.004));
  listCheck(up.got, trendAlerts(up.r), 'a day missing, price above the mean throughout: the trend alerts are exactly the oracle\'s');
  check(up.last.st === 1 && up.back.st === 1 && up.back.kind === 0 && up.back.i - g2 > 60 && span(up.got, 0, g2 - 1).length >= 2,
    `above the mean before the gap (${up.last.x?.toFixed(2)} ATR) and when the reading returns ${up.back.i - g2} bars later (${up.back.x?.toFixed(2)} ATR); real transitions earlier in the run`);
  check(span(up.got, g2 - 1, up.back.i + 1).length === 0, `nothing is announced while it is withheld or when it returns unchanged (sent: ${span(up.got, g2 - 1, up.back.i + 1).join(' | ') || 'nothing'})`);
  p = await panelAt(up.a, g2);
  check(p.about('Trend') === '', `WHAT CHANGED has no trend line on the first bar without a reading (${JSON.stringify(p.about('Trend'))})`);
  p = await panelAt(up.a, up.back.i ?? 0);
  check(p.about('Trend') === '' && /ABOVE 200D/.test(p.row('TREND')), `...nor on the bar it returns (${JSON.stringify(p.about('Trend'))}; ${p.row('TREND')})`);
  p = await panelAt({ ...up.a, source: setConst(SRC, 'D_MA_LEN', 12) }, up.back.i ?? 0);
  check(!p.lines.some((l) => /Trend state changed/.test(l)), 'Decision: WATCH does not report a trend change there either');

  // The trend really does change sides while there is no reading: said once, on
  // the first bar that can measure it.
  const dn = await study(drift(0.996));
  listCheck(dn.got, trendAlerts(dn.r), 'price changes sides during the gap: the trend alerts are exactly the oracle\'s');
  check(dn.last.st === 1 && dn.back.st === -1 && same(span(dn.got, g2 - 1, dn.back.i), [`${dn.back.i}: Slow trend → below 200d (${sgn2(dn.back.x ?? NaN)} ATR)`]),
    `...one alert, on the bar the reading returns (${span(dn.got, g2 - 1, dn.back.i ?? 0).join(' | ') || 'nothing'})`);
  p = await panelAt(dn.a, dn.back.i ?? 0);
  check(p.about('Trend') === '  Trend above 200d → below 200d' && p.about('Trend') === trendChanged(dn.back), `...and WHAT CHANGED states it once (${JSON.stringify(p.about('Trend'))})`);
}

// ============================================================================
// 12. A PRICE THAT IS NOT A PRICE, AND TWO HEADER / ROW LEAKS
async function priceChecks() {
  section('CONTEXT 12 — a reference price of zero or below is averaged into nothing');

  // 12-day mean and 9-day momentum, so both daily windows fill in 420 bars.
  const src = asMode(setConst(setConst(SRC, 'D_MA_LEN', 12), 'D_MOM_DAYS', 9), 'Detailed');
  const rows = mk(420), Z = 300;            // 00:00 bar: not the one that closes a day
  const at = (k) => k + 1;                  // the chart bar that reads 4H bar k
  for (const bad of [0, -250]) {
    const refRows = patch(rows, Z, { close: bad }), ref = mapOf(refRows), atr = O.atr(refRows);
    const args = { chart: rows, ref: refRows, source: src, alertMode: 'historical' };
    const sc = await scene(args);
    const a = sc.v('t_atr14'), rv = sc.v('t_rvol30');
    let [n, wrong, first] = against(sc, 't_atr14', (T) => atr.get(T), { tol: 1e-7 });
    check(n > 400 && wrong === 0, `close ${bad}: the ATR is Wilder's average over consecutive priced bars, or absent (${n} bars, ${wrong} wrong)`);
    if (first) note(first);
    check(sc.d.stat.ref[at(Z)] === 0 && Number.isNaN(a[at(Z)]) && Number.isNaN(a[at(Z + 13)]) && Number.isFinite(a[at(Z + 14)]),
      `close ${bad}: the bar itself reads UNAVAILABLE, and the ATR is withheld until 14 priced bars follow it`);
    const ratio = a[at(Z + 14)] / a[at(Z - 1)];
    check(ratio > 0.5 && ratio < 2, `close ${bad}: when it returns it is an ATR of the market, not of the bad print (${a[at(Z + 14)]?.toFixed(1)} against ${a[at(Z - 1)]?.toFixed(1)} before)`);
    [n, wrong, first] = against(sc, 't_trendDist', (T, i) => { const c = ref.get(T)?.close; return c > 0 ? (c - O.sma(ref, sc.bars[i].t, 12)) / atr.get(T) : NaN; }, { tol: 1e-6, needs: ['ref', 'daily'] });
    check(n > 300 && wrong === 0 && fin(sc.v('t_trendDist')).length > 250, `close ${bad}: the trend distance uses that ATR or is absent (${n} bars, ${wrong} wrong)`);
    if (first) note(first);
    check(Number.isNaN(rv[at(Z)]) && Number.isNaN(rv[at(Z + 30)]) && Number.isFinite(rv[at(Z + 31)]) && Number.isFinite(rv[at(Z - 1)]),
      `close ${bad}: realised volatility is withheld until 30 returns between priced bars exist again`);
    listCheck(said(sc.ctx, /^Slow trend/), trendAlerts(trendRegime(sc, refRows, 12)), `close ${bad}: the trend alerts are exactly the oracle's — the bad bar is not a transition`);
    if (bad === 0) {
      const p = await panelAt(args, at(Z) + 3);
      check(/INSUFFICIENT SAMPLE/.test(p.row('TREND')) && /INSUFFICIENT SAMPLE/.test(p.row('VOLATILITY')) && /DATA OK/.test(p.head),
        `close 0, three bars later: the feed is current again, and the rows that need an ATR say INSUFFICIENT SAMPLE (${p.row('TREND')})`);
    }
  }

  // The bad print closes a UTC day, so it is a daily close as well.
  const Zd = 305, dRows = patch(rows, Zd, { close: 0 }), dm = mapOf(dRows);
  const dd = await scene({ chart: rows, ref: dRows, source: src });
  const sma = dd.v('x_dSma200'), mom = dd.v('t_mom12w');
  let smaBad = 0, momBad = 0, firstD = '';
  for (let i = 0; i < rows.length; i++) {
    const ws = O.sma(dm, rows[i].t, 12), wm = O.mom(dm, rows[i].t, 9);
    if (!near(NaNor(sma[i]), ws, 1e-7)) { smaBad += 1; firstD ||= `mean at bar ${i}: got ${sma[i]}, want ${ws}`; }
    if (!near(NaNor(mom[i]), wm, 1e-7)) { momBad += 1; firstD ||= `momentum at bar ${i}: got ${mom[i]}, want ${wm}`; }
  }
  check(smaBad === 0 && Number.isFinite(sma[Zd]) && Number.isNaN(sma[Zd + 1]) && Number.isNaN(sma[Zd + 72]) && Number.isFinite(sma[Zd + 73]),
    `a daily close of zero: the daily mean is absent for the 12 days that contain it, not pulled down by it (${smaBad} wrong)`);
  check(momBad === 0 && Number.isNaN(mom[Zd + 1]) && Number.isFinite(mom[Zd + 7]), `...and the momentum that would end on it is absent, not −100% (${momBad} wrong; got ${mom[Zd + 1]})`);
  if (firstD) note(firstD);

  // Two whole UTC days missing. On the day after, every 4H feed is current again
  // but the last closed daily bar is three days back.
  const hole = outage(rows, ...Array.from({ length: 12 }, (_, i) => 300 + i));
  const p = await panelAt({ chart: hole, source: src }, 302);
  check(/2 days late \| OLD$/.test(p.row('Daily 200MA')) && /FRESH/.test(p.row('Reference')) && /ALIGNED/.test(p.row('Same 4H bar')), `the daily value is OLD, two days late, while every 4H feed is FRESH and aligned (${p.row('Daily 200MA')})`);
  check(/DATA DELAYED/.test(p.head) && !/DATA OK/.test(p.head), `...and the header says DATA DELAYED, not DATA OK (${p.head})`);
}

// ============================================================================
// 13. EXTERNAL FEEDS THAT GO QUIET OR BLANK
async function adapterChecks() {
  section('CONTEXT 13 — external feeds: going quiet or blank is not "returned to normal"');

  const rows = mk(440);
  // key: the adapter's name in the status and level packs. msg(E): the alert
  // expected when it turns extreme, built from the script's own rank on that bar.
  const gapCase = async ({ name, key, source, state, entry, health, back }) => {
    const args = { chart: rows, source: asMode(source, 'Detailed'), alertMode: 'historical' };
    const sc = await scene(args);
    const lvl = sc.d.lvl[key], dir = sc.d.dir[key], st = sc.d.stat[key];
    const E = lvl.findIndex((v, i) => i > 320 && v === 2);
    const S = st.findIndex((v, i) => i > E && v < 3), R = st.findIndex((v, i) => i > S && v >= 3);
    check(E > 320 && S > E && R > S && lvl[S - 1] === 2 && dir[S - 1] === 1 && lvl[R] === 2 && dir[R] === 1,
      `${name}: extreme on bar ${E}, the feed stops being usable on bar ${S} and returns on bar ${R} in the same state`);
    const stateMsgs = span(said(sc.ctx, state), E, R), feedMsgs = span(said(sc.ctx, new RegExp(`^${name} adapter`)), S, R);
    check(same(stateMsgs, [`${E}: ${entry(sc, E, lvl[E - 1])}`]), `${name}: one announcement, when it turns extreme; none when the feed fails or returns (${stateMsgs.join(' | ') || 'nothing'})`);
    check(same(feedMsgs, health(S, R)), `${name}: the feed's own failure and recovery are still announced (${feedMsgs.join(' | ') || 'nothing'})`);
    const pS = await panelAt(args, S), pR = await panelAt(args, R);
    check(pS.about(back) === '' && pR.about(back) === '', `${name}: WHAT CHANGED has no line for it on either bar (${JSON.stringify(pS.about(back))}, ${JSON.stringify(pR.about(back))})`);
    return { args, sc, lvl, st, R };
  };

  // Funding jumps and then repeats the same number: LIKELY STALE after 24 hours.
  let fund = enable(extMaster(SRC), 'funding');
  fund = wire(fund, 'Aggregated funding rate', 'extFunding = bar_index >= 330 and bar_index < 342 ? 0.001 : bar_index >= 342 and bar_index < 348 ? 0.001 + (bar_index - 341) * 0.00001 : math.sin(bar_index * 0.7) * 0.0001');
  const f = await gapCase({
    name: 'Funding', key: 'fd', source: fund, state: /^Funding (?!adapter)/, back: 'Funding',
    entry: (sc, E) => `Funding extreme long funding ${pRank(sc.v('t_fundP')[E])}`,
    health: (S, R) => [`${S}: Funding adapter stopped updating (LIKELY STALE)`, `${R}: Funding adapter started updating again`],
  });
  // ...and later really does fall back: that is a reading, and it is reported.
  const N = f.lvl.findIndex((v, i) => i > f.R && v === 0 && f.st[i] >= 3);
  const pN = await panelAt(f.args, N);
  check(N > f.R && pN.about('Funding') === '  Funding returned to normal', `Funding: a genuine return to normal on bar ${N} is in WHAT CHANGED (${JSON.stringify(pN.about('Funding'))})`);

  // ETF flow, per-bar increments, blank for three bars in the middle of an inflow.
  let etf = setInput(enable(extMaster(SRC), 'ETF flow'), 'string', '"Daily value, repeated within the day"', '"Per-bar increment"', 'ETF shape');
  etf = wire(etf, 'US spot BTC ETF net flow', 'extEtf     = bar_index >= 345 and bar_index < 348 ? na : (bar_index >= 330 and bar_index < 370 ? 5000000.0 : 0.0) + math.sin(bar_index * 0.9) * 100000.0');
  await gapCase({
    name: 'ETF', key: 'et', source: etf, state: /^ETF 30-BAR SUM/, back: 'ETF',
    entry: (sc, E, was) => `ETF 30-BAR SUM ${was === 1 ? 'unusual inflow → ' : ''}extreme inflow ${pRank(sc.v('t_etfP')[E])}`,
    health: (S, R) => [`${R}: ETF adapter started updating again`],
  });

  // ETF 5 CAL-DAY: the samples exactly 0, 1, 2, 3 and 4 days back. If one of
  // those bars does not exist there is no five-day total — a missing day is not
  // a day of zero flow.
  let cal = enable(extMaster(SRC), 'ETF flow');
  cal = wire(cal, 'US spot BTC ETF net flow', 'extEtf     = (math.floor(time / 14400000) % 7 - 3) * 1000000.0');
  const whole = mk(260), M = 200, calRows = outage(whole, M), have = new Set(calRows.map((r) => r.t));
  const flow = (T) => ((T / H4) % 7 - 3) * 1e6;
  const sum5 = (T) => ([0, 1, 2, 3, 4].every((k) => have.has(T - k * DAY)) ? [0, 1, 2, 3, 4].reduce((s, k) => s + flow(T - k * DAY), 0) : NaN);
  const cArgs = { chart: calRows, source: asMode(cal, 'Detailed') };
  const c = await scene(cArgs), e5 = c.v('t_etf5d'), tick = (m) => ticksOf(c).find((t) => t.T === whole[m].t)?.i ?? -1;
  const [n, wrong, first] = against(c, 't_etf5d', sum5, { needs: ['ref', 'et'] });
  check(n > 150 && wrong === 0 && fin(e5).length > 150, `ETF 5 CAL-DAY is the sum of the five daily samples by timestamp, or absent (${n} bars, ${wrong} wrong)`);
  if (first) note(first);
  const holes = [1, 2, 3, 4].map((k) => e5[tick(M + 6 * k)]);
  check(holes.every(Number.isNaN) && Number.isFinite(e5[tick(M + 30)]) && Number.isFinite(e5[tick(M + 7)]),
    `with one day's sample missing there is no total on the four bars that need it, and no zero in its place (${holes.join(', ')})`);
  const pc = await panelAt(cArgs, tick(M + 12));
  check(/INSUFFICIENT SAMPLE/.test(pc.row('ETF 5 CAL-DAY')) && !/NORMAL/.test(pc.row('ETF 5 CAL-DAY')), `...and the row says INSUFFICIENT SAMPLE (${pc.row('ETF 5 CAL-DAY')})`);
}

// ============================================================================
// 14. COMING BACK BETWEEN THE TWO THRESHOLDS
//
// Between exit and entry a reading settles nothing, so the first one after a gap
// means whatever the last state before the gap was. Every measure that has two
// thresholds is taken through the same cases: back between them, back changed,
// and missing from the first bar loaded.
//
// A hand-written adapter: [from, to, value or null for blank, true to repeat one
// number exactly], over a small wave. The same table makes the Pine source and
// the oracle's numbers.
const shape = (table, wave, base = 0, scale = 1) => ({
  pine: table.reduceRight((rest, [a, b, v, still]) => `bar_index >= ${a} and bar_index < ${b} ? ${v === null ? 'na' : `(${v} + ${still ? '0.0' : `(${wave.pine}) * 0.02`}) * ${scale} + ${base}`} : ${rest}`, `(${wave.pine}) * ${scale} + ${base}`),
  at: (j) => { const seg = table.find(([a, b]) => j >= a && j < b); return j < 0 || seg?.[2] === null ? NaN : (seg ? seg[2] + (seg[3] ? 0 : wave.at(j) * 0.02) : wave.at(j)) * scale + base; },
});
const WAVE = { pine: 'math.sin(bar_index * 0.7) * 0.6', at: (j) => Math.sin(j * 0.7) * 0.6 };
const wireAll = ({ fund, liq, etf }, etfShape) => {
  let x = extMaster(SRC);
  for (const l of ['funding', 'ETF flow', 'long-liquidation', 'short-liquidation']) x = enable(x, l);
  if (etfShape) x = setInput(x, 'string', '"Daily value, repeated within the day"', `"${etfShape}"`, 'ETF shape');
  x = wire(x, 'Aggregated funding rate', `extFunding = ${fund.pine}`);
  x = wire(x, 'US spot BTC ETF net flow', `extEtf     = ${etf.pine}`);
  x = wire(x, 'Long liquidations', `extLiqL    = ${liq.pine}`);
  return wire(x, 'Short liquidations', `extLiqS    = (${liq.pine}) * 2.0`);
};
// Readings of an adapter by bar time: ranked over 30 days, present while its feed
// is usable. `of(j)` is the measured value on 4H bar j.
const adapterReads = (sc, key, of) => ticksOf(sc).map(({ i, T }) => {
  const f = (t) => (t < sc.bars[0].t ? NaN : of((t - sc.bars[0].t) / H4)), { z, p } = O.norm(f, T);
  return sc.d.stat[key][i] >= 3 && Number.isFinite(z) ? { z, raw: f(T), p } : null;
});
const fundWords = (lvl, dir) => (lvl === 0 ? 'normal' : `${lvl === 2 ? 'extreme' : 'elevated'} ${dir > 0 ? 'long' : 'short'} funding`);
const etfWords = (lvl, dir) => (lvl === 0 ? 'normal' : `${lvl === 2 ? 'extreme' : 'unusual'} ${dir > 0 ? 'inflow' : 'outflow'}`);
const fundAlerts = (reg) => reg.filter((t) => t.kind !== 0 && t.lvl !== 0).map((t) => `${t.i}: Funding ${fundWords(t.lvl, t.dir)} ${pRank(t.p)}`);
const etfAlerts = (reg, lbl) => reg.filter((t) => t.kind !== 0 && t.lvl !== 0).map((t) => `${t.i}: ${lbl} ${t.kind === 3 ? `${etfWords(t.pLvl, t.pDir)} → ` : ''}${etfWords(t.lvl, t.dir)} ${pRank(t.p)}`);
// Liquidations have one tail. A quiet market is a reading of "no spike", however
// far below its average it is, and a spike is said once until a reading ends it.
const spikes = (ticks, reads) => regime(ticks, reads.map((r) => r && { ...r, z: Math.max(r.z, 0), raw: 1 }), LIQ_LADDER);
const spikeAlerts = (reg, side) => reg.filter((t) => t.kind === 1).map((t) => `${t.i}: ${side} liquidation spike ${pRank(t.p)}`);

async function bandChecks() {
  section('CONTEXT 14 — after a gap, a reading between exit and entry keeps the state it had');

  const stateIs = (sc, reg, key, msg) => {
    const bad = reg.filter((t) => sc.d.lvl[key][t.i] !== (t.read ? t.lvl : 0)).map((t) => t.i);
    check(bad.length === 0 && reg.some((t) => t.read && t.lvl > 0), `${msg}: the level shown is the contract's on every bar with a reading, and none without (${reg.length} bars, wrong on: ${bad.join(', ') || 'none'})`);
  };
  // What the case is about, on the bar the reading comes back: its size, the state
  // before the gap, and the state and event the contract gives it.
  const back = (reg, from, [lo, hi], before, after, msg) => {
    const b = reg.find((t) => t.i >= from && t.read) ?? {}, prev = reg.filter((t) => t.read && t.i < b.i).at(-1) ?? { lvl: 0 };
    check(b.i - prev.i > 1 && Math.abs(b.z) >= lo && Math.abs(b.z) < hi && prev.lvl === before && b.lvl === after,
      `${msg}: level ${prev.lvl} before the gap, no reading for ${b.i - prev.i - 1} bars, back on bar ${b.i} at z ${b.z?.toFixed(2)}, level ${b.lvl}`);
    return b;
  };

  // --- funding, ETF flow and both liquidation feeds ---
  const table = [
    [200, 206, 0.95], [206, 210, null], [210, 212, 0.6], [212, 215, 1.0],       // elevated, blank, back at 1.0-1.5, over 1.5 again
    [260, 268, 6], [268, 272, null], [272, 274, 3.2], [274, 276, 5],            // extreme, blank, back at 1.75-2.5, over 2.5 again
    [330, 336, 3.4], [336, 341, null],                                          // engaged, blank, back to nothing
    [380, 385, null], [385, 391, 5],                                            // nothing, blank, back engaged
    [440, 444, 3.2], [444, 453, 3.4, true], [453, 455, 2.45], [455, 458, 3.6],        // engaged, then the same number until LIKELY STALE, back at 1.0-1.5
    [500, 504, 4.2], [504, 508, null], [508, 509, -2.6], [509, 510, 2.75],      // engaged, blank, back below average, then 1.0-1.5
  ];
  const fund = shape(table, WAVE, 0, 0.0001), liq = shape(table, WAVE, 10);
  const slow = { pine: 'math.sin(bar_index * 0.9) * 0.3', at: (j) => Math.sin(j * 0.9) * 0.3 };
  const etf = shape([[320, 340, 3], [352, 360, null], [440, 452, 9], [452, 476, null], [572, 574, 14], [574, 578, null], [578, 590, 30], [602, 610, null]], slow, 0, 1e6);
  const sum30 = (j) => Array.from({ length: 30 }, (_, k) => etf.at(j - k)).reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0);
  const rows = mk(660), ref = mapOf(rows);
  const args = { chart: rows, source: asMode(wireAll({ fund, liq, etf }, 'Per-bar increment'), 'Detailed'), alertMode: 'historical' };
  const sc = await scene(args), ticks = ticksOf(sc);
  const fd = regime(ticks, adapterReads(sc, 'fd', fund.at), FUND_LADDER), et = regime(ticks, adapterReads(sc, 'et', sum30), ETF_LADDER);
  const lL = spikes(ticks, adapterReads(sc, 'lL', liq.at)), lS = spikes(ticks, adapterReads(sc, 'lS', liq.at));

  back(fd, 207, [1.0, 1.5], 1, 1, 'funding, elevated and back between exit and entry');
  back(fd, 269, [1.75, 2.5], 2, 2, 'funding, extreme and back between extreme exit and extreme entry');
  back(fd, 337, [0, 1.0], 1, 0, 'funding, really over during the gap');
  back(fd, 381, [2.5, 9], 0, 2, 'funding, really begun during the gap');
  const stale = back(fd, 453, [1.0, 1.5], 1, 1, 'funding, LIKELY STALE and back between exit and entry');
  check(sc.d.stat.fd[stale.i - 1] === 2, 'funding: that gap is the feed repeating itself, not a blank');
  listCheck(said(sc.ctx, /^Funding (?!adapter)/), fundAlerts(fd), 'funding: the alerts are exactly the contract\'s, text and bar');
  stateIs(sc, fd, 'fd', 'funding');

  back(et, 354, [0.6, 1.0], 2, 1, 'ETF, extreme and back between exit and entry');
  back(et, 454, [0, 0.6], 2, 0, 'ETF, really over during the gap');
  back(et, 575, [1.0, 9], 0, 1, 'ETF, really begun during the gap');
  back(et, 604, [1.25, 2.0], 2, 2, 'ETF, extreme and back between extreme exit and extreme entry');
  listCheck(said(sc.ctx, /^ETF 30-BAR SUM/), etfAlerts(et, 'ETF 30-BAR SUM'), 'ETF: the alerts are exactly the contract\'s, text and bar');
  stateIs(sc, et, 'et', 'ETF');

  for (const [reg, key, side] of [[lL, 'lqL', 'Long'], [lS, 'lqS', 'Short']]) {
    back(reg, 207, [1.0, 1.5], 1, 1, `${side} liquidations, a spike and back between exit and entry`);
    back(reg, 337, [0, 1.0], 1, 0, `${side} liquidations, really over during the gap`);
    const quiet = back(reg, 505, [0, 0.01], 1, 0, `${side} liquidations, back below average`);
    check(reg.find((t) => t.i === quiet.i + 1)?.z > 1.0 && reg.find((t) => t.i === quiet.i + 1)?.z < 1.5, `${side} liquidations: the bar after that is between exit and entry, and is not a spike`);
    listCheck(said(sc.ctx, new RegExp(`^${side} liquidation spike`)), spikeAlerts(reg, side), `${side} liquidations: one alert per spike, exactly the contract's`);
    stateIs(sc, reg, key, `${side} liquidations`);
  }

  // WHAT CHANGED, on every bar: there is a line exactly when a regime changed.
  const oi = regime(ticks, oi24Reads(ticks, ref, oiSeen(sc, rows)), OI_LADDER);
  const changedBad = (s, regs) => s.b('changed').map((v, i) => [i, v]).filter(([i, v]) => v !== (regs.some((g) => (g.find((t) => t.i === i)?.kind ?? 0) !== 0) ? 1 : 0)).map(([i]) => i);
  let wrong = changedBad(sc, [fd, et, oi]);
  check(wrong.length === 0, `WHAT CHANGED has something to say on exactly the bars where funding, ETF or OI changed state (${rows.length} bars, wrong on: ${wrong.join(', ') || 'none'})`);
  for (const [i, word, want] of [[211, 'Funding', ''], [stale.i, 'Funding', ''], [342, 'Funding', '  Funding returned to normal'], [611, 'ETF', '']]) {
    const p = await panelAt(args, i);
    check(p.about(word) === want, `WHAT CHANGED about ${word} on bar ${i}: ${JSON.stringify(want)} (${JSON.stringify(p.about(word))})`);
  }

  // --- the same four, missing from the first bar loaded ---
  const lead = shape([[0, 20, null], [64, 66, 0.55], [66, 69, 2.3]], WAVE), late = shape([[0, 20, null], [64, 66, 0.55], [66, 69, 2.3]], WAVE, 10);
  const calWave = { pine: 'math.sin(bar_index * 0.7) * 0.6 + (bar_index >= 88 and bar_index < 90 ? 0.42 : bar_index >= 90 and bar_index < 94 ? 4.0 : 0.0)', at: (j) => Math.sin(j * 0.7) * 0.6 + (j >= 88 && j < 90 ? 0.42 : j >= 90 && j < 94 ? 4 : 0) };
  const cal = shape([[0, 20, null]], calWave), sum5 = (j) => [0, 1, 2, 3, 4].reduce((s, k) => s + cal.at(j - 6 * k), 0);
  const ld = await scene({ chart: mk(130), source: wireAll({ fund: lead, liq: late, etf: cal }), alertMode: 'historical' }), lt = ticksOf(ld);
  for (const [name, reg, re, want, lo, hi] of [
    ['funding', regime(lt, adapterReads(ld, 'fd', lead.at), FUND_LADDER), /^Funding (?!adapter)/, fundAlerts, 1.0, 1.5],
    ['ETF', regime(lt, adapterReads(ld, 'et', sum5), ETF_LADDER), /^ETF 5 CAL-DAY/, (g) => etfAlerts(g, 'ETF 5 CAL-DAY'), 0.6, 1.0],
    ['long liquidations', spikes(lt, adapterReads(ld, 'lL', late.at)), /^Long liquidation spike/, (g) => spikeAlerts(g, 'Long'), 1.0, 1.5],
    ['short liquidations', spikes(lt, adapterReads(ld, 'lS', late.at)), /^Short liquidation spike/, (g) => spikeAlerts(g, 'Short'), 1.0, 1.5],
  ]) {
    const f0 = reg.find((t) => t.read) ?? {}, on = reg.find((t) => t.lvl > 0) ?? {};
    check(f0.i > 45 && Math.abs(f0.z) >= lo && Math.abs(f0.z) < hi && f0.lvl === 0 && on.i > f0.i, `${name}, missing at load: the first reading (bar ${f0.i}, z ${f0.z?.toFixed(2)}) is between exit and entry and starts from nothing; it engages on bar ${on.i}`);
    listCheck(said(ld.ctx, re), want(reg), `${name}, missing at load: nothing is announced until an entry is reached, then once`);
  }

  // --- open interest ---
  const oiCase = async (oiRows, chart = mk(700)) => {
    const s = await scene({ chart, oi: oiRows, source: SRC, alertMode: 'historical' }), t = ticksOf(s);
    return { s, reg: regime(t, oi24Reads(t, mapOf(chart), oiSeen(s, oiRows)), OI_LADDER), got: said(s.ctx, /^OI 24H/) };
  };
  const all = mk(700);
  // One bar in twelve missing, three ways: some land on every kind of state.
  let kept = 0, sent = 0;
  for (const shift of [3, 7, 11]) {
    const c = await oiCase(all.filter((_, i) => i < 60 || i % 12 !== shift));
    listCheck(c.got, oi24Alerts(c.reg), `OI, every 12th bar missing (+${shift}): the alerts are exactly the contract's`);
    // Read off the thresholds alone: "returned to normal" needs a reading under
    // the exit threshold, whatever came before it.
    const loose = c.got.filter((m) => /returned to normal/.test(m) && !(Math.abs(c.reg.find((t) => t.i === parseInt(m, 10))?.z) < 0.6));
    check(loose.length === 0, `...and none says "returned to normal" on a reading of 0.6 or more (${loose.join(' | ') || 'none'})`);
    wrong = changedBad(c.s, [c.reg]);
    check(wrong.length === 0, `...and WHAT CHANGED speaks on exactly the bars where the state changed (wrong on: ${wrong.join(', ') || 'none'})`);
    c.reg.forEach((t, k) => { if (t.read && k > 0 && !c.reg[k - 1].read && t.lvl > 0 && t.kind === 0 && Math.abs(t.z) < (t.lvl === 2 ? 2 : 1)) kept += 1; });
    sent += c.got.length;
  }
  check(kept >= 10 && sent > 60, `...which includes ${kept} returns between two thresholds with the state unchanged, and ${sent} real alerts`);
  const over = await oiCase(without(all, 205, 206, 207));
  back(over.reg, 206, [0, 0.6], 1, 0, 'OI, really over during the gap');
  listCheck(over.got, oi24Alerts(over.reg), 'OI, really over during the gap: said once, on the first reading');
  const lateOi = await oiCase(all.slice(7));
  const first = lateOi.reg.find((t) => t.read) ?? {};
  check(Math.abs(first.z) >= 0.6 && Math.abs(first.z) < 1 && first.lvl === 0, `OI, missing at load: the first reading (bar ${first.i}, z ${first.z?.toFixed(2)}) is between exit and entry and starts from nothing`);
  listCheck(lateOi.got, oi24Alerts(lateOi.reg), 'OI, missing at load: the alerts are exactly the contract\'s');
}

// ============================================================================
// 15. TREND AND THE DAILY BAR, WITH REAL DAILY BARS
async function dailyChecks() {
  section('CONTEXT 15 — trend across one missing 4H bar with the 200-day mean live, and a daily bar that is late');

  // Real daily bars: a day short of one 4H bar is still a day, so the mean stays
  // FRESH through the gap and only the ATR is lost, for 14 bars.
  const g = 1777, whole = GEN.slice(0, 1830);
  const study = async (o) => {
    const args = { source: SRC, alertMode: 'historical', days: true, ...o };
    const sc = await scene(args), refRows = o.ref ?? o.chart;
    return { args, sc, reg: trendRegime(sc, refRows), got: said(sc.ctx, /^Slow trend/) };
  };
  const pick = (c, from) => {
    const back = c.reg.find((t) => t.i > from && t.read) ?? {};
    return { back, before: c.reg.filter((t) => t.read && t.i < back.i).at(-1) ?? {} };
  };
  const up = await study({ chart: outage(whole, g) });
  let { back, before } = pick(up, g + 2);
  check(before.st === 1 && back.i - before.i === 14 && back.x >= 0.2 && back.x < 0.5 && up.sc.d.stat.daily.slice(g, back.i + 1).every((v) => v === 4),
    `one 4H bar missing, daily mean FRESH throughout: above before the gap (${before.x?.toFixed(2)} ATR), no reading for 13 bars, back on bar ${back.i} at ${back.x?.toFixed(2)} ATR, between exit and entry`);
  listCheck(up.got, trendAlerts(up.reg), '...the trend alerts are exactly the contract\'s');
  check(span(up.got, g, back.i + 1).length === 0 && up.got.length > 5, `...and none is sent from the gap to the bar after it ends (sent: ${span(up.got, g, back.i + 1).join(' | ') || 'nothing'})`);
  const score = up.sc.v('t_trendScore');
  check(score[before.i] === 2 && score[back.i] === 2 && score[back.i + 1] === 2, `...and MARKET is Strong uptrend before, on the bar the reading returns, and after (scores ${score[before.i]}, ${score[back.i]}, ${score[back.i + 1]})`);

  // One reference bar priced at zero, everything else intact.
  const zero = await study({ chart: whole, ref: patch(whole, g, { close: 0 }) });
  ({ back, before } = pick(zero, g + 1));
  check(before.st === 1 && back.x >= 0.2 && back.x < 0.5, `one reference close of 0: above before it (${before.x?.toFixed(2)} ATR), back on bar ${back.i} at ${back.x?.toFixed(2)} ATR`);
  listCheck(zero.got, trendAlerts(zero.reg), '...the trend alerts are exactly the contract\'s');
  const zs = zero.sc.v('t_trendScore');
  check(span(zero.got, g, back.i + 1).length === 0 && zs[back.i] === 2 && zs[back.i + 1] === 2, `...nothing is sent and MARKET stays Strong uptrend (sent: ${span(zero.got, g, back.i + 1).join(' | ') || 'nothing'}; scores ${zs[back.i]}, ${zs[back.i + 1]})`);

  // The other side; and a gap during which the trend really ends.
  const dn = await study({ chart: outage(whole.slice(0, 1640), 1600) });
  ({ back, before } = pick(dn, 1602));
  check(before.st === -1 && back.x <= -0.2 && back.x > -0.5 && back.st === -1, `below before the gap (${before.x?.toFixed(2)} ATR) and back at ${back.x?.toFixed(2)} ATR: still below`);
  listCheck(dn.got, trendAlerts(dn.reg), '...the trend alerts are exactly the contract\'s');
  const end = await study({ chart: outage(whole.slice(0, 1640), 1601) });
  ({ back, before } = pick(end, 1603));
  check(before.st === -1 && back.st === 0 && same(span(end.got, 1601, back.i), [`${back.i}: Slow trend → near 200d (${sgn2(back.x ?? NaN)} ATR)`]), `one bar later the reading returns inside the exit threshold (${back.x?.toFixed(2)} ATR): the end of the trend is said once, on that bar`);
  listCheck(end.got, trendAlerts(end.reg), '...and the trend alerts are exactly the contract\'s');

  // Missing at load: the mean needs 200 days, and its first reading settles nothing.
  const ld = await study({ chart: GEN.slice(492, 492 + 1260) });
  const f0 = ld.reg.find((t) => t.read) ?? {}, on = ld.reg.find((t) => t.kind !== 0) ?? {};
  check(Math.abs(f0.x) >= 0.2 && Math.abs(f0.x) < 0.5 && f0.st === 0 && on.i > f0.i, `no reading at load: the first one (bar ${f0.i}, ${f0.x?.toFixed(2)} ATR) is between exit and entry and starts from near`);
  listCheck(ld.got, trendAlerts(ld.reg), '...the trend alerts are exactly the contract\'s');

  // --- how old the daily bar is ---
  const rows = mk(1320), last = rows.at(-1).t, today = last - (last % DAY), date = (t) => new Date(t).toISOString().slice(0, 10);
  const Dt = asMode(SRC, 'Detailed');
  for (const [late, word, header] of [[0, 'FRESH', 'DATA OK'], [1, 'FRESH', 'DATA OK'], [2, 'OLD', 'DATA DELAYED'], [3, 'STALE', 'DATA ISSUE']]) {
    const noDay = Array.from({ length: late }, (_, k) => today - (k + 1) * DAY);
    const sma = O.sma(mapOf(rows), today - late * DAY);
    const c = await scene({ chart: rows, days: true, noDay, source: Dt }), txt = row(c.ctx, 'Daily 200MA'), h = head(c.ctx);
    const lateTxt = late === 0 ? 'on time' : `${late} day${late > 1 ? 's' : ''} late`;
    check(near(c.v('x_dSma200').at(-1), sma, 1e-7), `daily bar ${lateTxt}: the mean is the one that ends on ${date(today - (late + 1) * DAY)}`);
    check(txt.includes(`day of ${date(today - (late + 1) * DAY)}`) && txt.includes(lateTxt) && txt.endsWith(`| ${word}`), `...the row names that day and says ${lateTxt}, beside ${word} (${txt})`);
    check(h.includes(header) && (late === 0 ? !/daily/.test(h) : h.includes(`daily bar ${lateTxt}`)), `...and so does the header, beside ${header} (${h})`);
    if (late < 2) {
      const dec = head((await scene({ chart: rows, days: true, noDay })).ctx);
      check(dec.includes(header) && (late === 0 ? !/daily/.test(dec) : dec.includes(`daily bar ${lateTxt}`)), `...and the Decision panel's header (${dec})`);
    }
  }
}

// ============================================================================
// 16. ONE ALERT PER BAR
async function messageChecks() {
  section('CONTEXT 16 — every event of a bar in one alert, feed failures first');

  // The order, stated here and not read from the script.
  const ORDER = [
    /^(Reference|Spot|Open interest) data became STALE$/, /^(Funding|ETF|Long liquidation|Short liquidation) adapter stopped updating \(LIKELY STALE\)$/,
    /^OI 24H /, /^Funding (elevated|extreme) /, /^ETF (30-BAR SUM|5 CAL-DAY) /, /^Slow trend → /, /^OI 4H /, /^Premium /, /^Participation: /,
    /^Long liquidation spike /, /^Short liquidation spike /, /^(Reference|Spot|Open interest) data available again$/, /^(Funding|ETF|Long liquidation|Short liquidation) adapter started updating again$/,
  ];
  const place = (m) => ORDER.findIndex((re) => re.test(m));
  const byBar = (ctx) => Map.groupBy(ctx.alerts ?? [], (a) => a.bar_index);

  // Everything at once: four adapters that spike together and stop together, and
  // open interest that goes stale on a bar where the premium jumps and spot comes back.
  const jump = shape([[250, 262, 5, true], [262, 264, 5.5], [330, 336, 4]], WAVE, 0, 0.0001), jumpL = shape([[250, 262, 5, true], [262, 264, 5.5], [330, 336, 4]], WAVE, 10);
  const src = asMode(setConst(wireAll({ fund: jump, liq: jumpL, etf: shape([], WAVE, 0, 1e6) }), 'D_MA_LEN', 12), 'Detailed');
  const B = 300, rows = patch(mk(420), B - 1, { spotClose: mk(420)[B - 1].close * 0.97 });
  const args = { chart: rows, source: src, alertMode: 'historical', oi: without(rows, B - 5, B - 4, B - 3, B - 2, B - 1), spot: without(rows, B - 6, B - 5, B - 4, B - 3, B - 2) };
  const sc = await scene(args), bars = byBar(sc.ctx);
  const sent = (sc.ctx.alerts ?? []).map((a) => ({ i: a.bar_index, parts: a.message.split(' + ') }));
  check(sent.length > 100 && [...bars.values()].every((l) => l.length === 1), `one alert at most on every bar (${sent.length} bars with one)`);
  // The event list takes one line per event. Its counters say how many there were.
  const total = sc.v('t_evPush').map((v, i) => v + sc.v('t_evDup')[i]);
  const off = total.map((v, i) => [i, v - (i ? total[i - 1] : 0)]).filter(([i, n]) => n !== (sent.find((m) => m.i === i)?.parts.length ?? 0)).map(([i]) => i);
  const many = sent.filter((m) => m.parts.length > 1);
  check(off.length === 0 && many.length > 20, `every event of a bar is in its alert, on all ${rows.length} bars (${many.length} alerts carry more than one, the longest ${Math.max(...sent.map((m) => m.parts.length))}; wrong on: ${off.join(', ') || 'none'})`);
  const unknown = sent.flatMap((m) => m.parts).filter((m) => place(m) < 0);
  check(unknown.length === 0, `an event reads the same alone and in a list: each part is one whole event line (${[...new Set(unknown)].join(' | ') || 'all recognised'})`);
  const disorder = many.filter((m) => m.parts.some((t, k) => k > 0 && place(t) < place(m.parts[k - 1])));
  check(disorder.length === 0, `the order is fixed: failures, then OI 24H, funding, ETF, trend, the impulses, then feeds that came back (out of order: ${disorder.map((m) => m.i).join(', ') || 'none'})`);
  const seenPlaces = new Set(many.flatMap((m) => m.parts.map(place)));
  check(seenPlaces.size === ORDER.length, `...with every kind of event met in a list of several (${seenPlaces.size} of ${ORDER.length}; missing: ${ORDER.filter((_, k) => !seenPlaces.has(k)).join(' ') || 'none'})`);

  // The bar where a feed fails, one comes back and the market moves, word for word.
  const chg = (T) => O.premium(mapOf(rows), mapOf(args.spot), T), n = O.norm(chg, rows[B - 1].t);
  const at = sent.find((m) => m.i === B)?.parts ?? [];
  check(at[0] === 'Open interest data became STALE' && at.at(-1) === 'Spot data available again' && at.some((m) => m === `Premium extreme positive premium ${pRank(n.p)} (+${(chg(rows[B - 1].t) * 100).toFixed(4)}%)`),
    `bar ${B}: the failure first, the premium in the middle, the recovery last (${at.join(' + ')})`);
  const stop = sent.find((m) => m.parts.some((t) => /LIKELY STALE/.test(t)))?.parts ?? [];
  check(same(stop.slice(0, 3), ['Funding', 'Long liquidation', 'Short liquidation'].map((k) => `${k} adapter stopped updating (LIKELY STALE)`)), `three feeds failing together come in feed order (${stop.join(' + ')})`);

  // One event: the text it always had, and nothing around it.
  const single = sent.filter((m) => m.parts.length === 1);
  check(single.length > 20 && single.every((m) => place(m.parts[0]) >= 0 && bars.get(m.i)[0].message === m.parts[0]), `a single event is sent as the bare line it was before (${single.length} of them, e.g. "${single[0]?.parts[0]}")`);

  // The same on a lower timeframe: one alert, on the first chart bar of the period.
  const small = mk(130), four = await scene({ chart: small, source: SRC, alertMode: 'historical' }), one = await scene({ chart: small, source: SRC, alertMode: 'historical', parts: 4 });
  const list = (s, k) => (s.ctx.alerts ?? []).map((a) => `${a.bar_index / k}: ${a.message}`);
  check(list(four, 1).length > 10 && same(list(one, 4), list(four, 1)), `a 1H chart sends the same alerts as a 4H chart, on the first bar of each period (${list(four, 1).length})`);
}

export const GROUPS = [parityChecks, repaintChecks, windowChecks, slotChecks, syncChecks, normChecks, injectionChecks, sourceChecks, trendChecks,
  oiEventChecks, trendEventChecks, priceChecks, adapterChecks, bandChecks, dailyChecks, messageChecks];

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Group numbers to run, for working on one group at a time; none means all.
  const only = process.argv.slice(2).map(Number);
  for (const [k, g] of GROUPS.entries()) if (only.length === 0 || only.includes(k + 1)) await g();
  console.log(`\n${results.pass} passed, ${results.fail} failed`);
  if (results.fail) { console.log('\nfailures:'); for (const f of results.failures) console.log('  - ' + f); }
  process.exit(results.fail ? 1 : 0);
}
