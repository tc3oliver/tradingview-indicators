// MIGRATION DIFFERENTIAL — the acceptance test for this consolidation.
//
// BTC Trading Assistant replaces two published indicators. The claim tested here
// is not "the new one looks right", it is "the new one computes the SAME NUMBERS
// as the two it replaces, bar by bar, on the same data". Both originals are kept
// under tests/baseline/ purely so this can be re-run after their directories are
// gone.
//
// ONE HONEST COMPLICATION, MEASURED RATHER THAN ASSUMED.
// The offline runtime rounds every user-function return value and every
// array.get() to ten decimal places (check 1 below measures this rather than
// asserting it). The baseline computed its 4H windows inline on chart bars and
// never crossed that boundary; this build computes them inside a
// request.security context or through a 4H buffer, because that is what makes a
// 15m chart show real 4H readings, and both routes cross it.
//
// So the comparison is split:
//   EXACT     everything that does not cross that boundary, plus every discrete
//             output — ladder levels, direction codes, feed status codes,
//             anomaly count, the whole event log. These decide what a user
//             actually sees and they must be bit-identical.
//   BOUNDED   the continuous values that do cross it. Their differences must be
//             consistent with ten-decimal input rounding and must not move any
//             discrete output, which the EXACT group independently proves.
// On TradingView arrays and function returns are exact float64, so this residue
// is expected to be zero there. TRADINGVIEW-VALIDATION.md carries it as a manual
// check rather than letting the offline result stand in for one.
//
// Deliberately not compared: SOPR and the estimated lower-timeframe flow proxy
// are ABSENT from this build by decision, not by accident, and are recorded as
// removals in research/MIGRATION.md.

// ONE CLOSED BAR LATER, AND NOTHING ELSE.
// The baseline read the 4H bar its chart was still drawing. This build reads the
// last 4H bar that has CLOSED, on every chart. So on a 4H chart its reading on
// bar i is, by design, the baseline's reading on bar i - 1 — the same bar, seen
// once it could no longer change. Every comparison below is therefore
// new[i] against baseline[i - 1], and that equality over every field and every
// bar IS the proof that one closed bar is the only difference.
//
// Three things are set up so that the comparison isolates that one change:
//   - the daily request is NOT shifted by the contract (it was already the
//     previous closed day). To line it up with a baseline one 4H bar back it is
//     lagged one chart bar here, in the test build only; the shipped pairing is
//     asserted on its own, unlagged, against the baseline's daily value.
//   - the slot comparison's floor is put back to the baseline's 5 days. Raising
//     it to 21 is a separate, deliberate change with its own tests.
//   - realised volatility is now released once 30 real returns exist. The
//     baseline released it one bar earlier, on a window that still held the zero
//     its first bar contributes, and released its percentile before the window
//     held a volatility on every bar. Those are the only values allowed to exist
//     on one side and not the other, and they are listed bar by bar.

// v1.1 NOTE — WHAT "IDENTICAL" MEANS ONCE COSTS EXIST.
// The planner differential runs with "Include costs in position sizing" OFF,
// where riskPerUnit collapses to the gross stop distance and the arithmetic is
// v1.0's exactly. That is the honest comparison: cost-aware sizing is NEW
// behaviour and cannot be checked against a baseline that never had it, so it is
// verified against independently computed ground truth in main.test.mjs instead.
// Turning costs on and then declaring the result identical would be comparing
// two different questions and calling the answer a pass.

import {
  rows, run, ser, eq, check, note, section, fin, ENTRY, STOP, DIST,
  BASE, BASELINE, BASELINE_PLANNER, rewrite, enable, extMaster, wire, asMode, setConst, decode, unpack, bser,
} from './harness.mjs';
import { generate } from './fixtures/synthetic.mjs';

// ---------------------------------------------------------------- helpers ---
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Tolerant of a no-op: setting Direction to "Long" when "Long" is already the
// default must not be reported as a stale-harness failure.
const sub = (src, re, to) => src.replace(re, to);
const setNum = (src, label, v) =>
  sub(src, new RegExp(`input\\.(float|int|price)\\([^,]+,\\s*"${esc(label)}"`), (m, t) => `input.${t}(${v}, "${label}"`);
const setStr = (src, label, v) =>
  sub(src, new RegExp(`input\\.string\\("[^"]*",\\s*"${esc(label)}"`), `input.string("${v}", "${label}"`);
const setBool = (src, label, v) =>
  sub(src, new RegExp(`input\\.bool\\((?:true|false),\\s*"${esc(label)}"`), `input.bool(${v}, "${label}"`);

// The four adapters cannot be wired from Node — there is no second indicator to
// point at — so they are replaced with deterministic expressions at exactly the
// point where the user's plot would arrive. Identical text in both builds, so
// both see identical numbers.
const LIQL = 'extLiqL    = math.abs(close - close[1]) * volume';
const LIQS = 'extLiqS    = math.abs(high - low) * volume * 0.7';
const FUND = 'extFunding = (close - ta.sma(close, 20)) / ta.sma(close, 20) * 0.05';
const ETF  = 'extEtf     = (close - close[1]) * 100.0';
export const withAdapters = (src) => {
  // extMaster is v1.1's master switch and is absent from the baselines, which
  // had no such thing; it is a no-op there by design.
  let x = extMaster(setBool(src, '  Long and short liquidations share one source and unit', true));
  for (const l of ['long-liquidation', 'short-liquidation', 'funding', 'ETF flow']) x = enable(x, l);
  x = wire(x, 'Long liquidations', LIQL);
  x = wire(x, 'Short liquidations', LIQS);
  x = wire(x, 'Aggregated funding rate', FUND);
  x = wire(x, 'US spot BTC ETF net flow', ETF);
  return x;
};

// At its shipped 2190 the volatility percentile is na over any window this suite
// can afford, so comparing it would be vacuous — na === na proves nothing about
// the arithmetic. Both builds get the same reduced window, which exercises the
// real ta.percentrank path in the reference context. v1.1 froze the window into
// a constant; the baseline still carries it as an input, so each is substituted
// in its own idiom and the two end up at the same 400.
const shortVolWin = (src) =>
  /^VOL_PCT_WIN/m.test(src) ? setConst(src, 'VOL_PCT_WIN', 400) : setNum(src, 'Volatility percentile lookback', 400);

// The daily values, one chart bar late. See the note at the top.
const lagDaily = (src) => rewrite(src,
  /\[dSma200, dMom12w, dT\] = (request\.security\([^\n]*\n[^\n]*\n)/,
  '[dSma200_, dMom12w_, dT_] = $1dSma200 = dSma200_[1]\ndMom12w = dMom12w_[1]\ndT = dT_[1]\n', 'lag daily');

// Values that never cross the offline runtime's rounding boundary in EITHER
// build: computed inline on chart bars from request.security scalars, or
// discrete by nature.
const EXACT = [
  't_refClose', 't_premium',
  't_trSt', 't_oi24St', 't_anomCount', 't_evCount', 't_evPush', 't_evDup',
];
// Values that do cross it: computed inside a request.security context through a
// user function, or read back out of a 4H buffer, or derived from one of those.
const BOUNDED = [
  't_atr14', 't_rvol30', 't_volPct', 't_trendDist', 't_px24',
  // These three were inline in the baseline. The daily momentum is now computed
  // inside the daily context, and the adapter readings are the value sampled at
  // the 4H close and held, which the offline runtime also rounds.
  't_mom12w', 't_fundRaw', 't_liqBal',
  't_oiChg4', 't_oiChg24', 't_oiZ4', 't_oiZ24', 't_oiZ24s', 't_oiP4', 't_oiP24', 't_oiN24',
  't_premZ', 't_premP', 't_partRaw', 't_partZ', 't_partP',
  't_rvolSpot', 't_rvolSpotZ', 't_rvolSpotP', 't_rvolPerp', 't_rvolPerpZ', 't_rvolPerpP',
  't_fundZ', 't_fundP', 't_etf5d', 't_etfZ', 't_etfP',
  't_liqLZ', 't_liqLP', 't_liqSZ', 't_liqSP', 't_liqBZ',
];

export async function differential() {
  section('§26 MARKET CONTEXT DIFFERENTIAL — new vs BTC 4H Market Radar v3.3');

  // ---- 1. measure the runtime's precision boundary, do not assume it --------
  const probe = `//@version=6
indicator("p", overlay=true)
f(x) => x
var array<float> a = array.new_float(0)
v = close / 3.0 + 0.000000000123456789
array.push(a, v)
plot(v, "t_raw", display=display.none)
plot(f(v), "t_fn", display=display.none)
plot(array.get(a, array.size(a) - 1), "t_arr", display=display.none)
`;
  const pc = await run(rows.slice(-30), { source: probe });
  const raw = ser(pc, 't_raw', 30).at(-1);
  const viaFn = ser(pc, 't_fn', 30).at(-1);
  const viaArr = ser(pc, 't_arr', 30).at(-1);
  const dp = (x) => { const s = String(x); const i = s.indexOf('.'); return i < 0 ? 0 : s.length - i - 1; };
  const rounds = viaFn !== raw || viaArr !== raw;
  check(rounds, `offline runtime rounds function returns and array reads (raw ${dp(raw)}dp -> fn ${dp(viaFn)}dp, array ${dp(viaArr)}dp)`);
  note('this is why the comparison below is split into EXACT and BOUNDED; TradingView does not do it');

  const shipped = asMode(setConst(shortVolWin(withAdapters(BASE)), 'RVOL_MIN_DAYS', 5), 'Debug');
  const newSrc = lagDaily(shipped);
  const oldSrc = asMode(shortVolWin(withAdapters(BASELINE)), 'Debug');
  const [A, B, S] = await Promise.all([run(rows, { source: newSrc }), run(rows, { source: oldSrc }), run(rows, { source: shipped })]);
  // new[i] is compared with baseline[i - 1] throughout.
  const N = rows.length;

  // ---- 2. EXACT group ------------------------------------------------------
  let exactBad = 0;
  const emptyExact = [];
  for (const h of EXACT) {
    const a = ser(A, h), b = ser(B, h);
    if (fin(a).length === 0) emptyExact.push(h);
    for (let i = 1; i < N; i++) if (!eq(a[i], b[i - 1])) exactBad += 1;
  }
  check(exactBad === 0, `${EXACT.length} inline / discrete measurements bit-identical to the baseline's previous bar across ${N - 1} bars`);
  // The expected difference, stated on the data: the baseline's reference close
  // on bar i - 1 is that bar's own close, and so is this build's on bar i.
  const rcA = ser(A, 't_refClose'), rcB = ser(B, 't_refClose');
  let oneBar = 0;
  for (let i = 1; i < N; i++) if (rcA[i] === rows[i - 1].close && rcB[i - 1] === rows[i - 1].close) oneBar += 1;
  check(oneBar === N - 1, `the difference is exactly one closed bar: on bar i both builds' value is the close of bar i - 1, the baseline one bar earlier (${oneBar}/${N - 1})`);
  // The daily value is NOT shifted: the shipped build pairs the closed 4H bar
  // with the same previous closed day the baseline used on that chart bar.
  const mS = ser(S, 't_mom12w'), mB = ser(B, 't_mom12w');
  // Its arithmetic now runs inside the daily context, so it crosses the rounding
  // boundary described at the top and is compared to within that rounding.
  let dailySame = 0;
  for (let i = 0; i < N; i++) if (eq(mS[i], mB[i]) || Math.abs(mS[i] - mB[i]) < 1e-9) dailySame += 1;
  check(dailySame === N && fin(mS).length > 0, `the daily reading is unchanged bar for bar — still the previous closed day (${dailySame}/${N})`);
  check(emptyExact.length === 0, `every EXACT measurement carries data (empty: ${emptyExact.join(', ') || 'none'})`);

  // ---- 3. BOUNDED group ----------------------------------------------------
  let worstName = '', worstRel = 0, worstBar = -1;
  const structural = [];
  const emptyBounded = [];
  for (const h of BOUNDED) {
    const a = ser(A, h), b = ser(B, h);
    if (fin(a).length === 0) emptyBounded.push(h);
    for (let i = 1; i < N; i++) {
      if (eq(a[i], b[i - 1])) continue;
      // One side na and the other a number is STRUCTURAL — a different sample
      // set, a different guard, a different window. Rounding cannot produce it.
      if (!Number.isFinite(a[i]) || !Number.isFinite(b[i - 1])) { structural.push(`${h}@${i - 1}`); continue; }
      const rel = Math.abs(a[i] - b[i - 1]) / Math.max(1e-12, Math.abs(b[i - 1]));
      if (rel > worstRel) { worstRel = rel; worstName = h; worstBar = i; }
    }
  }
  // Baseline bar 29 is the first with 30 "returns", one of them the first bar's
  // zero. Its percentile then appeared at bar 400, over a 400-bar window whose
  // first 30 bars had no volatility at all; this build waits until all 400 hold
  // one, which is bar 430 on its own clock (429 on the baseline's). Nothing else.
  const allowed = ['t_rvol30@29', ...Array.from({ length: 30 }, (_, k) => `t_volPct@${400 + k}`)].join(' ');
  check(structural.join(' ') === allowed,
    `the only values defined on one build and not the other are the baseline's volatility over an unfilled window: 1 value and its first 30 percentiles (${structural.length} found${structural.join(' ') === allowed ? '' : ': ' + structural.slice(0, 8).join(' ')})`);
  check(emptyBounded.length === 0, `every BOUNDED measurement carries data (empty: ${emptyBounded.join(', ') || 'none'})`);
  // 1e-3 is not a tolerance chosen to make the test pass; it is the ceiling
  // above which a ten-decimal input perturbation could no longer explain the
  // difference for the smallest-scale measure here (the perp premium, ~4e-4,
  // normalised by a standard deviation of the same order).
  check(worstRel < 1e-3, `every BOUNDED difference explained by input rounding — worst ${worstRel.toExponential(2)} relative`);
  if (worstBar >= 0) note(`worst case: ${worstName} at bar ${worstBar}`);

  // ---- 4. discrete state, which is what a user actually reads --------------
  const dA = decode(A), dB = decode(B);
  const OLD_STAT = ['ref', 'spot', 'oi', 'daily', 'sopr', 'fd', 'et', 'lL', 'lS'];
  const spB = ser(B, 't_statPack');
  const oldStat = Object.fromEntries(OLD_STAT.map((k) => [k, []]));
  for (let i = 0; i < spB.length; i++) {
    const s = unpack(spB[i], 5, 9);
    OLD_STAT.forEach((k, j) => oldStat[k].push(s[j]));
  }
  let statBad = 0;
  for (const k of ['ref', 'spot', 'oi', 'daily', 'fd', 'et', 'lL', 'lS']) {
    for (let i = 1; i < spB.length; i++) if (!eq(dA.stat[k][i], oldStat[k][i - 1])) statBad += 1;
  }
  check(statBad === 0, 'every feed status code identical (SOPR excluded — removed by decision)');

  let dirBad = 0, lvlBad = 0;
  for (const k of Object.keys(dA.dir)) for (let i = 1; i < N; i++) if (!eq(dA.dir[k][i], dB.dir[k][i - 1])) dirBad += 1;
  for (const k of Object.keys(dA.lvl)) for (let i = 1; i < N; i++) if (!eq(dA.lvl[k][i], dB.lvl[k][i - 1])) lvlBad += 1;
  check(dirBad === 0, 'every raw-value direction code identical (11 measures)');
  check(lvlBad === 0, 'every hysteresis intensity level identical (10 measures) — rounding moved no state');

  const PAIRS = [['tfOK', 1], ['oiObs', 2], ['partOK', 8], ['oiOK', 16], ['oiNotional', 32], ['changed', 64]];
  let boolBad = 0;
  const bOld = ser(B, 't_boolPack');
  for (const [name, oldBit] of PAIRS) {
    const an = bser(A, name);
    for (let i = 1; i < N; i++) {
      const bo = Number.isFinite(bOld[i - 1]) ? ((Math.round(bOld[i - 1]) & oldBit) ? 1 : 0) : NaN;
      if (!eq(an[i], bo)) boolBad += 1;
    }
  }
  check(boolBad === 0, 'shared boolean state identical (tfOK, oiObs, partOK, oiOK, OI units guard, changed)');

  const evA = ser(A, 't_evPush').at(-1), duA = ser(A, 't_evDup').at(-1);
  check(evA === ser(B, 't_evPush').at(-2) && duA === ser(B, 't_evDup').at(-2),
    `event log identical to the baseline's one bar earlier: ${evA} accepted / ${duA} suppressed`);

  // ---- 5. the Decision words are a relabelling, not a new state ------------
  const tsA = ser(A, 't_trendScore');
  const WORDS = { '2': 'Strong uptrend', '1': 'Uptrend', '0': 'Neutral', '-1': 'Downtrend', '-2': 'Strong downtrend' };
  const seen = [...new Set(fin(tsA).map((v) => Math.round(v)))].sort((x, y) => x - y);
  check(seen.every((v) => WORDS[String(v)] !== undefined), `MARKET word defined for every trendScore observed (${seen.join(', ')})`);
  check(seen.length >= 3, `trendScore actually varies over the sample (${seen.length} distinct states)`);

  // The context clock must tick once per chart bar at 4H, or the 4H differential
  // is comparing a frozen context against a live one and means nothing.
  // ...from the second bar: the first has no closed 4H bar before it.
  const nc = bser(A, 'newCtx');
  check(nc[0] === 0 && nc.slice(1).every((v) => v === 1), `context clock stepped on every bar that has a closed 4H bar before it (${nc.length - 1} of ${nc.length}), so buffers track bar history exactly`);
}

// ============================================================================
// EXACT TIES ON A REAL TICK GRID. The committed dataset prices to 0.01. A
// BTCUSDT perpetual ticks in 0.1, and on a 0.1 grid the differential above
// fails its BOUNDED check: t_etfP differs by 8e-3 relative on two bars of
// 1,500. This section rebuilds that data and pins down what the difference is,
// so it is on the record instead of being avoided by a choice of grid.
//
// What it is: the stand-in ETF adapter is (close - close[1]) * 100, so on a 0.1
// grid every 5-session flow sum is mathematically a multiple of 10, and two of
// them inside one 180-bar window are sometimes EXACTLY equal. In float64 each
// carries a residue around 1e-10 (visible in BOTH builds), and validNorm ranks
// with `v <= cur`, so whether the equal sample is counted is decided by that
// residue. The two builds reach the sum by different routes — the new one
// through a buffer and a function return, which the offline runtime also
// rounds to ten decimals — so their residues differ and the rank lands one
// place apart, in either direction.
//
// Verdict: not a difference in the indicator's arithmetic between the two
// builds — the sums agree to 1e-12 and nothing but a tie moves. It is the
// comparison (a relative bound assumes a continuous quantity; a rank moves in
// steps of 1/(n-1)) meeting the runtime's rounding. NOT DETERMINED offline:
// whether the two builds also split a tie differently on TradingView, where
// nothing is rounded but the two routes still sum in a different order. The
// product-side fact that survives either way is small and real: at an exact tie
// the printed percentile is good to one rank (0.56 points on a full window),
// not better. It takes a feed whose values are exactly equal on paper but not
// exactly representable: decimals on a grid, as the stand-in adapter is. A
// feed in whole units sums exactly and cannot do this.
export async function tieDifferential() {
  section('§26b EXACT TIES — the same differential on a 0.1 price grid');

  const coarse = generate({ priceDp: 1 }).rows.slice(-rows.length);
  // Same one-closed-bar alignment as §26: this build's bar i against the
  // baseline's bar i - 1, with the daily request lagged in the test build only.
  const [A, B] = await Promise.all([
    run(coarse, { source: lagDaily(asMode(setConst(shortVolWin(withAdapters(BASE)), 'RVOL_MIN_DAYS', 5), 'Debug')) }),
    run(coarse, { source: asMode(shortVolWin(withAdapters(BASELINE)), 'Debug') }),
  ]);
  const prev = (x) => [NaN, ...x.slice(0, -1)];
  const a5 = ser(A, 't_etf5d'), b5 = prev(ser(B, 't_etf5d')), ap = ser(A, 't_etfP'), bp = prev(ser(B, 't_etfP'));

  let sumRel = 0;
  for (let i = 0; i < coarse.length; i++) {
    if (Number.isFinite(a5[i]) && Number.isFinite(b5[i]) && b5[i] !== 0) sumRel = Math.max(sumRel, Math.abs(a5[i] - b5[i]) / Math.abs(b5[i]));
  }
  check(sumRel < 1e-9, `the 5-session flow sum itself agrees between the builds to ${sumRel.toExponential(1)} relative — float residue, nothing more`);

  const split = coarse.map((r, i) => i).filter((i) => Number.isFinite(ap[i]) && Number.isFinite(bp[i]) && ap[i] !== bp[i]);
  check(split.length > 0, `CURRENT BEHAVIOUR: the percentile differs between the builds on ${split.length} of ${coarse.length} bars (${split.join(', ')})`);
  // One rank is 100 / (n - 1) for the n valid samples in the window.
  const oneRank = (i) => { const k = 100 / Math.abs(ap[i] - bp[i]); return k >= 29 && k <= 179.5 && Math.abs(k - Math.round(k)) < 1e-4; };
  check(split.every(oneRank), `...by exactly one rank each time (${split.map((i) => Math.abs(ap[i] - bp[i]).toFixed(2)).join(', ')} percentile points)`);
  // An exact tie: the current sum is a multiple of 10 to within float residue,
  // and so is an earlier sample in the same window, at the same multiple.
  const tied = (i) => {
    const v = Math.round(a5[i] / 10) * 10;
    if (Math.abs(a5[i] - v) > 1e-6) return false;
    for (let j = Math.max(0, i - 179); j < i; j++) if (Math.abs(a5[j] - v) < 1e-6) return true;
    return false;
  };
  check(split.every(tied), '...and every one of those bars has an earlier sample in its window that is mathematically EQUAL to the current one');
  check(split.some((i) => ap[i] > bp[i]) && split.some((i) => ap[i] < bp[i]),
    '...with the new build one rank above the baseline on one bar and one below on another: noise at a tie, not a bias');

  let worstOther = 0, worstName = '';
  for (const h of BOUNDED.filter((x) => x !== 't_etfP')) {
    const a = ser(A, h), b = prev(ser(B, h));
    for (let i = 0; i < coarse.length; i++) {
      if (eq(a[i], b[i]) || !Number.isFinite(a[i]) || !Number.isFinite(b[i])) continue;
      const rel = Math.abs(a[i] - b[i]) / Math.max(1e-12, Math.abs(b[i]));
      if (rel > worstOther) { worstOther = rel; worstName = h; }
    }
  }
  check(worstOther < 1e-3, `no other BOUNDED measurement is affected on this grid — worst ${worstOther.toExponential(2)} relative (${worstName || 'none'})`);
}

// ============================================================================
export async function plannerDifferential() {
  section('§27 TRADE PLANNER DIFFERENTIAL — new vs Trade Risk Planner v1.0');

  // A grid chosen to exercise every branch of the arithmetic: both directions,
  // pinned and live entry, explicit and ATR-derived stop, the leverage cap
  // binding and not binding, and a stop on the wrong side of entry.
  const CASES = [
    { dir: 'Long',  entry: 0,     stop: 0,     eq: 10000,  risk: 1.0,  lev: 1.0,  why: 'live entry, ATR stop, cap loose' },
    { dir: 'Short', entry: 0,     stop: 0,     eq: 10000,  risk: 1.0,  lev: 1.0,  why: 'short, live entry, ATR stop' },
    { dir: 'Long',  entry: ENTRY, stop: STOP, eq: 25000,  risk: 2.0,  lev: 3.0,  why: 'pinned entry and stop' },
    { dir: 'Short', entry: ENTRY, stop: ENTRY + DIST, eq: 25000,  risk: 2.0,  lev: 3.0,  why: 'short, pinned' },
    { dir: 'Long',  entry: ENTRY, stop: ENTRY - 50, eq: 100000, risk: 5.0,  lev: 1.0,  why: 'tight stop — leverage cap binds' },
    { dir: 'Short', entry: ENTRY, stop: ENTRY + 50, eq: 100000, risk: 5.0,  lev: 1.0,  why: 'short, tight stop — cap binds' },
    { dir: 'Long',  entry: ENTRY, stop: ENTRY + DIST / 2, eq: 10000,  risk: 1.0,  lev: 1.0,  why: 'stop on the wrong side — plan voided' },
    { dir: 'Long',  entry: 0,     stop: 0,     eq: 500,    risk: 0.25, lev: 10.0, why: 'small account, high cap' },
  ];

  // v1.0 encoded "follow the live price" and "derive the stop from ATR" as a
  // magic zero. v1.1 replaced both with an explicit mode; v1.2 replaced the
  // modes with checkboxes, because two behaviours never needed a dropdown. The
  // same CASE is therefore expressed in each build's own idiom, and the two must
  // still produce the same numbers.
  const applyPlan = (src, c, isNew) => {
    let x = src;
    if (isNew) {
      x = setBool(x, 'Enable trade plan', true);
      // Costs OFF: this compares the arithmetic v1.0 actually had.
      x = setBool(x, 'Include costs in position sizing', false);
      x = setBool(x, 'Use manual entry', c.entry > 0);
      x = setBool(x, 'Use ATR stop', c.stop <= 0);
      x = setNum(x, '  Manual entry price', c.entry.toFixed(1));
      x = setNum(x, 'Stop price', c.stop.toFixed(1));
      x = setNum(x, '  ATR multiple', '1.5');
      x = setNum(x, 'Risk (%)', c.risk.toFixed(2));
    } else {
      x = setNum(x, 'Entry price (0 = current price)', c.entry.toFixed(1));
      x = setNum(x, 'Invalidation price (0 = auto)', c.stop.toFixed(1));
      x = setNum(x, 'Auto-stop distance (ATR multiples)', '1.5');
      x = setNum(x, 'Risk per trade (%)', c.risk.toFixed(2));
    }
    x = setStr(x, 'Direction', c.dir);
    x = setNum(x, 'Account equity', c.eq.toFixed(1));
    x = setNum(x, 'Max exposure (x equity)', c.lev.toFixed(1));
    return x;
  };

  const near = (x, y) => x === y || (Number.isNaN(x) && Number.isNaN(y)) ||
    (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) / Math.max(1e-12, Math.abs(y)) < 1e-12);

  let compared = 0, planned = 0;
  for (const c of CASES) {
    const [A, B] = await Promise.all([
      run(rows, { source: applyPlan(BASE, c, true) }),
      run(rows, { source: applyPlan(BASELINE_PLANNER, c, false) }),
    ]);

    const aPlan = bser(A, 'planOK'), aCap = bser(A, 'capped');
    const bPlan = ser(B, 't_planOK'), bCap = ser(B, 't_capped');
    // t_trail is absent: v1.1 removed the N-bar trailing reference, whose job —
    // "how far is price from where this trade stops being alive" — is done
    // properly by the ACTIVE view's distance-to-stop in R. Recorded as an
    // intentional removal in research/MIGRATION.md, not dropped quietly.
    const direct = [['t_entry', 't_entry'], ['t_stop', 't_stop'], ['t_qty', 't_qty'], ['t_patr', 't_atr']];

    let bad = 0, live = 0;
    for (let i = 0; i < rows.length; i++) {
      if (!eq(aPlan[i], bPlan[i]) || !eq(aCap[i], bCap[i])) bad += 1;
      for (const [ka, kb] of direct) if (!near(ser(A, ka)[i], ser(B, kb)[i])) bad += 1;

      // Everything else the planner prints is a fixed function of those, so it
      // is recomputed from the NEW build's outputs and checked against the OLD
      // build's own plots. That is stronger than plotting both: it proves the
      // derivations as well as the values.
      const qty = ser(A, 't_qty')[i], entry = ser(A, 't_entry')[i], stop = ser(A, 't_stop')[i];
      if (Number.isFinite(qty)) {
        live += 1;
        const dist = Math.abs(entry - stop);
        const s = c.dir === 'Long' ? 1 : -1;
        if (!near(qty * entry, ser(B, 't_notional')[i])) bad += 1;
        if (!near(qty * dist, ser(B, 't_risk')[i])) bad += 1;
        if (!near(entry + s * dist, ser(B, 't_r1')[i])) bad += 1;
        if (!near(entry + 3 * s * dist, ser(B, 't_r3')[i])) bad += 1;
      }
      compared += 1;
    }
    planned += live;
    check(bad === 0, `planner identical — ${c.why}${live === 0 ? ' (plan correctly void on every bar)' : ''}`);
  }
  note(`${compared} bars compared across ${CASES.length} plan configurations; ${planned} carried a live plan`);
}
