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
  BASE, RAW, asMode, setConst, readTable, bser, decode, buildSeries, enable, extMaster, wire,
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
async function scene({ chart, ref = chart, spot = chart, oi = chart, source = SRC, parts = 1, usdOI = false, ...opts }) {
  const feeds = {
    'BTCUSDT.P': buildSeries(ref)['BTCUSDT.P'],
    BTCUSDT: buildSeries(spot).BTCUSDT,
    'BTCUSDT.P_OI': buildSeries(oi, { usdOI })['BTCUSDT.P_OI'],
    [ALT]: buildSeries(chart)[ALT],
  };
  const bars = parts === 1 ? chart : split(chart, parts);
  const byTf = { '240': feeds };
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
    if (n < minN || !Number.isFinite(cur)) return { z: NaN, n };
    const m = xs.reduce((s, x) => s + x, 0) / n;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / n);
    return { z: sd > 0 ? (cur - m) / sd : NaN, n };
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
    return O.dayClose(ref, D) / O.dayClose(ref, D - len * DAY) - 1;
  },
  sma: (ref, t, len = 200) => {
    const D = t - (t % DAY) - DAY;
    let s = 0;
    for (let k = 0; k < len; k++) { const c = O.dayClose(ref, D - k * DAY); if (!Number.isFinite(c)) return NaN; s += c; }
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
  check(!/barstate\.isconfirmed/.test(code.slice(code.indexOf('pushEvent(txt) =>'), code.indexOf('evCount = '))), 'context events do not wait for the chart bar to close — the context is already closed');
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

const GROUPS = [parityChecks, repaintChecks, windowChecks, slotChecks, syncChecks, normChecks, injectionChecks, sourceChecks, trendChecks];
// `only`: group numbers to run, for working on one group at a time.
export async function contextChecks(only = []) {
  for (const [k, g] of GROUPS.entries()) if (only.length === 0 || only.includes(k + 1)) await g();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await contextChecks(process.argv.slice(2).map(Number));
  console.log(`\n${results.pass} passed, ${results.fail} failed`);
  if (results.fail) { console.log('\nfailures:'); for (const f of results.failures) console.log('  - ' + f); }
  process.exit(results.fail ? 1 : 0);
}
