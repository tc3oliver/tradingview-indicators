// Behaviour and safety checks for BTC Trading Assistant.
//
// The migration differential proves the numbers did not change. This file
// proves the things the differential cannot: that the indicator is honest on a
// timeframe its predecessor refused to run on, that it never reads a bar it
// should not, that the default panel cannot show a direction, and that a broken
// or misdeclared feed produces silence rather than a plausible number.

import {
  rows, run, ser, eq, check, known, note, section, fin, CHART, ALT, ENTRY, STOP, DIST, TARGET,
  BASE, PROD, RAW, HASH, rewrite, enable, extMaster, wire, asMode, setConst,
  symOverride, chartStandard, readTable, bser, decode, branchTypeLint, buildSeries,
} from './harness.mjs';
import { instrument, hookNames, missingSymbols } from './build-instrumented.mjs';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sub = (src, re, to) => src.replace(re, to);
const setNum = (src, label, v) =>
  sub(src, new RegExp(`input\\.(float|int|price)\\([^,]+,\\s*"${esc(label)}"`), (m, t) => `input.${t}(${v}, "${label}"`);
const setStr = (src, label, v) =>
  sub(src, new RegExp(`input\\.string\\("[^"]*",\\s*"${esc(label)}"`), `input.string("${v}", "${label}"`);
const setBool = (src, label, v) =>
  sub(src, new RegExp(`input\\.bool\\((?:true|false),\\s*"${esc(label)}"`), `input.bool(${v}, "${label}"`);

// One place that knows the plan-input vocabulary. v1.2 replaced four mode
// dropdowns with checkboxes, so a case is now described by which behaviours it
// switches ON rather than by which mode string it selects. `entry`/`stop`/
// `target` of 0 still mean "leave the default alone" — current price, no stop,
// 2R — and the defaults are now the simple path rather than a magic zero.
export const plan = (o = {}) => {
  let x = setBool(BASE, 'Enable trade plan', true);
  x = setStr(x, 'Direction', o.dir ?? 'Long');

  // A pinned entry is written to BOTH price fields — the Advanced planned entry
  // and the actual fill — so a test can flip "Position opened" on a plan built
  // here and still be talking about the same price. They are different fields
  // because they are different things: one is where you intend to get in, the
  // other is where you did.
  const entry = o.entry ?? 0;
  x = setNum(x, 'Manual entry price (0 = current price)', entry.toFixed(2));
  x = setNum(x, 'Actual fill price', entry.toFixed(2));
  // An open position is described by what was filled, never by the planned size.
  x = setNum(x, 'Actual quantity', String(o.fillQty ?? 0.1));
  x = setNum(x, 'Current stop price (0 = initial stop)', (o.curStop ?? 0).toFixed(2));
  if ((o.stage ?? 'Planning') === 'Active' || o.posOpen) x = setBool(x, 'Position opened', true);

  // No stop price means the ATR stop, which is how the old grid expressed
  // "derive it" — but now only because the test asked for it explicitly.
  x = setBool(x, 'Use ATR stop', (o.stop ?? 0) <= 0);
  x = setNum(x, 'Stop price', (o.stop ?? 0).toFixed(2));
  x = setNum(x, '  ATR multiple', (o.atrMult ?? 1.5).toFixed(2));

  x = setNum(x, 'Custom target price (0 = use Target R)', (o.target ?? 0).toFixed(2));
  x = setNum(x, 'Target (R)', (o.tgtR ?? 2).toFixed(2));

  x = setNum(x, 'Account equity', (o.eq ?? 10000).toFixed(2));
  x = setNum(x, 'Risk (%)', (o.risk ?? 1).toFixed(4));
  x = setNum(x, 'Max exposure (x equity)', (o.lev ?? 100).toFixed(2));
  x = setNum(x, 'Entry cost (bp)', (o.entryBp ?? 5).toFixed(2));
  x = setNum(x, 'Exit cost (bp)', (o.exitBp ?? 5).toFixed(2));
  if (o.riskCash != null) x = setNum(x, 'Fixed cash risk ($, 0 = use Risk %)', o.riskCash.toFixed(2));
  if (o.alerts) x = setBool(x, 'Enable plan alerts', true);
  if (o.alertR) x = setBool(x, '  Also alert at 1R / 2R / 3R', true);
  return x;
};

const CTX_HOOKS = ['t_refClose', 't_atr14', 't_px24', 't_oiChg24', 't_oiZ24', 't_premium', 't_premZ', 't_partRaw', 't_rvolPerp'];

// ---------------------------------------------------------------------------
export async function sourceChecks() {
  section('§1 / §26 SOURCE — what the shipped file itself guarantees');

  const bad = branchTypeLint(RAW);
  check(bad.length === 0, `no if/else branch mixes a value-returning call with a void one (Pine CE10235)`);
  for (const b of bad.slice(0, 5)) note(b);

  // §1: TEST INSTRUMENTATION IS NOT PART OF THE PRODUCT.
  // v1.0 carried 57 hidden `plot(..., display = display.none)` hooks here and
  // sat at 63 of Pine's 64 plot outputs — a shipped file one plot from refusing
  // to compile, entirely because of its own tests. The hooks now live in
  // build-instrumented.mjs. These three checks are the ones that keep them there.
  const plots = (RAW.match(/^plot\(/gm) ?? []).length;
  const hooksInProd = (RAW.match(/"t_\w+"/g) ?? []).length;
  check(hooksInProd === 0, `no test-only t_* output in the shipped file (${hooksInProd} found)`);
  check(plots < 15, `${plots} plot outputs in production, target < 15`);
  check(plots <= 10, `${plots} plot outputs — the plan is drawn with lines and boxes, which cost no output slots`);
  // Comments are excluded throughout this section: the source discusses
  // alertcondition(), confirm = true, LONG and SHORT precisely in order to
  // explain why it does not use them, and a check that cannot tell a use from an
  // explanation is a check that punishes documentation.
  const code = RAW.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  check(!/alertcondition\(/.test(code), 'no alertcondition() — plan alerts use alert(), which consumes no output slot');
  check(!/\bstrategy\s*\(/.test(code), 'this is an indicator, not a strategy');

  // ...and the instrumented build must still observe everything, or the suite
  // would pass by measuring nothing. A renamed variable turns its hook into an
  // all-na series that every downstream test then satisfies vacuously.
  const missing = missingSymbols(PROD);
  check(missing.length === 0, `every instrumentation hook references a symbol that exists (${missing.join(', ') || 'all present'})`);
  const instrumented = (instrument(PROD).match(/^plot\(/gm) ?? []).length;
  note(`production ${plots} plots · instrumented ${instrumented} plots · ${hookNames().length} hooks · the instrumented build is never pasted into TradingView`);

  // request.*() calls are capped at 40 per script.
  const reqs = (RAW.match(/request\.\w+\(/g) ?? []).length;
  check(reqs <= 40, `${reqs} request.*() calls, within Pine's ceiling of 40`);

  // §22: every requested context is bounded, and bounded ABOVE the deepest
  // window it contains. A calc_bars_count that reached a window would silently
  // truncate a reading instead of speeding it up, which is the one way this
  // optimisation could do harm. 2,190 percentile + 30 stdev + slack.
  const unbounded = (RAW.match(/ignore_invalid_symbol = true\)/g) ?? []).length;
  check(unbounded === 0, `every request bounds its history with calc_bars_count (${unbounded} unbounded)`);
  const ctxBars = +(RAW.match(/^CTX_BARS\s*=\s*(\d+)/m) ?? [])[1];
  const dailyBars = +(RAW.match(/^DAILY_BARS\s*=\s*(\d+)/m) ?? [])[1];
  check(ctxBars >= 2250, `CTX_BARS ${ctxBars} exceeds the deepest 4H window (~2,220 bars), so the bound cannot truncate a reading`);
  check(dailyBars >= 250, `DAILY_BARS ${dailyBars} exceeds the 200-bar SMA and the 85-bar momentum term`);
  note(`plots ${plots}/64 · requests ${reqs}/40 · ${RAW.split('\n').length} lines · sha256 ${HASH.slice(0, 12)}`);

  // Drawing objects must be bounded by declaration, not by hope.
  for (const k of ['max_lines_count', 'max_boxes_count', 'max_labels_count']) {
    check(new RegExp(`${k}\\s*=\\s*\\d+`).test(RAW), `${k} is declared, so drawing objects cannot grow without a ceiling`);
  }

  // §26: nothing that was rejected by a study may reappear as a product feature,
  // and nothing unvalidated may be smuggled in as a familiar indicator name.
  // Comments are excluded: they discuss LONG and SHORT precisely in order to
  // explain why the indicator does not emit them.
  // "prediction" is deliberately NOT on this list. It appears once, in a
  // tooltip, in the phrase "a distance convention, not a prediction" — a word
  // used to deny the thing is not the thing, and banning it would delete the
  // disclaimer to satisfy the test.
  const banned = ['depth imbalance', 'microprice', 'pressureToCapacity', 'OFI', 'composite score', 'confidence',
    'ta.rsi', 'ta.macd', 'ta.adx', 'ta.dmi', 'fair value gap', 'order block', 'BOS', 'MSS', 'SMC',
    'probability', 'confluence'];
  const present = banned.filter((w) => code.toLowerCase().includes(w.toLowerCase()));
  check(present.length === 0, `no rejected-research or unvalidated-indicator vocabulary in the shipped code (${present.join(', ') || 'none found'})`);

  // §17: the research-defined windows and thresholds are constants, not inputs.
  // A user retuning the semantics of a reading and then comparing their panel
  // with someone else's is the failure this freeze exists to prevent.
  for (const c of ['Z_WIN', 'VOL_PCT_WIN', 'RVOL_DAYS', 'OI_ENTER', 'PREM_ENTER', 'TR_ENTER', 'LIQ_XEXIT']) {
    check(new RegExp(`^${c}\\s*=`, 'm').test(RAW), `${c} is a frozen constant`);
  }
  const hysInputs = ['Percentile / z lookback', 'Volatility percentile lookback', 'RVOL comparison window',
    'OI unusual (σ)', 'Trend enter (ATR from 200D)', 'Funding elevated (σ)'];
  const stillInputs = hysInputs.filter((l) => RAW.includes(`"${l}`));
  check(stillInputs.length === 0, `no research parameter is exposed as a setting (${stillInputs.join(', ') || 'none'})`);

  // §2 / §18: `active =` is what stops the settings dialog offering an edit that
  // cannot change anything — an editable ATR multiple beside a manual stop price
  // is an invitation to set a number that is silently ignored.
  const actives = (RAW.match(/\bactive = /g) ?? []).length;
  check(actives >= 15, `${actives} inputs are conditionally greyed out with active =`);
  check(!/confirm\s*=\s*true/.test(code), 'no input uses confirm = true, so first run draws context instead of opening a dialog');
  // Every price a user enters is an input.float, NOT an input.price. input.price
  // adds a horizontal marker of TradingView's own to the chart, by default, with
  // no parameter to hide or restyle it and none that binds it to a price scale.
  // That marker is a second price level this script cannot control, and two
  // levels both claiming to be the stop is a worse product than one you type.
  check(!/input\.price\(/.test(code), 'no input.price() anywhere — the script owns every price level drawn on the chart');
  for (const p of ['Stop price', 'Manual entry price (0 = current price)', 'Custom target price (0 = use Target R)', 'Actual fill price']) {
    check(new RegExp(`input\\.float\\([^\\n]*"${esc(p)}"`).test(RAW), `${p.trim()} is an input.float(), typed rather than dragged`);
  }
  // ...and the tooltips must not still promise a drag that no longer exists.
  const dragTips = [...RAW.matchAll(/tooltip = "([^"]*)"/g)].map((m) => m[1]).filter((t) => /\bdrag\b/i.test(t) && !/[Nn]ot draggable|rather than dragged/.test(t));
  check(dragTips.length === 0, `no tooltip offers dragging any more (${dragTips.length} stale)`);

  // Every ta.* call must be reachable unconditionally. The two in-context
  // helpers are the ones that could regress, so their shape is pinned.
  // The trap this product had to be fixed for: an offset derived from
  // timeframe.period inside a request.security expression resolves against the
  // REQUESTED timeframe, not the chart's, so it silently becomes zero.
  check(!/\bOFS\b/.test(RAW), 'no history offset is derived from timeframe.period inside a request context');
  check(!/\bisLTF\b/.test(code), 'no chart-timeframe switch: every chart reads the last closed 4H bar through the same requests');
  const la = (code.match(/lookahead = barmerge\.lookahead_on/g) ?? []).length;
  const prev = (code.match(/request\.security\((?:(?!request\.security)[\s\S])*?\[1\]\],\s*lookahead = barmerge\.lookahead_on/g) ?? []).length;
  const secs = (code.match(/request\.security\(/g) ?? []).length;
  check(la === prev && la === secs, `every request is lookahead_on paired with a [1] offset — the non-repainting idiom (${la} of ${secs})`);
}

// ---------------------------------------------------------------------------
// A real lower-timeframe chart. Each 4H bar is split into four 1H bars whose
// aggregate reproduces the original open, high, low, close and volume exactly,
// so "the 4H context on a 1H chart" can be compared against the 4H build's own
// numbers rather than against an approximation of them.
// `parts` sub-bars per 4H bar. The first, second-to-last and last carry the
// open, the extremes and the close; the filler bars in between sit flat at the
// low so the aggregate open/high/low/close/volume of each group reproduces the
// original 4H bar exactly. That exactness is what lets "the 4H context on a 5m
// chart" be compared against the 4H build's own numbers instead of against an
// approximation of them.
function split(src, parts) {
  const stepMs = 14_400_000 / parts;
  const out = [];
  for (const r of src) {
    const sc = r.spotClose / r.close;
    const mk = (n, o, h, l, c) => ({
      t: r.t + n * stepMs,
      open: o, high: h, low: l, close: c, volume: r.volume / parts,
      spotOpen: o * sc, spotHigh: h * sc, spotLow: l * sc, spotClose: c * sc, spotVolume: r.spotVolume / parts,
      oi: r.oi, oiValue: r.oiValue,
    });
    out.push(mk(0, r.open, r.open, r.open, r.open));
    for (let n = 1; n <= parts - 3; n++) out.push(mk(n, r.low, r.low, r.low, r.low));
    out.push(mk(parts - 2, r.low, r.high, r.low, r.high));
    out.push(mk(parts - 1, r.high, r.high, r.low, r.close));
  }
  return out;
}

// One timeframe's worth of the lower-timeframe contract, run for 5m, 15m and 1H.
// Below 4H the context must be the last COMPLETED 4H bar, held for the whole
// period, and it must never read the bar the chart is currently inside.
async function ltfCheck(label, tf, parts, base4h) {
  const bars = split(base4h, parts);
  let ctx = null;
  try {
    ctx = await run(bars, { source: BASE, tf, byTf: { [tf]: buildSeries(bars), '240': buildSeries(base4h) } });
  } catch (e) { note(`${label} run failed: ` + e.message); }
  check(ctx !== null, `runs on a ${label} chart (${bars.length} synthetic ${label} bars over ${base4h.length} 4H bars)`);
  if (!ctx) return;

  const nc = bser(ctx, 'newCtx');
  const ticks = nc.filter((v) => v === 1).length;
  check(ticks > 0 && ticks <= bars.length / parts + 1,
    `${label}: context clock ticked ${ticks} times over ${bars.length} bars (~1 per 4H period)`);

  // Expected values come from the data, not from another run of the script: the
  // context held during 4H period k is the close of 4H bar k - 1.
  const refL = ser(ctx, 't_refClose');
  let matched = 0, checkedN = 0, leaked = 0;
  for (let k = 2; k < base4h.length; k++) {
    const want = base4h[k - 1].close, inside = base4h[k].close;
    for (let j = 0; j < parts; j++) {
      const got = refL[parts * k + j];
      if (!Number.isFinite(got)) continue;
      checkedN += 1;
      if (Math.abs(got - want) < 1e-6) matched += 1;
      // Reading the bar the chart is currently inside would be lookahead.
      if (Math.abs(got - inside) < 1e-9 && Math.abs(inside - want) > 1e-9) leaked += 1;
    }
  }
  check(checkedN > 0 && matched === checkedN, `${label}: 4H context is the last COMPLETED 4H bar (${matched}/${checkedN} bars)`);
  check(leaked === 0, `${label}: no bar reads the 4H bar it is currently inside — ${leaked} lookahead reads`);

  // §14: below 4H the reading is stale by construction, and the panel must be
  // able to say by how much rather than let a reader assume it refreshes.
  const age = fin(ser(ctx, 't_ctxAge'));
  const inRange = age.filter((v) => v >= 0 && v < 14_400_000).length;
  check(age.length > 0 && inRange === age.length,
    `${label}: context age is always inside one 4H period (${age.length} bars) — the panel can state how old the reading is`);
}

export async function timeframeChecks() {
  section('§19 / §28 TIMEFRAME — 4H context from a lower-timeframe chart, without repainting');

  const above = await run(rows.slice(-200), { source: BASE, tf: '240' }).then(() => true).catch(() => false);
  check(above, 'runs on a 4H chart');

  // The guard is a runtime.error, which the harness strips for the offline
  // runtime, so the PREDICATE is asserted instead: tfOK must be true at 4H and
  // the source must still carry the guard that acts on it.
  check(bser(await run(rows.slice(-100), { source: BASE }), 'tfOK').every((v) => v === 1), 'tfOK true on a 4H chart');
  check(/if not tfOK\n\s+runtime\.error\(/.test(RAW), 'the source still refuses to run above 4H');
  check(/chartSec <= 14400/.test(RAW), 'the timeframe predicate admits everything at or below 4H, not 4H alone');
  check(/5m, 15m, 1H and 4H/.test(RAW), 'the refusal message names the four intended timeframes');

  // §20: 5m, 15m and 1H, each served REAL sub-4H bars while
  // request.security(sym, "240") is served the original 4H bars. Without that
  // split the provider would hand the chart's own series back for the 4H request
  // and every check below would pass while testing nothing — a trap this suite
  // fell into once already.
  const base4h = rows.slice(-400);
  // The 4H chart is held to the same rule as the lower timeframes: it reads the
  // bar that has closed, not the one it is drawing. tests/context.test.mjs
  // compares the four charts field by field.
  const ref4 = ser(await run(base4h, { source: BASE, tf: '240' }), 't_refClose');
  const closed4 = base4h.slice(1).filter((r, k) => Math.abs(ref4[k + 1] - base4h[k].close) < 1e-6).length;
  check(closed4 === base4h.length - 1, `4H: the context is the last COMPLETED 4H bar on the 4H chart too (${closed4}/${base4h.length - 1} bars)`);
  await ltfCheck('1H', '60', 4, base4h);
  await ltfCheck('15m', '15', 16, base4h);
  // 48 sub-bars per 4H bar, so a shorter 4H window keeps the run affordable
  // while still crossing many context boundaries.
  await ltfCheck('5m', '5', 48, rows.slice(-120));

  // PREFIX INVARIANCE. Re-running on a shorter history must not change any value
  // on the bars both runs share. A repainting construct fails this.
  const long = await run(rows.slice(-600), { source: BASE });
  const short = await run(rows.slice(-600).slice(0, 500), { source: BASE });
  let drift = 0, comparedN = 0;
  for (const key of CTX_HOOKS) {
    const a = ser(long, key), b = ser(short, key);
    // Trailing bars of the shorter run are its own realtime edge; compare the
    // settled prefix, which is what "does not repaint" is a claim about.
    for (let i = 0; i < 480; i++) {
      if (!Number.isFinite(a[i]) && !Number.isFinite(b[i])) continue;
      comparedN += 1;
      if (!eq(a[i], b[i])) drift += 1;
    }
  }
  check(comparedN > 0 && drift === 0, `history-prefix invariance: ${comparedN} settled values unchanged by extending the chart`);
}

// ---------------------------------------------------------------------------
export async function independenceChecks() {
  section('§20 REFERENCE — context follows BTC, never the chart');

  const [onBtc, onAlt] = await Promise.all([
    run(rows.slice(-400), { source: BASE, chart: CHART }),
    run(rows.slice(-400), { source: BASE, chart: ALT }),
  ]);
  let diff = 0, comparedN = 0;
  for (const key of CTX_HOOKS) {
    const a = ser(onBtc, key), b = ser(onAlt, key);
    for (let i = 0; i < a.length; i++) {
      if (!Number.isFinite(a[i]) && !Number.isFinite(b[i])) continue;
      comparedN += 1;
      if (!eq(a[i], b[i])) diff += 1;
    }
  }
  check(comparedN > 0 && diff === 0, `every context reading identical on a ${ALT} chart (${comparedN} values) — the chart symbol cannot reach one`);

  // ...and the planner is the opposite: it MUST follow the chart, because the
  // plan is the one you are looking at.
  const plan = (s) => setBool(s, 'Enable trade plan', true);
  const [pBtc, pAlt] = await Promise.all([
    run(rows.slice(-400), { source: plan(BASE), chart: CHART }),
    run(rows.slice(-400), { source: plan(BASE), chart: ALT }),
  ]);
  const eBtc = fin(ser(pBtc, 't_entry')), eAlt = fin(ser(pAlt, 't_entry'));
  check(eBtc.length > 0 && eAlt.length > 0 && eBtc.at(-1) !== eAlt.at(-1),
    `live entry follows the chart, not the reference (${eBtc.at(-1)?.toFixed(1)} vs ${eAlt.at(-1)?.toFixed(1)})`);

  const t = readTable(await run(rows.slice(-400), { source: BASE, chart: ALT })).join('\n');
  check(/not BTC/i.test(t), 'a non-BTC chart is told so, rather than silently adapting');
}

// ---------------------------------------------------------------------------
export async function dataHonestyChecks() {
  section('DATA — a feed that cannot be trusted produces silence, not a number');

  // USD-notional open interest moves with price and cannot measure positioning.
  // Both detection paths get their own run.
  const byCurrency = await run(rows.slice(-300), { source: asMode(BASE, 'Detailed'), oiCurrency: 'USD' });
  const byMagnitude = await run(rows.slice(-300), { source: asMode(BASE, 'Detailed'), usdOI: true });
  for (const [name, ctx] of [['declared currency', byCurrency], ['implausible magnitude', byMagnitude]]) {
    const flagged = bser(ctx, 'oiNotional').some((v) => v === 1);
    const oiOK = bser(ctx, 'oiOK').every((v) => v !== 1);
    const chg = fin(ser(ctx, 't_oiChg24'));
    check(flagged && oiOK && chg.length === 0, `USD-denominated OI rejected via ${name} — no positioning reading is produced`);
  }
  const t = readTable(byCurrency).join('\n');
  check(/REJECTED/.test(t), 'the rejection is stated on the panel, not just internally');

  // An adapter that is enabled but never wired is MISCONFIGURED (status 1), and
  // must not produce a reading.
  const misc = await run(rows.slice(-300), { source: asMode(enable(extMaster(BASE), 'funding'), 'Detailed') });
  const dm = decode(misc);
  // Bar 0 has no closed 4H bar before it, so nothing has been sampled yet.
  check(dm.stat.fd[0] === 0 && dm.stat.fd.slice(1).every((v) => v === 1), 'an enabled but unwired adapter reports MISCONFIGURED on every bar that has a sample');
  check(fin(ser(misc, 't_fundRaw')).length === 0, '...and produces no funding reading');

  // A wired adapter that stops moving becomes LIKELY STALE and its reading is
  // withdrawn, rather than the last value standing as a live anomaly.
  const cut = 200;
  let stale = enable(extMaster(BASE), 'funding');
  stale = wire(stale, 'Aggregated funding rate', `extFunding = bar_index < ${cut} ? (close - ta.sma(close, 20)) / ta.sma(close, 20) * 0.05 : 0.00042`);
  const st = await run(rows.slice(-400), { source: asMode(stale, 'Detailed') });
  const ds = decode(st);
  const lateStat = ds.stat.fd.slice(cut + 12);
  check(lateStat.length > 0 && lateStat.every((v) => v === 2), 'a frozen adapter is marked LIKELY STALE once past its threshold');
  const lateRead = ser(st, 't_fundRaw').slice(cut + 12);
  check(fin(lateRead).length === 0, '...and its reading is withdrawn while stale');

  // Liquidation balance subtracts one feed from the other, so it is withheld
  // unless the user declares the two share a unit. Landing inside [-1,+1] proves
  // nothing: two unrelated scales also land there.
  let paired = enable(enable(extMaster(BASE), 'long-liquidation'), 'short-liquidation');
  paired = wire(paired, 'Long liquidations', 'extLiqL    = math.abs(close - close[1]) * volume');
  paired = wire(paired, 'Short liquidations', 'extLiqS    = math.abs(high - low) * volume * 0.7');
  const undeclared = await run(rows.slice(-300), { source: asMode(paired, 'Detailed') });
  check(fin(ser(undeclared, 't_liqBal')).length === 0, 'liquidation balance withheld until the shared unit is declared');
  const declared = await run(rows.slice(-300), {
    source: asMode(setBool(paired, '  Long and short liquidations share one source and unit', true), 'Detailed'),
  });
  const bal = fin(ser(declared, 't_liqBal'));
  check(bal.length > 0 && bal.every((v) => v >= -1 && v <= 1), `declared pairing produces a balance in [-1,+1] (${bal.length} bars)`);
}

// ---------------------------------------------------------------------------
export async function semanticChecks() {
  section('SEMANTICS — direction comes from the raw value, rarity from the percentile');

  const full = (s) => {
    let x = extMaster(setBool(s, '  Long and short liquidations share one source and unit', true));
    for (const l of ['long-liquidation', 'short-liquidation', 'funding', 'ETF flow']) x = enable(x, l);
    x = wire(x, 'Long liquidations', 'extLiqL    = math.abs(close - close[1]) * volume');
    x = wire(x, 'Short liquidations', 'extLiqS    = math.abs(high - low) * volume * 0.7');
    x = wire(x, 'Aggregated funding rate', 'extFunding = (close - ta.sma(close, 20)) / ta.sma(close, 20) * 0.05');
    x = wire(x, 'US spot BTC ETF net flow', 'extEtf     = (close - close[1]) * 100.0');
    return x;
  };
  const ctx = await run(rows, { source: asMode(full(BASE), 'Debug') });
  const d = decode(ctx);

  // The invariant that this whole design exists to enforce: a direction code is
  // the sign of its own raw measurement and of nothing else. A z-score may not
  // decide it.
  const INV = [
    ['oi24', 't_oiChg24'], ['oi4', 't_oiChg4'], ['pm', 't_premium'],
    ['fd', 't_fundRaw'], ['et', 't_etf5d'], ['lqB', 't_liqBal'],
  ];
  let bad = 0, tested = 0;
  for (const [key, hook] of INV) {
    const raw = ser(ctx, hook), dir = d.dir[key];
    for (let i = 0; i < raw.length; i++) {
      if (!Number.isFinite(raw[i]) || !Number.isFinite(dir[i])) continue;
      tested += 1;
      const want = raw[i] > 0 ? 1 : raw[i] < 0 ? -1 : 0;
      if (dir[i] !== want) bad += 1;
    }
  }
  check(tested > 0 && bad === 0, `direction code equals sign(raw value) on all ${tested} observations across ${INV.length} measures`);

  // Percentiles must be percentiles.
  let outOfRange = 0, pTested = 0;
  for (const hook of ['t_oiP4', 't_oiP24', 't_premP', 't_partP', 't_rvolSpotP', 't_rvolPerpP', 't_fundP', 't_etfP', 't_volPct']) {
    for (const v of fin(ser(ctx, hook))) { pTested += 1; if (v < 0 || v > 100) outOfRange += 1; }
  }
  check(pTested > 0 && outOfRange === 0, `all ${pTested} percentile observations lie in [0, 100]`);

  // A z-score is standardised: over a long sample its mean sits near zero and
  // its spread near one. This is a sanity check on validNorm's arithmetic, not a
  // distributional claim about the market.
  const z = fin(ser(ctx, 't_oiZ24'));
  const m = z.reduce((s, x) => s + x, 0) / z.length;
  const s2 = Math.sqrt(z.reduce((s, x) => s + (x - m) ** 2, 0) / z.length);
  check(Math.abs(m) < 0.35 && s2 > 0.6 && s2 < 1.6, `OI 24H z-score is standardised (mean ${m.toFixed(3)}, sd ${s2.toFixed(3)}, n=${z.length})`);

  // The ladder is a Schmitt trigger: entering costs more than staying. Its
  // levels must never exceed 2 and must be consistent with |z| at the extremes.
  let ladderBad = 0;
  const lz = ser(ctx, 't_oiZ24s'), ll = d.lvl.oi24;
  for (let i = 0; i < lz.length; i++) {
    if (!Number.isFinite(lz[i]) || !Number.isFinite(ll[i])) continue;
    if (ll[i] > 2) ladderBad += 1;
    if (Math.abs(lz[i]) < 0.6 && ll[i] !== 0) ladderBad += 1;      // below the exit, must be off
    if (Math.abs(lz[i]) >= 2.0 && ll[i] === 0) ladderBad += 1;      // at the extreme entry, must be on
  }
  check(ladderBad === 0, 'the OI ladder never exceeds level 2, is off below its exit and on at its extreme entry');

  // The trend state's sign is its raw deviation's sign by construction.
  const td = ser(ctx, 't_trendDist'), tst = ser(ctx, 't_trSt');
  let trBad = 0, trN = 0;
  for (let i = 0; i < td.length; i++) {
    if (!Number.isFinite(td[i]) || !Number.isFinite(tst[i]) || tst[i] === 0) continue;
    trN += 1;
    if (Math.sign(td[i]) !== Math.sign(tst[i])) trBad += 1;
  }
  check(trN > 0 && trBad === 0, `engaged trend state always agrees in sign with its raw ATR distance (${trN} bars)`);
}

// The panel's last row in every mode.
const STATEMENT = 'NO VALIDATED ENTRY SIGNAL · you choose direction and stop';

// ---------------------------------------------------------------------------
export async function panelChecks() {
  section('§13–§16 / §22–§25 THE PANEL — what a user is allowed to be shown');

  const decision = readTable(await run(rows, { source: BASE }));
  const text = decision.join('\n');

  // §22: the default panel carries no research vocabulary at all.
  const FORBIDDEN = ['σ', 'z-score', 'percentile', 'p-value', 'DSR', 'beta', 'sigma',
    'OFI', 'microprice', 'depth imbalance', 'pressure', 'sample', 'confidence', '%ile'];
  const leaked = FORBIDDEN.filter((w) => text.toLowerCase().includes(w.toLowerCase()));
  check(leaked.length === 0, `Decision view carries no research vocabulary (${leaked.join(', ') || 'clean'})`);
  check(!/\dp\b/.test(text), 'Decision view prints no percentile ranks');

  // §13: three context lines, each with its word AND a plain number beside it.
  for (const row of ['BTC TRADING ASSISTANT', 'MARKET', 'VOLATILITY', 'POSITIONING']) {
    check(text.includes(row), `Decision view always shows ${row}`);
  }
  check(/4H CONTEXT/.test(text), '§14: the panel states that the context is 4H');
  check(/closed (at this bar's open|\d)/.test(text), '§14: ...and how old that reading is, rather than implying it refreshes every bar');
  check(/ATR \d/.test(text), '§13: VOLATILITY carries a plain ATR percentage, not a rank');

  // §13: WATCH is absent when there is nothing unusual, rather than spending a
  // row to say "no unusual market condition".
  check(!/No unusual market condition/.test(text), '§13: a quiet market spends no row saying it is quiet');

  // §15: the disclaimer changed FORM, not meaning. The old full-width
  // AUTOMATIC SIGNAL / NONE VALIDATED row is gone; the footer replaces it.
  check(decision.at(-1) === STATEMENT, '§15: the last row states that there is no validated entry signal and that you choose');
  check(!/AUTOMATIC SIGNAL/.test(text), '§15: ...and no longer spends a headline row restating it');
  check(/SET A PLAN/.test(text), 'with no plan, the panel says how to make one');

  // THE RULE THAT MATTERS MOST, and §15's replacement assertion: the Decision UI
  // never outputs an automatic long/short entry recommendation. LONG and SHORT
  // may appear ONLY as the echo of a direction the user typed in themselves.
  check(!/\bLONG\b|\bSHORT\b|\bBUY\b|\bSELL\b/.test(text),
    'with no plan entered, the Decision UI outputs no automatic long/short entry recommendation');
  const IMPERATIVES = ['buy ', 'sell ', 'go long', 'go short', 'enter long', 'enter short', 'take profit', 'signal:'];
  const imp = IMPERATIVES.filter((w) => text.toLowerCase().includes(w));
  check(imp.length === 0, `Decision view issues no entry instruction (${imp.join(', ') || 'none'})`);
  check(decision.length <= 20, `Decision view is ${decision.length} rows — readable at a glance`);

  // §16: DYNAMIC HIERARCHY. With a plan on, the plan leads and the market
  // compresses to one line.
  const planned = plan({ entry: ENTRY, stop: STOP });
  const withPlan = readTable(await run(rows, { source: planned }));
  const wp = withPlan.join('\n');
  check(/\bLONG\b/.test(wp), 'a direction appears only once the user has entered one');
  check(/^LONG · PLANNING/.test(withPlan.filter((l) => !/^DATA ISSUE/.test(l))[0]), '§16: with a plan on, the PLAN is the first thing on the panel after any warning');
  check(withPlan.filter((l) => /^MARKET \|/.test(l)).length === 1 && /MARKET \|[^\n]*4H · /.test(wp) && !/VOLATILITY|POSITIONING/.test(wp), '§16: ...and the market context compresses to a single line');
  for (const row of ['ENTRY', 'STOP', 'TARGET', 'SIZE', 'LOSS AT STOP', 'COST / BREAKEVEN', 'PRICE→ENTRY']) {
    check(wp.includes(row), `Planning view shows ${row}`);
  }
  // SIZE leads with the quantity, which is what goes in the order ticket, and has
  // the money beside it. LOSS AT STOP says what the number actually is — an
  // estimate at the stop's price, not a maximum.
  check(/^SIZE \| [\d.]+ BTC \| \$\d+/m.test(wp) && !/^RISK/m.test(wp), 'Decision says SIZE, as a quantity with its value beside it, and LOSS AT STOP, not RISK');
  check(!/ATR \d/.test(wp.split('MARKET')[0].split('STOP')[1] ?? ''), 'the Decision stop row carries a percentage, not an ATR multiple');
  check(withPlan.at(-1) === STATEMENT, 'the disclaimer survives an entered plan');
  const leaked2 = FORBIDDEN.filter((w) => wp.toLowerCase().includes(w.toLowerCase()));
  check(leaked2.length === 0, `Planning view carries no research vocabulary either (${leaked2.join(', ') || 'clean'})`);

  // §11: ACTIVE swaps the planning row for live tracking.
  const act = readTable(await run(rows, { source: setBool(planned, 'Position opened', true) })).join('\n');
  for (const [what, re] of [['live R', /NET P&L \| [^|]*\| gross [+-][\d.]+R/], ['net P&L', /NET P&L \| [+-]\$/], ['distance to the stop', /STOP \| [^|]*\| [\d.]+R away/], ['distance to the target', /TARGET \| [^|]*\| ([\d.]+R to go|REACHED)/]]) {
    check(re.test(act), `Active view shows ${what}`);
  }
  check(!/PRICE→ENTRY/.test(act), 'Active view drops PRICE→ENTRY — the entry is already taken');

  // §23: exactly three modes, and the mode is presentation only.
  const modes = RAW.match(/options = \["Decision", "Detailed", "Debug"\]/);
  check(modes !== null, 'exactly three display modes exist');
  check(/options = \["Compact", "Normal", "Large"\]/.test(RAW), '§19: three panel sizes exist');
  // The right-hand side of a TradingView chart belongs to the price scale: the
  // current-price label draws straight across a panel placed there, which is
  // what a real screenshot showed. Nothing offline can see that, so what is
  // asserted is the default that avoids it.
  const posDefault = (RAW.match(/input\.string\("([^"]+)", "Position"/) ?? [])[1];
  check(posDefault === 'Middle right', `the dashboard defaults to ${posDefault}`);
  check(!/^Top /.test(posDefault), '...not either top corner, where the symbol and OHLC header draws over it');
  check(/tblPos == "Middle right"/.test(RAW) || /position\.middle_right/.test(RAW), 'and the default maps to a real Pine position constant');
  const [dec, det, dbg] = await Promise.all([
    run(rows, { source: BASE }),
    run(rows, { source: asMode(BASE, 'Detailed') }),
    run(rows, { source: asMode(BASE, 'Debug') }),
  ]);
  let modeDrift = 0, modeN = 0;
  const ALL_HOOKS = [...CTX_HOOKS, 't_anomCount', 't_evPush', 't_trSt', 't_oi24St', 't_dirPack', 't_lvlPack', 't_statPack'];
  for (const key of ALL_HOOKS) {
    const a = ser(dec, key), b = ser(det, key), c = ser(dbg, key);
    for (let i = 0; i < a.length; i++) { modeN += 1; if (!eq(a[i], b[i]) || !eq(a[i], c[i])) modeDrift += 1; }
  }
  check(modeDrift === 0, `display mode changes no measurement (${modeN} values identical across all three modes)`);

  // Panel size is presentation too — same rows, different text size.
  const large = readTable(await run(rows, { source: setStr(BASE, 'Panel size', 'Large') }));
  const compact = readTable(await run(rows, { source: setStr(BASE, 'Panel size', 'Compact') }));
  check(large.length === decision.length && compact.length === decision.length,
    `panel size changes no content (${compact.length} / ${decision.length} / ${large.length} rows)`);

  const dbgText = readTable(dbg).join('\n');
  check(/DEBUG/.test(dbgText) && /Context clock/.test(dbgText), 'Debug mode exposes the context clock and internals');
  check(!/DEBUG/.test(text), '...and Decision does not');

  // §24: defaults.
  check(/showMa    = input\.bool\(false/.test(RAW), 'daily 200MA plot is off by default');
  check(/planOn = input\.bool\(false/.test(RAW), 'the trade plan is off by default');
  check(/extOn      = input\.bool\(false/.test(RAW), 'external context is off by default');
  check(/alertsOn = input\.bool\(false/.test(RAW), 'plan alerts are off by default');
  check(!RAW.includes('"Include costs in position sizing"') && /qtyRaw = planOK \? riskBudget \/ lossPerUnit : na/.test(RAW), 'costs are INCLUDED in sizing, with no switch to take them out');
  for (const a of ['funding', 'ETF flow', 'long-liquidation', 'short-liquidation']) {
    const src = enable(BASE, a);
    check(src !== BASE, `${a} adapter is off by default`);
  }
  // §25: zero configuration to see market context.
  check(fin(ser(dec, 't_refClose')).length > 0, '§25: market context populates with nothing configured');

  // §29: the table must never overflow. Worst case is Debug with every adapter
  // live, the anomaly list at its ceiling and a full plan.
  let worst = extMaster(setBool(BASE, '  Long and short liquidations share one source and unit', true));
  for (const l of ['long-liquidation', 'short-liquidation', 'funding', 'ETF flow']) worst = enable(worst, l);
  worst = wire(worst, 'Long liquidations', 'extLiqL    = math.abs(close - close[1]) * volume');
  worst = wire(worst, 'Short liquidations', 'extLiqS    = math.abs(high - low) * volume * 0.7');
  worst = wire(worst, 'Aggregated funding rate', 'extFunding = (close - ta.sma(close, 20)) / ta.sma(close, 20) * 0.05');
  worst = wire(worst, 'US spot BTC ETF net flow', 'extEtf     = (close - close[1]) * 100.0');
  worst = setConst(worst, 'MAX_ANOM', 9);
  worst = setBool(worst, 'Enable trade plan', true);
  const worstCtx = await run(rows, { source: asMode(worst, 'Debug') });
  const used = fin(ser(worstCtx, 't_rowsUsed'));
  const maxUsed = Math.max(...used);
  check(maxUsed <= 76, `worst-case panel uses ${maxUsed} of 76 declared table rows`);
}

// ---------------------------------------------------------------------------
// §9 / §19: the palette is derived from the chart background, so one script is
// legible on both themes without a dozen colour inputs. What is asserted here is
// the DERIVATION, not the aesthetics: light and dark must not produce the same
// colours, and neither must produce an invisible one.
export async function paletteChecks() {
  section('§9 / §19 PALETTE — one script, two themes');

  check(/color\.r\(chart\.bg_color\)/.test(RAW) && /color\.g\(chart\.bg_color\)/.test(RAW),
    'the palette reads the chart background rather than assuming one');
  check(/0\.299 \* .*0\.587 \* .*0\.114/.test(RAW), 'brightness is Rec. 601 luma, not a channel average');
  check(/isDark = bgLum < 0\.5/.test(RAW), 'a single threshold decides the theme, so no colour can disagree with another');
  check(/cText   = chart\.fg_color/.test(RAW), 'panel text is the chart foreground, so it is legible on either theme');
  const colourInputs = (RAW.match(/input\.color\(/g) ?? []).length;
  check(colourInputs === 0, `${colourInputs} colour inputs — the theme is adaptive, not a settings chore`);

  // Every palette entry must exist on both sides of the branch, or one theme
  // silently inherits the other's colour.
  const pal = RAW.match(/^c\w+\s*= isDark \? #[0-9A-Fa-f]{6} : #[0-9A-Fa-f]{6}$/gm) ?? [];
  check(pal.length >= 5, `${pal.length} palette entries define both a dark and a light value`);
}

// ---------------------------------------------------------------------------
// §21 / §24: the plan is arithmetic on real prices, and it refuses rather than
// produce a confident number from an instrument or a chart it cannot size on.
export async function instrumentChecks() {
  section('§21 / §24 INSTRUMENT AND CHART — refuse rather than be confidently wrong');

  // A non-standard chart type plots synthetic prices. Sizing a real position
  // from a live entry there would turn an imaginary price into a real quantity.
  const ha = await run(rows.slice(-200), { source: chartStandard(plan({}), 'false') });
  check(bser(ha, 'stdChart').every((v) => v === 0), 'a non-standard chart type is detected');
  check(bser(ha, 'planFatal').some((v) => v === 1), '...and a live entry on it blocks the plan');
  check(fin(ser(ha, 't_qty')).length === 0, '...and produces no size at all');
  const haText = readTable(ha).join('\n');
  check(/Non-standard chart type/.test(haText), '...and the panel says which problem it is and what to do');

  // ...but a MANUAL entry on the same chart is a real price the user typed, so
  // it is allowed, and market context is unaffected either way.
  const haManual = await run(rows.slice(-200), { source: chartStandard(plan({ entry: ENTRY, stop: STOP }), 'false') });
  check(fin(ser(haManual, 't_qty')).length > 0, 'a manual entry on a non-standard chart is allowed — the price is real');
  check(fin(ser(haManual, 't_refClose')).length > 0, 'market context is unaffected: it comes from the reference symbol, not the chart');

  // Inverse / coin-margined futures are convex in price and this arithmetic is
  // linear. Refuse rather than produce a plausible wrong quantity.
  const inv = await run(rows.slice(-200), { source: symOverride(plan({ entry: ENTRY, stop: STOP }), 'pointVal', '100.0') });
  check(bser(inv, 'linearOK').every((v) => v === 0), 'a non-linear instrument is detected from its point value');
  check(fin(ser(inv, 't_qty')).length === 0, '...and the plan refuses rather than size it');
  check(/Non-linear instrument/.test(readTable(inv).join('\n')), '...and says so in plain words');

  // A runtime that reports no point value must NOT be read as a rejection: a
  // false refusal on a correct chart is worse than the warning it replaces.
  const unknown = await run(rows.slice(-200), { source: symOverride(plan({ entry: ENTRY, stop: STOP }), 'pointVal', 'float(na)') });
  check(fin(ser(unknown, 't_qty')).length > 0, 'an instrument that reports no point value is allowed through, not rejected');

  // ACTIVE needs the price you actually filled at. In v1.1 that was a BLOCK on
  // an impossible-to-avoid configuration (Stage = Active while Entry = Current
  // price); the control that produced it is gone, and opening the position now
  // switches the entry to the fill field. What remains is the incomplete state:
  // position opened, fill not yet entered.
  const noFill = await run(rows.slice(-200), { source: plan({ stop: STOP, posOpen: true }) });
  check(bser(noFill, 'needFill').every((v) => v === 1), 'a position opened with no fill price is an incomplete plan');
  check(bser(noFill, 'planOK').every((v) => v !== 1), '...and nothing downstream is computed from a fill that does not exist');
  check(fin(ser(noFill, 't_liveR')).length === 0, '...so no fake live R is printed');
  check(/SET ACTUAL FILL PRICE/.test(readTable(noFill).join('\n')), '...and the panel names the one thing to do');
  const pinnedActive = await run(rows.slice(-200), { source: plan({ entry: ENTRY, stop: STOP, stage: 'Active' }) });
  check(fin(ser(pinnedActive, 't_qty')).length > 0, 'ACTIVE with an actual fill price works');

  // §24: a size below the exchange minimum is not a small position, it is not a
  // position.
  const tiny = await run(rows.slice(-200), { source: symOverride(plan({ entry: ENTRY, stop: STOP, eq: 10, risk: 0.05 }), 'minQty', '0.001') });
  check(bser(tiny, 'qtyTooSmall').some((v) => v === 1), 'a size below the instrument minimum is flagged');
  check(/BELOW MINIMUM ORDER/.test(readTable(tiny).join('\n')), '...and named on the panel');

  // §24: printed and drawn levels sit on the instrument's tick grid.
  check(/mtick = syminfo\.mintick/.test(RAW) && /math\.floor\(p \/ mtick \* \(1 \+ TICK_REL\) \+ 0\.5 \+ 1e-9\) \* mtick/.test(RAW),
    'levels are rounded to the instrument tick, written out so it is observable offline');
}

// ---------------------------------------------------------------------------
// §5 / §6 / §7 / §8 THE PLAN ARITHMETIC.
//
// Cost-aware sizing is NEW in v1.1, so it cannot be checked against a baseline
// that never had it. It is checked against INDEPENDENT GROUND TRUTH instead:
// every quantity is recomputed here in JavaScript, from the brief's formulas,
// and compared with what the Pine produced. Recomputing is the point — a test
// that read the same expression back out of the script would only prove the
// script is consistent with itself.
function truth(o, entryLive, atr) {
  const isLong = (o.dir ?? 'Long') === 'Long';
  const s = isLong ? 1 : -1;
  const e = (o.entryBp ?? 5) / 10000;
  const x = (o.exitBp ?? 5) / 10000;
  const entry = (o.entry ?? 0) > 0 ? o.entry : entryLive;
  const stop = (o.stop ?? 0) > 0 ? o.stop : entry - s * (o.atrMult ?? 1.5) * atr;
  const dist = Math.abs(entry - stop);
  const costEntryU = entry * e;
  const costStopU = stop * x;
  const lossPerUnit = dist + costEntryU + costStopU;
  const riskPerUnit = lossPerUnit;
  const eq = o.eq ?? 10000;
  const budget = o.riskCash != null ? o.riskCash : eq * (o.risk ?? 1) / 100;
  const qtyRaw = budget / riskPerUnit;
  const qtyCap = (o.lev ?? 100) * eq / entry;
  const qty = Math.min(qtyRaw, qtyCap);
  const target = (o.target ?? 0) > 0 ? o.target : entry + s * (o.tgtR ?? 2) * dist;
  const grossR = Math.abs(target - entry) / dist;
  const netR = grossR - (costEntryU + target * x) / dist;
  return {
    entry, stop, dist, riskPerUnit, qty, budget,
    actRisk: qty * lossPerUnit,
    costStop: qty * (costEntryU + costStopU),
    costLoadR: (costEntryU + costStopU) / dist,
    bePx: isLong ? entry * (1 + e) / (1 - x) : entry * (1 - e) / (1 + x),
    r1: entry + s * dist, r2: entry + s * 2 * dist, r3: entry + s * 3 * dist,
    target, grossR, netR,
    capped: qtyRaw > qtyCap,
  };
}

export async function plannerChecks() {
  section('§5–§8 THE PLAN — cost-aware arithmetic against independent ground truth');

  const sample = rows.slice(-300);
  const rel = (a, b) => Math.abs(a - b) / Math.max(1e-9, Math.abs(b));
  const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && rel(a, b) < 1e-9;

  // The grid the brief asks for: long and short, manual and ATR stop, manual and
  // live entry, percent and fixed-cash risk, costs on and off, cap binding and
  // not, manual and R-multiple target.
  const CASES = [
    { why: 'long · manual stop · costs on',            entry: ENTRY, stop: STOP, eq: 25000, risk: 2 },
    { why: 'short · manual stop · costs on',           dir: 'Short', entry: ENTRY, stop: ENTRY + DIST, eq: 25000, risk: 2 },
    { why: 'long · both rates 0: v1.0 size',           entry: ENTRY, stop: STOP, eq: 25000, risk: 2, entryBp: 0, exitBp: 0 },
    { why: 'short · both rates 0',                     dir: 'Short', entry: ENTRY, stop: ENTRY + DIST, eq: 25000, risk: 2, entryBp: 0, exitBp: 0 },
    { why: 'long · ATR stop · live entry',             eq: 25000, risk: 1 },
    { why: 'short · ATR stop · live entry',            dir: 'Short', eq: 25000, risk: 1 },
    { why: 'fixed cash risk instead of percent',       entry: ENTRY, stop: STOP, riskCash: 750, eq: 25000 },
    { why: 'exposure cap binds',                       entry: ENTRY, stop: ENTRY - 50, eq: 100000, risk: 5, lev: 1 },
    { why: 'manual target',                            entry: ENTRY, stop: STOP, target: TARGET, eq: 25000, risk: 2 },
    { why: 'asymmetric costs (2 bp in, 12 bp out)',    entry: ENTRY, stop: STOP, eq: 25000, risk: 2, entryBp: 2, exitBp: 12 },
  ];

  for (const c of CASES) {
    const ctx = await run(sample, { source: plan(c) });
    const i = sample.length - 1;
    const g = (k) => ser(ctx, k)[i];
    const t = truth(c, sample[i].close, g('t_patr'));
    const FIELDS = [
      ['t_entry', t.entry], ['t_stop', t.stop], ['t_riskPerUnit', t.riskPerUnit], ['t_qty', t.qty],
      ['t_riskBudget', t.budget], ['t_actRisk', t.actRisk], ['t_costStop', t.costStop],
      ['t_costLoadR', t.costLoadR], ['t_bePx', t.bePx], ['t_target', t.target],
      ['t_tgtGrossR', t.grossR], ['t_tgtNetR', t.netR],
    ];
    const wrong = FIELDS.filter(([k, want]) => !near(g(k), want));
    check(wrong.length === 0, `${c.why} — ${FIELDS.length} quantities match independent arithmetic${wrong.length ? ': ' + wrong.map(([k, w]) => `${k} got ${g(k)} want ${w}`).join('; ') : ''}`);
    check(eq(bser(ctx, 'capped')[i], t.capped ? 1 : 0), `${c.why} — cap state agrees`);
  }

  // §5: the promise. With costs on, being stopped out costs what you said you
  // would risk — the stop loss AND the round trip, not the stop loss alone.
  const withCost = await run(sample, { source: plan({ entry: ENTRY, stop: STOP, eq: 25000, risk: 2 }) });
  const noCost = await run(sample, { source: plan({ entry: ENTRY, stop: STOP, eq: 25000, risk: 2, entryBp: 0, exitBp: 0 }) });
  const qc = fin(ser(withCost, 't_qty')).at(-1), qn = fin(ser(noCost, 't_qty')).at(-1);
  check(qc < qn, `including costs makes the position SMALLER (${qc.toFixed(6)} vs ${qn.toFixed(6)}), which is the whole point`);
  const realisedLoss = qc * (DIST + ENTRY * 0.0005 + STOP * 0.0005);
  check(Math.abs(realisedLoss - 500) < 1e-6, `total loss at the stop equals the 500 budgeted (${realisedLoss.toFixed(6)})`);
  const naiveLoss = qn * (DIST + ENTRY * 0.0005 + STOP * 0.0005);
  check(naiveLoss > 500, `...whereas sizing without costs would have lost ${naiveLoss.toFixed(2)} against the same 500 budget`);
  check(near(fin(ser(noCost, 't_riskPerUnit')).at(-1), DIST), 'with both rates at 0, risk per unit IS the gross stop distance — v1.0 behaviour exactly');

  // §7: break-even is where the position has paid for itself, verified by
  // simulating the exit rather than by re-reading the formula.
  const be = fin(ser(withCost, 't_bePx')).at(-1);
  const pnlAtBe = qc * (be - ENTRY) - qc * ENTRY * 0.0005 - qc * be * 0.0005;
  check(Math.abs(pnlAtBe) < 1e-6, `exiting at break-even nets exactly zero (${pnlAtBe.toExponential(2)})`);
  const beShort = fin(ser(await run(sample, { source: plan({ dir: 'Short', entry: ENTRY, stop: ENTRY + DIST, eq: 25000, risk: 2 }) }), 't_bePx')).at(-1);
  check(beShort < ENTRY && be > ENTRY, `break-even sits beyond entry in the direction of the trade (long ${be.toFixed(2)}, short ${beShort.toFixed(2)})`);

  // §8: net R at the target, verified the same way.
  const tg = await run(sample, { source: plan({ entry: ENTRY, stop: STOP, target: TARGET, eq: 25000, risk: 2 }) });
  const q = fin(ser(tg, 't_qty')).at(-1);
  const netR = fin(ser(tg, 't_tgtNetR')).at(-1), grossR = fin(ser(tg, 't_tgtGrossR')).at(-1);
  const netMoney = q * (TARGET - ENTRY) - q * ENTRY * 0.0005 - q * TARGET * 0.0005;
  check(Math.abs(netR - netMoney / (q * DIST)) < 1e-9, `net R equals simulated net money divided by one R (${netR.toFixed(4)})`);
  check(grossR > netR, `costs make the target worth less than its gross R (${grossR.toFixed(2)} gross, ${netR.toFixed(2)} net) — the panel does not pretend otherwise`);
  check(Math.abs(grossR - 2.5) < 1e-9, `a target 2.5 stop distances from entry (${TARGET} on a ${DIST} stop) is exactly 2.5R gross`);

  // ONE DEFINITION OF R. Distance-to-stop must sit exactly one R beyond live R —
  // the DIFFERENCE is 1.00 on every bar, not the sum —
  // which is only true if both use the same unit.
  const liveCtx = await run(sample, { source: plan({ entry: ENTRY, stop: STOP, eq: 25000, risk: 2, stage: 'Active' }) });
  const lr = ser(liveCtx, 't_liveR'), ts = ser(liveCtx, 't_toStopR');
  let rBad = 0, rN = 0;
  for (let i = 0; i < lr.length; i++) {
    if (!Number.isFinite(lr[i]) || !Number.isFinite(ts[i])) continue;
    rN += 1;
    // STOP sits below every bar of the dataset, so the position is never
    // through its stop here and the identity is the plain one: liveR + 1.
    if (Math.abs((lr[i] + 1) - ts[i]) > 1e-9) rBad += 1;
  }
  check(rN > 0 && rBad === 0, `live R and distance-to-stop use one definition of R on all ${rN} bars`);

  // ...AND THROUGH THE STOP. The same plan with the stop moved into the range
  // the market trades through: on the bars that close beyond it the position is
  // past its invalidation, and the signed distance left to the stop is NEGATIVE
  // (liveR + 1 < 0). main.pine used to take math.abs() of it, so the panel
  // printed a positive "TO STOP" that read as room still left. This was carried
  // as a known issue until the product was fixed; it is now a plain check.
  const lows = sample.map((r) => r.close).sort((a, b) => a - b);
  const breachStop = Math.round(lows[Math.floor(lows.length / 4)]);       // a quarter of the closes are below it
  const breachEntry = Math.ceil(Math.max(...sample.map((r) => r.high))) + DIST;
  const brCtx = await run(sample, { source: plan({ entry: breachEntry, stop: breachStop, eq: 25000, risk: 2, stage: 'Active' }) });
  const bl = ser(brCtx, 't_liveR'), bt = ser(brCtx, 't_toStopR');
  const through = sample.map((r, k) => k).filter((k) => Number.isFinite(bl[k]) && Number.isFinite(bt[k]) && sample[k].close < breachStop);
  check(through.length > 0, `the scenario is real: ${through.length} of ${sample.length} bars close through a long stop at ${breachStop}`);
  check(through.every((k) => bl[k] < -1), '...and on every one of them live R is worse than -1R, as it should be');
  check(through.every((k) => bt[k] < 0 && Math.abs((bl[k] + 1) - bt[k]) < 1e-9),
    'through the stop, distance-to-stop is signed (liveR + 1 < 0), so it cannot read as room left');

  // §11: live P&L, gross and net, against simulation.
  const i = sample.length - 1, px = sample[i].close;
  const qL = ser(liveCtx, 't_qty')[i];
  check(near(ser(liveCtx, 't_pnlGross')[i], qL * (px - ENTRY)), 'unrealised gross P&L is quantity times the move');
  check(near(ser(liveCtx, 't_pnlNet')[i], qL * (px - ENTRY) - qL * (ENTRY * 0.0005 + px * 0.0005)),
    'estimated net P&L subtracts the round trip at the CURRENT price, not at the stop');

  // A stop or target on the wrong side is voided, never silently flipped.
  const v1 = await run(sample, { source: plan({ dir: 'Long', entry: ENTRY, stop: ENTRY + DIST / 2 }) });
  check(bser(v1, 'planOK').every((v) => v !== 1), 'a long with its stop above entry is voided, not flipped');
  const v2 = await run(sample, { source: plan({ dir: 'Short', entry: ENTRY, stop: ENTRY - DIST / 2 }) });
  check(bser(v2, 'planOK').every((v) => v !== 1), 'a short with its stop below entry is voided, not flipped');
  check(fin(ser(v1, 't_qty')).length === 0, 'a voided plan produces no size at all');
  const v3 = await run(sample, { source: plan({ dir: 'Long', entry: ENTRY, stop: STOP, target: ENTRY - DIST / 2 }) });
  check(fin(ser(v3, 't_tgtGrossR')).length === 0, 'a target on the wrong side is withheld, not flipped');
  check(fin(ser(v3, 't_qty')).length > 0, '...while the rest of the plan still sizes — a bad target is not a bad stop');

  // §24: tick rounding, exercised by substituting a tick the offline runtime
  // does not supply.
  const tick = await run(sample.slice(-60), { source: symOverride(plan({ entry: ENTRY + 0.37, stop: STOP + 0.11 }), 'mtick', '0.5') });
  const tbl = readTable(tick).join('\n');
  check(tbl.includes(`${ENTRY}.50`) && tbl.includes(`${STOP}.00`), `levels are snapped to a 0.5 tick before they are printed`);
}

// ---------------------------------------------------------------------------
// §12 PLAN ALERTS. Observed through the fired/suppressed counters rather than
// through the runtime's alert plumbing, because what needs proving is the
// DUPLICATE GUARD, and a counter is a direct measurement of it.
const planCfg = (o) => plan(o);
export async function alertChecks() {
  section('§12 PLAN ALERTS — fire once per level, and only for the current stage');

  const sample = rows.slice(-400);
  // A level in the middle of the sample's range, so it is crossed many times.
  const mid = (Math.min(...sample.map((r) => r.low)) + Math.max(...sample.map((r) => r.high))) / 2;
  const lvl = Math.round(mid);
  const base = { entry: lvl, stop: lvl * 0.98, eq: 25000, risk: 1 };
  // Alerts exist on realtime bars only, and history changes no alert state —
  // tests/plan.test.mjs covers that boundary. Here every bar of the sample is
  // declared realtime, so the once-per-level behaviour can be watched over
  // hundreds of bars.
  const plan = (o) => rewrite(planCfg(o), /^alRT(\s+)= barstate\.isrealtime$/m, 'alRT$1= true', 'alRT');

  const off = await run(sample, { source: plan({ ...base }) });
  check(ser(off, 't_alFire').at(-1) === 0, 'with plan alerts off, nothing fires');

  const on = await run(sample, { source: plan({ ...base, alerts: true }) });
  const fired = ser(on, 't_alFire').at(-1), sup = ser(on, 't_alSup').at(-1);
  check(fired >= 1, `PLANNING fires on the entry touch (${fired} fired)`);
  check(fired === 1, 'exactly once — the level did not move, so re-touching it is a duplicate');
  check(sup > 0, `and every later touch of the same unmoved level is suppressed (${sup} suppressed)`);

  // ACTIVE watches the exits instead. Firing entry alerts on a position you are
  // already in would be noise; firing stop alerts on a trade you have not
  // entered would be a lie.
  const act = await run(sample, { source: plan({ ...base, alerts: true, stage: 'Active' }) });
  check(ser(act, 't_alFire').at(-1) >= 1, 'ACTIVE fires on stop or target touches');

  // The R ladder is opt-in, because three more levels is three times the noise.
  const withR = await run(sample, { source: plan({ ...base, alerts: true, stage: 'Active', alertR: true }) });
  check(ser(withR, 't_alFire').at(-1) >= ser(act, 't_alFire').at(-1),
    `opting into 1R/2R/3R can only add alerts (${ser(act, 't_alFire').at(-1)} → ${ser(withR, 't_alFire').at(-1)})`);

  // MESSAGES, AS DELIVERED — not as spelled in the source.
  // The offline runtime drops every alert except on the last bar unless the
  // alert mode is overridden, which is why a suite can assert "the string exists
  // in main.pine" and prove nothing about what a user would actually receive.
  // These read the emitted messages instead.
  const cap = await run(sample, { source: plan({ ...base, alerts: true }), alertMode: 'historical' });
  const planMsgs = (cap.alerts ?? []).map((a) => a.message).filter((m) => m.startsWith('BTC Trading Assistant · '));
  check(planMsgs.length > 0, `plan alerts are actually delivered, not merely spelled (${planMsgs.length} captured)`);
  const first = planMsgs[0] ?? '';
  check(/^BTC Trading Assistant · PLANNING · LONG · Entry crossed at [\d,.]+/.test(first),
    `the delivered message names product, stage, direction, level and price — "${first}"`);

  const capActive = await run(sample, { source: plan({ ...base, alerts: true, stage: 'Active' }), alertMode: 'historical' });
  const activeMsgs = (capActive.alerts ?? []).map((a) => a.message).filter((m) => m.startsWith('BTC Trading Assistant · '));
  check(activeMsgs.some((m) => m.includes('ACTIVE ·')), 'ACTIVE messages say ACTIVE, so an alert cannot be read as the wrong stage');
  check(!activeMsgs.some((m) => m.includes('Entry crossed')), 'ACTIVE never delivers an entry alert for a position already taken');
  check(!planMsgs.some((m) => m.includes('Stop crossed')), '...and PLANNING never delivers a stop alert for a trade not yet entered');
  const ladderMsgs = activeMsgs.concat((await run(sample, { source: plan({ ...base, alerts: true, stage: 'Active', alertR: true }), alertMode: 'historical' })).alerts?.map((a) => a.message) ?? []);
  check(ladderMsgs.some((m) => /(Stop|Target|1R|2R|3R) crossed at/.test(m)), 'exit alerts name which level was touched');
  check(/^alEval\s+= alRT and \(alIntrabar or barstate\.isconfirmed\)$/m.test(RAW),
    'by default a level is judged on the confirmed bar; judging the forming bar is an explicit choice');

  // The 4H context alerts keep v1.0's timing; one call now lists every event of the bar.
  check(/alert\(array\.join\(barAll, " \+ "\), alert\.freq_once_per_bar_close\)/.test(RAW), 'the confirmed 4H context alerts are still sent at the bar close');
}

// ---------------------------------------------------------------------------
// §23 DRAWING LIFECYCLE. The failure this guards against does not show up as a
// wrong number: the script quietly reaches max_lines_count, Pine drops the
// OLDEST objects, and the plan the user is looking at disappears while the
// chart fills with stale ones. What proves it cannot happen is structural — an
// allocation that only runs when the handle is na.
export async function drawingChecks() {
  section('§23 DRAWINGS — created once, moved thereafter');

  const news = (RAW.match(/line\.new\(/g) ?? []).length;
  const boxNews = (RAW.match(/box\.new\(/g) ?? []).length;
  check(news === 1, `exactly ${news} line.new() call site in the whole script`);
  check(boxNews === 1, `exactly ${boxNews} box.new() call site in the whole script`);
  check(/if na\(l\)\n\s+l := line\.new\(/.test(RAW), 'a line is allocated only when its handle is still na');
  check(/if na\(b\)\n\s+b := box\.new\(/.test(RAW), 'a box is allocated only when its handle is still na');
  const vars = (RAW.match(/^var (line|box)\s+\w+\s+= na$/gm) ?? []).length;
  check(vars >= 9, `${vars} drawing handles are persistent vars, so the object count is fixed for the life of the script`);
  check(/^if barstate\.islast\n/m.test(RAW), 'drawings are updated on the last bar only, not rebuilt every bar');
  check(/line\.set_xy1\(l, x1, /.test(RAW) && /box\.set_lefttop\(b, xL, /.test(RAW), 'existing objects are moved rather than replaced');
  // A hidden level must not change the object count, or the ceiling becomes a
  // function of the user's settings.
  check(/CLEAR = color\.new\(color\.gray, 100\)/.test(RAW) && /na\(p\) \? CLEAR : col/.test(RAW),
    'a level that should not be shown is drawn transparent, so hiding one never changes the object count');
  const maxLines = +(RAW.match(/max_lines_count\s*=\s*(\d+)/) ?? [])[1];
  const maxBoxes = +(RAW.match(/max_boxes_count\s*=\s*(\d+)/) ?? [])[1];
  check(maxLines >= 7 && maxLines <= 50, `max_lines_count ${maxLines} comfortably exceeds the 7 lines actually used`);
  check(maxBoxes >= 2 && maxBoxes <= 20, `max_boxes_count ${maxBoxes} comfortably exceeds the 2 boxes actually used`);
}

// ---------------------------------------------------------------------------
// FIRST-RUN UX. The complaint this release answers was not that a number was
// wrong — it was that the settings dialog opened on fifteen controls and a
// first-time user could not tell which four mattered.
//
// So these checks are about the SHAPE OF THE SETTINGS DIALOG, asserted against
// the shipped file, plus the behaviour of every default that shape relies on.
// A greyed-out input is still an input, so what is counted is DECLARATIONS in
// the simple-path groups, not enabled ones.
const GROUPS = Object.fromEntries([...RAW.matchAll(/^(G_\w+) = "([^"]+)"$/gm)].map((m) => [m[1], m[2]]));
const INPUTS = RAW.split('\n')
  .filter((l) => /^\w+\s*= input\./.test(l))
  .map((l) => ({
    name: l.match(/^(\w+)/)[1],
    fn: l.match(/= (input\.\w+)\(/)[1],
    label: (l.match(/,\s*"((?:[^"\\]|\\.)*)"/) ?? [])[1],
    group: GROUPS[(l.match(/group = (G_\w+)/) ?? [])[1]],
    dropdown: /options = \[/.test(l),
  }));
const SIMPLE = INPUTS.filter((i) => i.group === 'Trade plan' || i.group === 'Account');

export async function uxChecks() {
  section('FIRST-RUN UX — four controls make a plan');

  // ---- the settings dialog, as a structure ----------------------------------
  check(SIMPLE.length <= 5, `the simple path is ${SIMPLE.length} controls including Enable, target <= 5`);
  check(SIMPLE.map((i) => i.label).join(' | ') === 'Enable trade plan | Direction | Stop price | Account equity | Risk (%)',
    `and they are exactly the four decisions plus the switch — ${SIMPLE.map((i) => i.label).join(' | ')}`);
  // Direction is the one dropdown that survives on the simple path, and it is
  // not a mode: its two options are the two things themselves. "Long / Short" is
  // the vocabulary a trader already has, where "Entry: Current price / Manual
  // price" was a vocabulary this script invented.
  const simpleDropdowns = SIMPLE.filter((i) => i.dropdown).map((i) => i.label);
  check(simpleDropdowns.length === 1 && simpleDropdowns[0] === 'Direction',
    `the only choice left on the simple path names the two things themselves (${simpleDropdowns.join(', ') || 'none'})`);

  // The five dropdowns this release deleted. Each asked the user to understand
  // an internal distinction before they could size a trade.
  const RETIRED = ['Stage', 'Entry', 'Stop', 'Target', 'Risk per trade'];
  const stillThere = INPUTS.filter((i) => i.dropdown && RETIRED.includes(i.label)).map((i) => i.label);
  check(stillThere.length === 0, `the mode dropdowns are gone, not merely hidden (${stillThere.join(', ') || 'none remain'})`);
  for (const b of ['Use ATR stop', 'Position opened']) {
    const i = INPUTS.find((x) => x.label === b);
    check(i?.fn === 'input.bool', `"${b}" is a checkbox — two behaviours do not need a dropdown`);
  }

  // The other three behaviours are one number each, where 0 is the default way.
  for (const l of ['Manual entry price (0 = current price)', 'Custom target price (0 = use Target R)', 'Fixed cash risk ($, 0 = use Risk %)', 'Position leverage (x, 0 = not shown)']) {
    const i = INPUTS.find((x) => x.label === l);
    check(i?.fn === 'input.float' && new RegExp(`input\\.float\\(0\\.0, "${esc(l)}"`).test(RAW), `"${l}" is one field, off at 0`);
  }
  check(['Use manual entry', 'Use custom target', 'Use fixed cash risk', 'Show margin and estimated liquidation'].every((l) => !RAW.includes(`"${l}"`)), '...with no separate switch left beside any of them');

  // Group ordering is what a user actually reads: the two plain-language groups
  // must come before anything called Advanced.
  const order = [...new Set(INPUTS.map((i) => i.group).filter(Boolean))];
  check(order[0] === 'Trade plan' && order[1] === 'Position — after you are in' && order[2] === 'Account', `the first groups are the plan, the position once it is on, and the account (${order.slice(0, 3).join(', ')})`);
  const advIdx = order.findIndex((g) => g.startsWith('Advanced'));
  check(advIdx === 3, `everything advanced is labelled Advanced and comes after (${order.join(' · ')})`);
  note(`${INPUTS.length} inputs total · ${SIMPLE.length} on the simple path · ${INPUTS.filter((i) => i.dropdown).length} dropdowns remain, none of them a plan mode`);

  // ---- tooltips on the four core controls, in plain language ----------------
  // A tooltip that says "hysteresis" on the first screen is a tooltip written
  // for the author.
  const JARGON = ['hysteresis', 'z-score', 'percentile', 'σ', 'normalisation', 'basis points', 'lookahead', 'repaint'];
  for (const l of ['Direction', 'Stop price', 'Account equity', 'Risk (%)']) {
    const line = RAW.split('\n').find((x) => x.includes(`"${l}"`) && x.includes('input.'));
    const tip = (line?.match(/tooltip = "([^"]*)"/) ?? [])[1] ?? '';
    check(tip.length > 20 && !JARGON.some((j) => tip.toLowerCase().includes(j.toLowerCase())),
      `"${l}" is explained in plain words a first-time user can act on`);
  }

  // ---- the defaults the simple path depends on ------------------------------
  const sample = rows.slice(-200);
  const i = sample.length - 1;
  // Everything default except the one thing a user MUST decide.
  const bare = await run(sample, { source: plan({ stop: STOP }) });
  const g = (k) => ser(bare, k)[i];
  check(Math.abs(g('t_entry') - sample[i].close) < 1e-9, 'default entry is the current price — no entry mode to choose');
  check(Math.abs(g('t_target') - (sample[i].close + 2 * (sample[i].close - STOP))) < 1e-6, 'default target is 2R — no target mode to choose');
  check(Math.abs(g('t_riskBudget') - 100) < 1e-9, 'default risk is 1% of a 10,000 account — no risk mode to choose');
  check(bser(bare, 'planActive')[i] === 0, 'a new plan is PLANNING — no stage to choose');
  check(Math.abs(g('t_actRisk') - 100) < 1e-6 && g('t_costStop') > 0, 'costs are in the sizing by default, because leaving them out flatters the size');
  check(fin(ser(bare, 't_qty')).length > 0, 'and a direction plus a stop is enough to produce a position size');

  // ---- no stop, no size ----------------------------------------------------
  // The failure mode this replaces: a plan enabled with nothing set, silently
  // ATR-stopped, printing a size derived from an invalidation the user never
  // chose.
  const noStop = await run(sample, { source: setBool(BASE, 'Enable trade plan', true) });
  check(bser(noStop, 'needStop').every((v) => v === 1), 'a plan with no stop is incomplete on every bar');
  check(fin(ser(noStop, 't_qty')).length === 0, '...and produces no size rather than a wrong one');
  check(/SET STOP/.test(readTable(noStop).join('\n')), '...and the panel says SET STOP');
  check(/invalidation/.test(readTable(noStop).join('\n')), '...and says what a stop is, in one line');
  check(bser(noStop, 'planOK').every((v) => v !== 1) && fin(ser(noStop, 't_refClose')).length > 0,
    'an incomplete plan does not disturb market context — the two are independent');

  // ATR is available but never automatic: the same run with nothing set must
  // NOT quietly become an ATR stop.
  const atr = await run(sample, { source: plan({}) });
  check(fin(ser(atr, 't_qty')).length > 0, 'switching Use ATR stop on explicitly does size a plan');
  check(Math.abs(ser(atr, 't_stop')[i] - (sample[i].close - 1.5 * ser(atr, 't_patr')[i])) < 1e-6,
    '...at 1.5 ATR below entry, exactly as the multiple says');

  // ---- every Advanced path still computes ----------------------------------
  const ADV = [
    ['manual planned entry', { entry: ENTRY, stop: STOP }, (c) => Math.abs(ser(c, 't_entry')[i] - ENTRY) < 1e-9],
    ['ATR stop', { atrMult: 3 }, (c) => Math.abs(ser(c, 't_stop')[i] - (sample[i].close - 3 * ser(c, 't_patr')[i])) < 1e-6],
    ['custom target', { stop: STOP, target: TARGET }, (c) => Math.abs(ser(c, 't_target')[i] - TARGET) < 1e-9],
    ['fixed cash risk', { stop: STOP, riskCash: 250 }, (c) => Math.abs(ser(c, 't_riskBudget')[i] - 250) < 1e-9],
    ['position opened with a fill', { entry: ENTRY, stop: STOP, stage: 'Active' },
      (c) => bser(c, 'planActive')[i] === 1 && Number.isFinite(ser(c, 't_liveR')[i])],
  ];
  for (const [why, o, ok] of ADV) {
    const ctx = await run(sample, { source: plan(o) });
    check(ok(ctx), `Advanced: ${why} still calculates correctly`);
  }

  // ---- lifecycle, in the new vocabulary ------------------------------------
  const planning = readTable(await run(sample, { source: plan({ entry: ENTRY, stop: STOP }) })).join('\n');
  const active = readTable(await run(sample, { source: plan({ entry: ENTRY, stop: STOP, stage: 'Active' }) })).join('\n');
  check(/PLANNING/.test(planning) && /PRICE→ENTRY/.test(planning), 'Position opened OFF reads as PLANNING semantics');
  check(/ACTIVE/.test(active) && /NET P&L/.test(active) && /R away/.test(active), 'Position opened ON reads as ACTIVE semantics');
  check(!/Stage/.test(planning) && !/Entry mode/i.test(planning) && !/Risk mode/i.test(planning),
    'the Decision panel names no internal mode — ACTIVE and PLANNING are status, not settings');
}

// ---------------------------------------------------------------------------
// PLAN GEOMETRY. This section exists because of two real TradingView
// screenshots, not because of a failing assertion — which is the point: none of
// it was observable offline before, so nothing here could have caught either
// bug. The boxes carried extend.right and started 40 bars in the past, which on
// a real chart is not a zone but a permanent coloured background; and the panel
// sat under the price scale's current-price label.
//
// The fix for both was structural, so the tests are structural too, plus the
// coordinates themselves, which main.pine now computes in chart scope so they
// can be plotted and read back.
export async function geometryChecks() {
  section('PLAN GEOMETRY — a compact object near price, not a background regime');

  const sample = rows.slice(-200);
  const i = sample.length - 1;
  const H4 = 14_400_000;

  // ---- structure, against the shipped file ---------------------------------
  const boxNew = RAW.match(/box\.new\([^\n]*\)/)[0];
  check(!/extend\s*=\s*extend\./.test(boxNew), 'the filled boxes carry no extend — a plan is finite, a regime is not');
  check(/line\.new\([^\n]*extend = extend\.both/.test(RAW), '...while the level LINES extend BOTH ways, because a price is true across the whole chart');
  const planBars = +(RAW.match(/^PLAN_BARS = (\d+)/m) ?? [])[1];
  check(planBars >= 8 && planBars <= 40, `the plan reaches ${planBars} chart bars into the future, a fixed default rather than a setting`);
  check(/^boxL  = time$/m.test(RAW) && /^boxR  = time \+ PLAN_BARS \* barMs$/m.test(RAW),
    'the boxes are anchored to the BAR, so they scroll with the candles like every other chart drawing');
  // Comments are stripped first: the file explains at length why the visible-range
  // anchor was removed, and naming the built-in in that explanation is not reading it.
  check(!/chart\.(right|left)_visible_bar_time/.test(RAW.replace(/\/\/.*$/gm, '')),
    '...and no CODE reads the visible range, so scrolling does not re-execute the request.security calls');

  // ---- the coordinates themselves ------------------------------------------
  const longCtx = await run(sample, { source: plan({ entry: ENTRY, stop: STOP }) });
  const g = (c, k) => ser(c, k)[i];
  const t = sample[i].t;
  check(g(longCtx, 't_boxL') === t, 'the box starts at the last bar, so it never covers a candle that already printed');
  check(g(longCtx, 't_boxR') === t + 16 * H4, `...and reaches exactly ${planBars} bars into the empty space to its right`);
  check(g(longCtx, 't_boxR') > g(longCtx, 't_boxL'), 'and the box has positive width, so it is a box');

  // MOVING WITH THE CHART. A bar-anchored drawing is one whose x follows `time`,
  // which is exactly what "it scrolls with the candles" reduces to. Two bars
  // apart in the series must be two bars apart in the box.
  const bl = fin(ser(longCtx, 't_boxL'));
  check(new Set(bl).size === bl.length, `every bar anchors the box at its own time (${bl.length} distinct left edges)`);
  check(bl[bl.length - 1] - bl[bl.length - 2] === H4, '...one bar apart, so the plan travels with the chart rather than holding a screen position');

  // ---- vertical semantics, stated per direction ----------------------------
  // math.max/math.min over the same two prices gives the same numbers. These
  // assertions are about which price is WHICH EDGE, which is the thing a future
  // sign error would break silently.
  const entry = ENTRY, stop = STOP, target = entry + 2 * (entry - stop);
  check(g(longCtx, 't_rwdTop') === target, 'LONG: reward box top is the target');
  check(g(longCtx, 't_rwdBot') === entry, 'LONG: reward box bottom is the entry');
  check(g(longCtx, 't_rskTop') === entry, 'LONG: risk box top is the entry');
  check(g(longCtx, 't_rskBot') === stop, 'LONG: risk box bottom is the stop');

  const sEntry = ENTRY, sStop = ENTRY + DIST, sTarget = sEntry - 2 * (sStop - sEntry);
  const shortCtx = await run(sample, { source: plan({ dir: 'Short', entry: sEntry, stop: sStop }) });
  check(g(shortCtx, 't_rskTop') === sStop, 'SHORT: risk box top is the stop');
  check(g(shortCtx, 't_rskBot') === sEntry, 'SHORT: risk box bottom is the entry');
  check(g(shortCtx, 't_rwdTop') === sEntry, 'SHORT: reward box top is the entry');
  check(g(shortCtx, 't_rwdBot') === sTarget, 'SHORT: reward box bottom is the target');

  // ...and in both directions the two boxes meet at the entry and never overlap.
  for (const [why, c] of [['long', longCtx], ['short', shortCtx]]) {
    const [rt_, rb, wt, wb] = ['t_rskTop', 't_rskBot', 't_rwdTop', 't_rwdBot'].map((k) => g(c, k));
    check(rt_ > rb && wt > wb, `${why}: each box has positive height, so top is above bottom`);
    check(rt_ === wb || rb === wt, `${why}: the two boxes meet exactly at the entry, with no gap and no overlap`);
  }

  // ---- a live entry moves the plan every bar without leaking objects -------
  // This is the default Planning flow: entry follows the market, so entry, the
  // 2R target, the size and all four box edges change on every bar. What must
  // NOT change is the object count.
  // What must move every bar is the PRICES: entry follows the market, so the 2R
  // target and the entry edge the two boxes share move with it. The x-anchor
  // moves every bar too, which the left-edge check above proves.
  const live = await run(sample, { source: plan({ stop: STOP }) });
  const movedTop = new Set(fin(ser(live, 't_rwdTop'))).size;
  const movedShared = new Set(fin(ser(live, 't_rskTop'))).size;
  check(movedTop > 100, `a live-entry plan moves its box prices every bar (${movedTop} distinct reward tops)`);
  check(movedShared > 100, `...including the entry edge the two boxes share (${movedShared} distinct risk tops)`);
  const boxNews = (RAW.match(/box\.new\(/g) ?? []).length;
  const lineNews = (RAW.match(/line\.new\(/g) ?? []).length;
  check(boxNews === 1 && lineNews === 1, 'and it does so through one box.new() and one line.new() call site, both guarded by na()');
  const handles = (RAW.match(/^var (line|box)\s+\w+\s+= na$/gm) ?? []).length;
  check(handles === 9, `${handles} persistent handles — 7 lines and 2 boxes, unchanged by this patch`);

  // ---- the fills stay behind the candles -----------------------------------
  const opacity = [...RAW.matchAll(/^c(Risk|Rwd)Bg\s*= color\.new\(\w+, (\d+)\)$/gm)].map((m) => +m[2]);
  check(opacity.length === 2 && opacity.every((o) => o >= 88), `risk and reward fills are ${opacity.join(' / ')}% transparent — background, not subject`);

  // ---- PRICE→ENTRY only when there is a distance to report -----------------
  check(!/PRICE→ENTRY/.test(readTable(live).join('\n')),
    'with a live entry the market IS the entry, so PRICE→ENTRY is absent rather than printing +0.00R forever');
  check(/PRICE→ENTRY/.test(readTable(longCtx).join('\n')),
    '...and present for a manual planned entry, where the distance is real');

  // ---- the arithmetic did not move -----------------------------------------
  // A visual patch that changed a number would be the worst possible outcome, so
  // the plan is recomputed here against the same ground truth the planner suite
  // uses, on the same case.
  const want = { t_entry: ENTRY, t_stop: STOP, t_target: ENTRY + 2 * DIST, t_riskPerUnit: DIST + ENTRY * 0.0005 + STOP * 0.0005 };
  for (const [k, v] of Object.entries(want)) {
    check(Math.abs(g(longCtx, k) - v) < 1e-9, `${k} unchanged by the visual patch (${g(longCtx, k)})`);
  }
}

// ==================================================== PRICE-SCALE ALIGNMENT ==
// A screenshot showed the panel printing STOP 72,940.9 while the stop line was
// drawn at roughly 65k of chart height, and the levels not moving with the price
// axis under vertical pan — the signature TradingView documents for an indicator
// pinned to "No Scale".
//
// WHAT THIS SECTION CAN AND CANNOT DO. It proves the FIRST of the two equalities
// the report asks for:
//
//     panel displayed price == drawing's y coordinate    ← provable here
//     drawing's y coordinate == where TradingView puts it on the BTC scale
//                                                        ← NOT provable here, ever
//
// The second one is a question about which scale the chart binds this indicator
// to, which is per-instance UI state saved in the layout. Nothing offline renders
// a pixel or knows about a scale. Manual items 40-46 are the only evidence for
// it, and no number in this file may be offered in their place.
export async function scaleAlignmentChecks() {
  section('PRICE-SCALE ALIGNMENT — the panel number and the drawn coordinate are one value');

  // ---- the declaration asks for the chart's own scale ----------------------
  // TradingView: with overlay=true and no `scale` argument, a script uses the
  // chart's existing price scale. Both alternatives are worse and both are
  // tempting: scale.none is the documented CAUSE of this exact symptom, and
  // scale.right attaches to a NEW right scale rather than the existing one.
  const decl = RAW.match(/^indicator\([\s\S]*?\)$/m)[0];
  check(/overlay\s*=\s*true/.test(decl), 'the script declares overlay = true, so it draws in the main price pane');
  check(!/\bscale\s*=/.test(decl), '...and passes no scale argument, which is what binds it to the chart\'s existing price scale');
  check(!/scale\.(none|left|right)/.test(RAW.replace(/\/\/.*$/gm, '')),
    '...and never names scale.none, scale.left or scale.right — none of the three is the fix for a mis-pinned instance');

  // ---- force_overlay on every drawing the plan owns ------------------------
  // Coverage here is structural rather than enumerated, and that is the stronger
  // claim: all seven lines are created at ONE line.new() inside lvlLine() and
  // both boxes at ONE box.new() inside zoneBox(), so a level cannot be added
  // later that quietly misses the parameter. The enumeration below then proves
  // each of the nine handles really does route through those helpers.
  for (const ctor of ['line.new', 'box.new']) {
    const calls = [...RAW.matchAll(new RegExp(`${ctor.replace('.', '\\.')}\\([^\\n]*\\)`, 'g'))].map((m) => m[0]);
    check(calls.length === 1 && calls.every((c) => /force_overlay = true/.test(c)),
      `${ctor}() is called once and carries force_overlay = true`);
  }
  const ROUTED = [
    ['Entry', 'lnEntry', 'lvlLine'], ['Stop', 'lnStop', 'lvlLine'], ['Target', 'lnTgt', 'lvlLine'],
    ['Break-even', 'lnBE', 'lvlLine'], ['1R', 'lnR1', 'lvlLine'], ['2R', 'lnR2', 'lvlLine'],
    ['3R', 'lnR3', 'lvlLine'], ['Risk box', 'bxRisk', 'zoneBox'], ['Reward box', 'bxRwd', 'zoneBox'],
  ];
  for (const [what, handle, helper] of ROUTED) {
    check(new RegExp(`${handle}\\s*:= ${helper}\\(${handle},`).test(RAW),
      `${what} is drawn through ${helper}(), so it inherits force_overlay and is moved rather than recreated`);
  }
  check((RAW.match(/^var (line|box)\s+\w+\s+= na$/gm) ?? []).length === ROUTED.length,
    `exactly ${ROUTED.length} persistent handles — force_overlay did not turn a moved object into a new one per bar`);

  // ---- one value, two renderings ------------------------------------------
  // The row and the line must read the same variable through the same rounding.
  // If these ever diverge the panel becomes a caption for a drawing somewhere
  // else, which is indistinguishable on screen from the scale bug above.
  // Entry, stop and target are snapped to the tick ONCE, where they are defined,
  // so the row and the line both read the bare variable. Break-even is derived,
  // and is snapped where it is shown.
  const LEVELS = [
    ['ENTRY', 'entryPx', 'lnEntry'],
    ['STOP', 'stopNow', 'lnStop'],
    ['TARGET', 'tgtPx', 'lnTgt'],
    ['COST / BREAKEVEN', 'rt\\(bePx\\)', 'lnBE'],
  ];
  for (const [row, v, handle] of LEVELS) {
    const printed = new RegExp(`addRow\\(dash, r, "${row}", (usd\\(costStop\\) \\+ " / " \\+ )?px\\(${v}\\)`).test(RAW);
    const drawn = new RegExp(`${handle}\\s*:= lvlLine\\(${handle},\\s*lineL,[^\\n]*\\? ${v} : na`).test(RAW);
    check(printed && drawn, `${row}: the panel prints ${v.replace(/\\/g, '')} and the line is drawn at the same expression — one value, two renderings`);
  }
  check(/^entryPx\s+= posOpen \? posPx\(fillIn\) : rt\(/m.test(RAW) && /^stopPx\s+= rtStop\(/m.test(RAW) && /^tgtPx\s+= planOK \? posPx\(rt\(/m.test(RAW),
    'entry, stop and target are snapped to the tick where they are defined, before anything is computed from them');

  // ---- and they agree numerically on a known plan --------------------------
  // Offline syminfo.mintick is na, so rt() is the identity here: what this
  // compares is the panel's FORMATTING of the coordinate against the coordinate,
  // which is the step where a stray round or a wrong variable would show up.
  const stop = 72940.9;
  const ctx = await run(rows.slice(-200), { source: plan({ entry: 78000, stop }) });
  const table = readTable(ctx);
  const i = 199;
  //
  // Compared as NUMBERS, not as text: the offline runtime renders Pine's
  // "#,###.##" without the thousands separator and with fixed decimals, so
  // TradingView's "72,940.9" is this runtime's "72940.90". That divergence is
  // the formatter's, and asserting on it would be asserting on the harness.
  const cell = (row) => {
    const line = table.find((l) => l.startsWith(row + ' |'));
    return line ? Number((line.split(' | ')[1] ?? '').split(' / ').at(-1).replace(/,/g, '')) : NaN;
  };
  for (const [row, key] of [['ENTRY', 't_entry'], ['STOP', 't_stop'], ['TARGET', 't_target'], ['COST / BREAKEVEN', 't_bePx']]) {
    const shown = cell(row);
    const coord = ser(ctx, key)[i];
    check(Math.abs(shown - coord) < 0.005, `${row}: the panel says ${shown} and the line is drawn at ${coord}`);
  }

  // The one the screenshot was about, stated as itself.
  check(Math.abs(cell('STOP') - stop) < 1e-9 && Math.abs(ser(ctx, 't_stop')[i] - stop) < 1e-9,
    'a stop entered as 72,940.9 is both printed and drawn at 72,940.9 — so a line rendered elsewhere is the chart\'s scale, not this arithmetic');

  // ---- vertical semantics do not depend on the x anchor --------------------
  // Vertical pan and zoom change no Pine value at all: y coordinates are prices
  // and prices do not know where the viewport is. That is precisely why nothing
  // here can speak to the reported symptom.
  note('vertical pan / zoom / auto-scale change no value in this script — see TRADINGVIEW-VALIDATION.md items 40-46');
}
