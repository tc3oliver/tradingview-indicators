// Plan and alert checks: the trade plan, its position sizing and its alerts.
//
// New plan / alert tests go here, not in main.test.mjs, so parallel work does
// not collide in one file. Same conventions as main.test.mjs: import what you
// need from ./harness.mjs (and `plan` from ./main.test.mjs), open a `section`,
// and report through `check`. run.mjs runs each exported
// section in its own process: the offline runtime gets slower and larger with
// every run it has done, so one long section takes far longer than two halves.
//
// EVERY BAR IN THIS FILE IS WRITTEN BY HAND. No market data is read: a scenario
// is a handful of candles whose open, high, low and close are chosen so that
// exactly one thing happens, and every expected number is derived here from the
// definition of the quantity — a simulated exit, a rounding rule — never by
// reading back an intermediate value of the script under test.

import { run, runLive, rewrite, ser, bser, check, note, section, readTable, RAW, rows } from './harness.mjs';
import { plan } from './main.test.mjs';

// ------------------------------------------------------------------ bars ----
const H4 = 4 * 3600_000;
const T0 = Date.UTC(2021, 0, 1);
// [open, high, low, close] → one row in the harness's dataset shape. Spot and
// open interest are constants: nothing here reads the market context.
const mk = (ohlc, t0 = T0) => ohlc.map(([o, h, l, c], i) => ({
  t: t0 + i * H4, open: o, high: h, low: l, close: c, volume: 100,
  spotOpen: o, spotHigh: h, spotLow: l, spotClose: c, spotVolume: 50, oi: 1000, oiValue: 1000 * c,
}));
// A quiet bar around p: range p±r, closing at p. ATR(14) needs a few of these.
const flat = (p, n, r = 50) => Array.from({ length: n }, () => [p, p + r, p - r, p]);
const WARM = 20;
// The panel's last row on every screen.
const STATEMENT = 'NO VALIDATED ENTRY SIGNAL · you choose direction and stop';

// ------------------------------------------------------- source helpers -----
// Lenient on purpose: an input that does not exist is left alone, so this file
// also runs against a build that predates the input — which is how each
// regression below was shown to fail before it was fixed.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const num = (src, label, v) => src.replace(new RegExp(`input\\.(float|int)\\([^,]+,\\s*"${esc(label)}"`), (m, t) => `input.${t}(${v}, "${label}"`);
const bool = (src, label, v) => src.replace(new RegExp(`input\\.bool\\((?:true|false),\\s*"${esc(label)}"`), `input.bool(${v}, "${label}"`);
const line = (src, name, expr) => src.replace(new RegExp(`^(${name}\\s*)= [^\\n]+$`, 'm'), `$1= ${expr}`);
// Observation hooks this file needs beyond the shared instrumented build. Added
// only when the source defines the name, for the same reason as above.
const HOOKS = ['tgtPx', 'stopNow', 'stopPnl', 'liqPx', 'margin', 'qtyIdeal', 'lossPerUnit'];
const BOOLS = ['preStop', 'preTgt', 'tgtWrong', 'liqWarn', 'levBad', 'stopMoved', 'tgtOK', 'pastStop', 'vizOn', 'vizFull'];
const hooks = (src) => {
  const has = (n) => new RegExp(`^${n}\\s*(:?=|=>)|^(var|varip) bool ${n} `, 'm').test(src);
  return src + '\n'
    + HOOKS.filter(has).map((n) => `plot(${n}, "k_${n}", display = display.none)`).join('\n') + '\n'
    + BOOLS.filter(has).map((n) => `plot(${n} ? 1 : 0, "k_${n}", display = display.none)`).join('\n') + '\n';
};

// One description of a case, used both to configure the script and to compute
// the expected numbers. Prices are passed through untouched; `plan()` handles
// the vocabulary that already existed.
const build = (o) => {
  let x = plan({ ...o, stop: o.atr ? 0 : o.stop, lev: o.lev ?? 100 });
  if (o.fillQty === 0) x = num(x, 'Actual quantity', '0.0');
  if (o.rawEntry != null) { x = num(x, 'Manual entry price (0 = current price)', o.rawEntry); x = num(x, 'Actual fill price', o.rawEntry); }
  if (o.rawStop != null) x = num(x, 'Stop price', o.rawStop);
  if (o.rawTarget != null) x = num(x, 'Custom target price (0 = use Target R)', o.rawTarget);
  if (o.rawCurStop != null) x = num(x, 'Current stop price (0 = initial stop)', o.rawCurStop);
  if (o.step != null) x = num(x, 'Quantity step (0 = automatic)', o.step);
  if (o.posLev != null) { x = num(x, 'Position leverage (x, 0 = not shown)', o.posLev); x = num(x, '  Maintenance margin rate (%)', o.mmr ?? 0.4); }
  if (o.intrabar) x = x.replace('input.string(AL_CLOSE, "  Alert timing"', 'input.string(AL_TICK, "  Alert timing"');
  if (o.tick != null) x = line(x, 'mtick', String(o.tick));
  if (o.nonStd) x = line(x, 'stdChart', 'false');
  if (o.nonBtc) x = line(x, 'chartBTC', 'false');
  if (o.draw) x = x.replace('input.string("Full", "Draw the plan on the chart"', `input.string("${o.draw}", "Draw the plan on the chart"`);
  if (o.minQty != null) x = line(x, 'minQty', String(o.minQty));
  // Stand in a realtime stream: bars from index `rtFrom` on are "realtime".
  if (o.rtFrom != null) x = line(x, 'alRT', `bar_index >= ${o.rtFrom}`);
  if (o.mode) x = x.replace('input.string("Decision", "Detail level"', `input.string("${o.mode}", "Detail level"`);
  return hooks(x);
};
// THE BAR BEFORE THE LAST IS WHERE THE SCRIPT "LOADS", unless a case says
// otherwise. The bar a script loads on is judged only on what trades after the
// load, and offline a bar is one execution, so a crossing has to sit on a bar
// that opened later to be seen at all.
const go = (bars, o, opts = {}) => run(mk(bars, opts.t0), { source: build({ rtFrom: bars.length - 2, ...o }), ...(o.alerts && { alertMode: 'historical' }), ...(o.sym && { sym: o.sym }), ...opts });
const last = (ctx, k) => ser(ctx, k).at(-1);
const planMsgs = (ctx) => (ctx.alerts ?? []).map((a) => a.message).filter((m) => / · (PLANNING|ACTIVE) · /.test(m));
const panel = (ctx) => readTable(ctx).join('\n');
const near = (a, b, tol = 1e-9) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

// ----------------------------------------------------- independent truth ----
// Written from the contract, not from main.pine. Money figures are obtained by
// SIMULATING the trade — buy, sell, pay both fees — rather than by a closed form.
const floorTo = (x, u) => Math.floor(x / u + 1e-9) * u;
const ceilTo = (x, u) => Math.ceil(x / u - 1e-9) * u;
const roundTo = (x, u) => Math.round(x / u) * u;
// Net result of opening `q` at `e` and closing it at `p`, fees on both sides.
const settle = (long, q, e, p, eBp, xBp) => (long ? q * (p - e) : q * (e - p)) - q * e * eBp / 1e4 - q * p * xBp / 1e4;

// The step when none is typed, from the rule: a BTC derivative takes 0.001 or the
// reported step if that is coarser; anything else takes what is reported, or none.
const autoStep = ({ ticker = 'BTCUSDT.P', basecurrency = 'BTC', mincontract = 0.000001, expiration_date: exp } = {}, reported = mincontract) =>
  (basecurrency === 'BTC' && (ticker.endsWith('.P') || exp) ? Math.max(reported || 0, 0.001) : reported || null);

function truth(o, close) {
  const long = (o.dir ?? 'Long') === 'Long', active = o.stage === 'Active';
  const eBp = o.entryBp ?? 5, xBp = o.exitBp ?? 5, tick = o.tick, step = o.step || autoStep(o.sym, o.minQty);
  const awayFromEntry = (p) => (tick ? (long ? floorTo(p, tick) : ceilTo(p, tick)) : p);
  const entry = active ? o.entry : (tick ? roundTo(o.entry, tick) : o.entry);   // a fill is never rounded
  const stop = awayFromEntry(o.stop);
  const stopNow = active && o.curStop ? awayFromEntry(o.curStop) : stop;
  const R = Math.abs(entry - stop);
  const lossPerUnit = -settle(long, 1, entry, stop, eBp, xBp);
  let qty, capped = false, ideal;
  if (active) qty = o.fillQty ?? 0.1;
  else {
    const budget = o.riskCash ?? (o.eq ?? 10000) * (o.risk ?? 1) / 100;
    const raw = budget / lossPerUnit;
    const cap = (o.lev ?? 100) * (o.eq ?? 10000) / entry;
    capped = raw > cap; ideal = Math.min(raw, cap);
    qty = step ? floorTo(ideal, step) : ideal;
    if (step && qty < step) qty = NaN;
  }
  const s = long ? 1 : -1;
  const tgtRaw = o.target ? o.target : entry + s * (o.tgtR ?? 2) * R;
  const target = tick ? roundTo(tgtRaw, tick) : tgtRaw;
  return {
    entry, stop, stopNow, R, qty, capped, ideal, target,
    lossAtStop: -settle(long, qty, entry, stop, eBp, xBp),
    atStopNow: settle(long, qty, entry, stopNow, eBp, xBp),
    pnlNet: settle(long, qty, entry, close, eBp, xBp),
    pnlGross: settle(long, qty, entry, close, 0, 0),
    liveR: s * (close - entry) / R,
    toStopR: s * (close - stopNow) / R,
    be: long ? entry * (1 + eBp / 1e4) / (1 - xBp / 1e4) : entry * (1 - eBp / 1e4) / (1 + xBp / 1e4),
  };
}

// LET V8 FINISH BEFORE THE RUNNER EXITS. These sections compile the whole
// script a hundred times and more, and V8 baseline-compiles the newest of those
// on a background thread. If the runner calls process.exit() while that thread
// is waiting for a garbage collection only the main thread can perform, the
// main thread — now blocked joining it — never performs it, and the process
// prints its summary and hangs for ever. Seen in a stack sample:
// BaselineBatchCompilerJob → CollectionBarrier::AwaitCollectionBackground on
// the worker, WorkerThreadsTaskRunner::Shutdown → uv_thread_join on main.
// Returning to the event loop for a moment lets the pending collection run.
const settleV8 = () => new Promise((r) => setTimeout(r, 1000));

// In its own process, first and alone: these runs on the long series cost about 100 MB
// each when it is new, and the runtime gets slower with everything it has already run.
export async function planScreenChecks() {
  section('PANEL — every screen fits its table and ends with the statement');
  // The panel is a table declared with TBL_ROWS rows; a row written past the end
  // is silently dropped, and the first to go is the statement. Measured on the
  // committed dataset at its busiest bar, on every screen, with no plan and with a
  // full plan in each stage: margin and alerts on, and every warning that can be
  // true at once.
  {
    const TBL = +RAW.match(/^TBL_ROWS = (\d+)$/m)[1];
    // THE BUSIEST BAR, BY INDEX. Found by scanning the anomaly count over all
    // 1,500 bars of the dataset: bar 415 has the most (6, all the measures there
    // are), with a "what changed" line and 5 events, two of them one line on the
    // panel; the line that leaves free is counted below as if it were used. It is named rather than
    // searched for on every run because the search is a full-length run that costs
    // gigabytes in a runtime that never gives memory back, and the dataset cannot
    // drift under the index: the harness refuses to load it if its checksum
    // changes. The anomaly count is asserted below, so a regenerated dataset fails
    // here and asks for a new scan.
    const BUSY = 415, BUSY_ANOM = 6;
    const data = rows.slice(0, BUSY + 1), px = data.at(-1).close;
    // Only two series are needed, so the eighty-odd observation hooks are left
    // off: every plotted series is held for every bar. The short daily windows make
    // the daily feed usable, which is what brings the WATCH line out.
    // The short daily windows make the daily feed usable: no DATA ISSUE, and the
    // WATCH line. Without them the dataset has too few days, so the feed is an issue.
    const lean = (src) => src.slice(0, src.indexOf('// ===================== INSTRUMENTATION'))
      + '\nplot(rowsUsed, "t_rowsUsed", display = display.none)\nplot(anomCount, "t_anomCount", display = display.none)\n';
    const daily = (src) => line(line(src, 'D_MA_LEN', '12'), 'D_MOM_DAYS', '9');
    // THE MOST WARNINGS THAT CAN BE TRUE TOGETHER, from their conditions:
    //   any stage   DATA ISSUE, not BTC
    //   either      non-standard chart, or a price: through the stop, through it at
    //               load (ACTIVE with alerts). A non-standard chart gives no price.
    //   a sized plan  stop beyond liquidation; PLANNING also size capped, and below
    //               the minimum order, which takes SIZE, LOSS AT STOP and MARGIN away.
    //   non-linear instrument   nothing is sized, so none of the last two lines.
    // No plan 3. PLANNING 6, or 5 with every plan row. ACTIVE 5.
    const DATA = /^DATA ISSUE/, BTC = /^Chart is not BTC/, STD = /^Non-standard chart type/, THRU = /^PRICE IS AT OR THROUGH/, PRE = /^Price was already through/, LIQ = /^STOP IS AT OR BEYOND THE EST/, MIN = /^BELOW MINIMUM ORDER/, CAP = /^SIZE CAPPED/;
    const all = { nonBtc: true, target: Math.round(px * 1.2), alerts: true, alertR: true, posLev: 125 };
    const ACTIVE = { ...all, entry: Math.round(px * 1.05), stop: Math.round(px * 1.02), curStop: Math.round(px * 1.03), stage: 'Active' };
    const PLANNING = { ...all, entry: Math.round(px * 1.05), stop: Math.round(px * 1.02), eq: 10000, lev: 0.1, risk: 10 };
    const MAX = { Decision: 12, 'Market detail': 35, 'Plan detail': 35, Diagnostics: 35 };
    let tallest = 0;
    for (const [stage, o, dataOK, want, decision] of [
      ['no plan', { nonBtc: true, nonStd: true }, true, [BTC, STD], 9],
      ['no plan, data issue', { nonBtc: true, nonStd: true }, false, [DATA, BTC, STD], 10],
      ['PLANNING, below the minimum order', { ...PLANNING, step: 1 }, true, [BTC, THRU, LIQ, MIN, CAP], 14],
      ['PLANNING, below the minimum order, data issue', { ...PLANNING, step: 1 }, false, [DATA, BTC, THRU, LIQ, MIN, CAP], 15],
      ['PLANNING, data issue', PLANNING, false, [DATA, BTC, THRU, LIQ, CAP], 17],
      ['ACTIVE', ACTIVE, true, [BTC, THRU, PRE, LIQ], 16],
      ['ACTIVE, data issue', ACTIVE, false, [DATA, BTC, THRU, PRE, LIQ], 17],
    ]) for (const mode of Object.keys(MAX)) {
      let src = lean(build({ ...o, mode }));
      if (dataOK) src = daily(src);
      if (stage.startsWith('no plan')) src = bool(src, 'Enable trade plan', false);
      const c = await run(data, { source: src }), t = readTable(c), n = ser(c, 't_rowsUsed').at(-1);
      const top = t.findIndex((l) => /^BTC 4H CONTEXT|^(LONG|SHORT) · /.test(l));
      // Rows this bar leaves out but another could show, counted as if they were used.
      const has = (re) => (t.some((l) => re.test(l)) ? 0 : 1);
      const free = mode === 'Market detail' ? 5 - t.filter((l) => /^EVENT · /.test(l)).length + has(/^UNUSUAL NOW/) + has(/^WHAT CHANGED/) + (dataOK ? has(/^WATCH/) : 0) : 0, body = n - top + free;
      tallest = Math.max(tallest, n + free);
      check(n + free < TBL && t.length === n && t.at(-1) === STATEMENT && top === want.length && want.every((re, i) => re.test(t[i])) && body <= (stage.startsWith('no plan') && mode === 'Decision' ? 7 : MAX[mode]) && (mode !== 'Decision' || n === decision),
        `${mode}, ${stage}, busiest bar: at most ${body} rows and ${top} warnings above them, ${n + free} of the table's ${TBL}, and the last is the statement`);
      if (mode === 'Market detail' && dataOK) check(ser(c, 't_anomCount').at(-1) === BUSY_ANOM && t.some((l) => /^WATCH · /.test(l)) && t.some((l) => /^UNUSUAL NOW: 6 · /.test(l)) && t.some((l) => /^WHAT CHANGED · /.test(l)) && free <= 1,
        `...measured with everything Market detail can show at once: ${BUSY_ANOM} anomalies, a WATCH line, a change and events`);
      if (mode === 'Plan detail' && stage === 'ACTIVE') {
        const p = panel(c);
        check(/STOP \| initial [\d,.]+ +· +current [\d,.]+/.test(p) && /INITIAL RISK \|[^|]*at stop now/.test(p) && /LIVE \| [^|]*net [^|]*gross/.test(p) && /STOP BLOCKED BY LIQ/.test(p) && /THROUGH STOP AT LOAD/.test(p) && /stop THROUGH by/.test(p),
          'Plan detail ACTIVE: initial and current stop each labelled, initial risk and at-stop-now each labelled, and the liquidation, through-stop and through-at-load warnings all still present');
      }
    }
    // Independent of the list above: every warning in the script at once, which
    // cannot happen, over the tallest screen body still fits.
    const code = RAW.slice(RAW.indexOf('= WARNINGS ='), RAW.indexOf('= DECISION =')), warnRows = (code.match(/wideRow\(/g) ?? []).length;
    check(warnRows === 9 && tallest === 36 && 31 + warnRows < TBL, `the tallest panel is ${tallest} rows, and even all ${warnRows} warnings over the longest screen, ${31 + warnRows} rows, fit in ${TBL}`);
  }
  // Here because this process is short: a run late in planAlertChecks costs far more.
  section('PANEL — the longest plan screens, and Plan detail when the plan is unfinished');
  {
    const split = (c) => { const t = readTable(c), at = t.findIndex((l) => /^(LONG|SHORT) · /.test(l)); return { warn: t.slice(0, at), body: t.slice(at), last: t.at(-1) }; };
    // THE LONGEST SCREENS WITH EVERY WARNING THEY CAN CARRY, on one market case.
    for (const [stage, extra] of [['Planning', {}], ['Active', { rtFrom: WARM + 1 }]]) {
      const s = split(await go([...flat(1000, WARM), [1000, 1001, 899, 900]], { entry: 1000, stop: 950, posLev: 100, nonBtc: true, lev: 0.1, stage, alerts: true, ...extra }));
      check(s.body.length === 12 && s.warn.length === 5 && s.last === STATEMENT, `${stage}, stop 950, price 900, 100x, cap 0.1x, not BTC, data issue: 12 rows and 5 warnings, 17 in all (${s.body.length} and ${s.warn.length})`);
    }
    // PLAN DETAIL SAYS WHAT DECISION SAYS when the stop is missing: unfinished, not wrong.
    const still = flat(1000, WARM, 0);
    for (const [why, bars, o, re] of [
      ['no stop typed', flat(1000, WARM), { entry: 1000, stop: 950, rawStop: '0.0' }, /SET STOP · enter your invalidation price/],
      ['ATR stop with an ATR of 0', still, { entry: 1000, atr: true }, /ATR STOP CANNOT BE COMPUTED/],
      ['position open with no stop', flat(1000, WARM), { entry: 1000, stop: 950, rawStop: '0.0', stage: 'Active' }, /SET STOP · the initial stop you placed/],
    ]) {
      const dec = readTable(await go(bars, o)).find((l) => re.test(l)), row = readTable(await go(bars, { ...o, mode: 'Plan detail' })).find((l) => l.startsWith('PLAN |')) ?? '';
      check(dec != null && row === `PLAN | ${dec} | NOT SET`, `Plan detail, ${why}: the same words as Decision, and NOT SET (${row})`);
    }
    const wrong = panel(await go(flat(1000, WARM), { entry: 1000, stop: 1050, mode: 'Plan detail' }));
    check(/^PLAN \| entry and stop disagree with the direction \| INVALID$/m.test(wrong), 'Plan detail: a stop that is on the wrong side is still INVALID');
    // PLAN DETAIL ON A NON-STANDARD CHART: no multiple of a synthetic ATR, no alert that is never sent.
    for (const stage of ['Planning', 'Active']) {
      const p = async (nonStd) => panel(await go(flat(1000, WARM), { entry: 1000, stop: 950, stage, alerts: true, nonStd, mode: 'Plan detail' }));
      const syn = await p(true), real = await p(false), at = (t, k) => t.split('\n').find((l) => l.startsWith(k)) ?? '';
      const stopRow = stage === 'Active' ? 'STOP |' : 'INVALIDATION |';
      check(/· ATR n\/a\)/.test(at(syn, stopRow)) && /· [\d.]+ ATR\)/.test(at(real, stopRow)), `${stage}, non-standard chart, Plan detail: ATR n/a beside the stop (${at(syn, stopRow)})`);
      check(/alerts idle: none are sent on a non-standard chart/.test(at(syn, 'DISTANCE')) && !/bar close|RECREATE/.test(at(syn, 'DISTANCE')) && /alerts bar close.*RECREATE ALERT IF EDITED/.test(at(real, 'DISTANCE')), `${stage}, non-standard chart, Plan detail: it does not say alerts are on (${at(syn, 'DISTANCE')})`);
    }
    // BOTH SCREENS SAY WHETHER A PLAN ALERT WILL BE SENT, AND IT IS. The last bar
    // trades through the entry and the stop, so an alert that can be sent is.
    const cross = [...flat(1000, WARM), [1000, 1010, 890, 950]];
    for (const stage of ['Planning', 'Active']) for (const entry of ['manual', 'market', 'no stop']) for (const nonStd of [false, true]) {
      const o = { entry: 1000, stop: 900, stage, alerts: true, nonStd, ...(entry === 'no stop' ? { rawStop: '0.0' } : {}) };
      const see = async (mode) => {
        let src = build({ rtFrom: cross.length - 2, ...o, mode });
        if (entry === 'market') src = num(src, 'Manual entry price (0 = current price)', '0.0');
        return run(mk(cross), { source: src, alertMode: 'historical' });
      };
      const [d, p] = [await see('Decision'), await see('Plan detail')], sent = planMsgs(d).length;
      const dec = readTable(d).find((l) => /^LONG · /.test(l)) ?? '', det = readTable(p).find((l) => /^(DISTANCE|ALERTS) \|/.test(l)) ?? '';
      const why = nonStd ? 'none are sent on a non-standard chart' : entry === 'no stop' ? 'the plan is not complete' : stage === 'Planning' && entry === 'market' ? 'a market-following entry is never alerted' : null;
      const agree = why === null ? /ALERTS ON · bar close/.test(dec) && /alerts bar close/.test(det) && /RECREATE ALERT IF EDITED/.test(det)
        : dec.includes(`ALERTS IDLE · ${why}`) && det.includes(`idle: ${why}`) && !/RECREATE|bar close/.test(det);
      check(agree && sent === (why === null ? 1 : 0) && planMsgs(p).length === sent, `${stage}, ${entry === 'no stop' ? entry : `${entry} entry`}, ${nonStd ? 'non-standard' : 'standard'} chart: ${why ?? 'alerts on'}, on both screens, and ${sent} sent (${det})`);
    }
  }

  // THE WIDTH OF MARKET DETAIL. Its table is as wide as its longest row, and four
  // rows are built from lists. The longest warning is known to fit the pane on a
  // live chart, so no other row may be longer. The texts are the script's own
  // expressions, evaluated here over every state, with wide numbers in them.
  section('PANEL — no list row of Market detail is longer than the longest warning');
  {
    const js = (e) => e.split(/("[^"]*")/).map((x, k) => (k % 2 ? x : x.replace(/\band\b/g, '&&').replace(/\bor\b/g, '||').replace(/\bnot\b/g, '!'))).join('');
    const S = {
      str: { lower: (x) => x.toLowerCase(), tostring: String, contains: (a, b) => a.includes(b), length: (x) => x.length }, na: (x) => x == null,
      pRank: () => '99.9p', pctS: () => '-1234.56%', pct4: () => '-12.3456%', sgn2: () => '-123.45', ageStr: () => '9999d', trendWhy: '',
      oiP24: 1, oiP4: 1, premP: 1, partP: 1, oiChg24h: 1, oiChg4h: 1, premium: 1, trendDist: 1,
    };
    const ev = (e, extra = {}) => new Function('S', `with (S) { return (${js(e)}); }`)(Object.assign(Object.create(S), extra));
    const grab = (re, what) => { const m = RAW.match(re); if (!m) throw new Error(`width test: ${what} not found in main.pine`); return m; };
    const expr = (name) => grab(new RegExp(`^${name} *= (.+)$`, 'm'), name)[1];
    for (const f of ['intWord', 'oiPhrase', 'premPhrase', 'partPhrase', 'trendPhrase', 'sInt', 'sOi', 'sPrem', 'sPart', 'sRvol', 'evLine']) {
      const [, args, body] = grab(new RegExp(`^${f}\\(([^)]*)\\) +=>\\s+(.+)$`, 'm'), f);
      S[f] = new Function('S', `with (S) { return (${args}) => ${js(body)}; }`)(S);
    }
    const longest = (list) => list.reduce((a, b) => (b.length > a.length ? b : a), '');
    const all = { WATCH: [], 'UNUSUAL NOW': [], 'WHAT CHANGED': [], EVENT: [], warning: [] };
    const anoms = [...RAW.matchAll(/^addAnom\("([^"]+)", +\d+, (.+?\)), +\w+ != 0,/gm)], fires = [...RAW.matchAll(/^ +fire\((".+)\)$/gm)].map((m) => m[1]);
    const feeds = [...RAW.matchAll(/^se\w+ += statusEvent\("([^"]+)"/gm)].map((m) => m[1]);
    all['UNUSUAL NOW'].push(`UNUSUAL NOW: ${anoms.length}` + anoms.map((m) => ` · ${m[1]} ${S.pRank()}`).join(''));
    const D = [-1, 0, 1];
    for (const lvl of [1, 2]) for (const dir of D) {
      const st = { trSt: dir };
      for (const k of ['oi24', 'oi4', 'pm', 'pt', 'rs', 'rp']) { st[`${k}Lvl`] = lvl; st[`${k}Dir`] = dir; }
      for (const m of anoms) all.WATCH.push('WATCH · ' + ev(m[2], st));
      for (const f of fires) all.EVENT.push(S.evLine(ev(f, st), 5, 0));
      for (const pl of [1, 2]) for (const pd of D) for (const trPrev of D) for (const kTr of [0, 1, 2, 3]) for (const kOi of [0, 1, 2, 3]) {
        if (kOi === 3 && pl === lvl && pd === dir) continue;   // that is no change
        const c = { ...st, trPrev, oi24PrevL: pl, oi24DirPrev: pd, kTr, kOi };
        all['WHAT CHANGED'].push('WHAT CHANGED · ' + ev(expr('changes'), { chTr: ev(expr('chTr'), c), chOi: ev(expr('chOi'), c) }));
      }
    }
    for (const f of feeds) for (const t of ['TS_DOWN', 'TS_UP']) all.EVENT.push(S.evLine(`${f} ${ev(expr(t))}`, 5, 0));
    for (const trendScore of [-2, -1, 0, 1, 2]) for (const dMom12w of [null, 1]) all.WATCH.push('WATCH · ' + ev(expr('trWatch'), { kTr: 1, kTrendWord: ev(expr('kTrendWord'), { trendScore, dMom12w }) }));
    // An event starts in the second column, after the widest label of the first.
    const market = RAW.slice(RAW.indexOf('= MARKET DETAIL ='), RAW.indexOf('= PLAN DETAIL ='));
    const label = longest([...market.matchAll(/measRow\(dash, r, "([^"]+)"/g)].map((m) => m[1]));
    for (const planOn of [false, true]) for (const blkChart of [false, true]) for (const entryLive of [false, true]) for (const atrStopOn of [false, true]) all.warning.push(ev(expr('chartTxt'), { planOn, blkChart, entryLive, atrStopOn }));
    const warning = longest(all.warning);
    check(anoms.length === 6 && fires.length === 6 && feeds.length === 3, `every source of these rows is found: ${anoms.length} measures, ${fires.length} events, ${feeds.length} feeds`);
    note(`longest warning, ${warning.length}: ${warning}`);
    for (const k of ['WATCH', 'UNUSUAL NOW', 'WHAT CHANGED', 'EVENT']) {
      const t = longest(all[k]), n = t.length + (k === 'EVENT' ? label.length : 0);
      check(n < warning.length, `${k}: at most ${n} characters${k === 'EVENT' ? `, ${label.length} of them the label column` : ''}, the longest warning has ${warning.length} — "${t}"`);
    }
  }
}

export async function planChecks() {
  section('PANEL — the plan block does not grow the table');
  {
    // THE PLAN BLOCK ITSELF, on hand-written bars where a run costs nothing: the
    // rows a full plan adds over "no plan", warnings aside. It was twelve before the
    // position and alert fields existed, and stays there.
    const PLAN_BLOCK_BEFORE = 12;
    const SHORT = {
      'ACTIVE': { entry: 1050, stop: 1020, curStop: 1030, stage: 'Active', target: 1200, alerts: true, alertR: true, posLev: 125 },
      'PLANNING, size capped': { entry: 990, stop: 989, eq: 100000, risk: 5, lev: 1, alerts: true, alertR: true, posLev: 125 },
    };
    for (const [name, o] of Object.entries(SHORT)) for (const mode of ['Plan detail', 'Market detail', 'Diagnostics']) {
      const on = await go(flat(1000, WARM), { ...o, mode });
      const off = await run(mk(flat(1000, WARM)), { source: bool(build({ ...o, mode }), 'Enable trade plan', false) });
      const body = (c) => { const t = readTable(c); return t.length - t.findIndex((l) => l.startsWith('BTC 4H CONTEXT')); };
      const d = body(on) - body(off), most = mode === 'Plan detail' ? PLAN_BLOCK_BEFORE : 0;
      check(d <= most, `${name}, margin and alerts on, ${mode}: the plan adds ${d} rows over no plan — no more than ${most}`);
      if (mode === 'Plan detail' && name !== 'ACTIVE') check(/REQUIRED LEVERAGE \|[^|]*margin [^|]*est\. liq/.test(panel(on)) && /SIZE CAPPED/.test(panel(on)) && /RECREATE ALERT IF EDITED/.test(panel(on)),
        'Plan detail PLANNING: margin and liquidation ride on the leverage row; the cap and the recreate-the-alert reminder are still shown');
    }
    const unmoved = await go(flat(1000, WARM), { entry: 1000, stop: 950, stage: 'Active', mode: 'Plan detail' });
    check(/STOP \| 950/.test(panel(unmoved)) && !/current/.test(panel(unmoved)) && /AT INITIAL/.test(panel(unmoved)), 'Plan detail: an unmoved stop is one price, marked AT INITIAL — not two stops');
    const tiny = await go(flat(60000, WARM, 300), { entry: 60000, stop: 58000, eq: 100, risk: 1, minQty: 0.001, mode: 'Plan detail' });
    check(/SIZE \| cannot be ordered/.test(panel(tiny)) && /BELOW MIN ORDER/.test(panel(tiny)), 'Plan detail: a size below the minimum is still said to be unorderable');
  }

  section('PLAN / ALERTS — trade plan and alert behaviour');

  // ===================================================================== 1 ==
  // OBSERVATION 1 — history latched the alert before the alert was live.
  // Bar WARM touches the manual entry on a HISTORICAL bar; the last bar — the
  // only one the runtime treats as realtime — crosses it again. That second
  // crossing is the first one anybody could have been told about.
  {
    const bars = [...flat(1000, WARM), [1000, 1012, 995, 1008], ...flat(1020, 3, 5), [1020, 1022, 1004, 1006]];
    const c = await go(bars, { entry: 1010, stop: 900, alerts: true });
    const m = planMsgs(c);
    check(m.length === 1 && /Entry crossed at 1,?010/.test(m[0]),
      `O1 an entry touched in loaded history still alerts when it is crossed in realtime (${m.length} delivered)`);
    const a = await go([...flat(1000, WARM), [1000, 1002, 948, 990], ...flat(990, 3, 5), [990, 992, 940, 945]],
      { entry: 1000, stop: 950, stage: 'Active', alerts: true });
    check(planMsgs(a).length === 1 && /Stop crossed/.test(planMsgs(a)[0] ?? ''),
      `O1 a stop wicked in history (and closed back above) still alerts when it is hit in realtime (${planMsgs(a).length} delivered)`);
  }

  // ===================================================================== 2 ==
  // OBSERVATION 2 — a gap over the level never "contained" it.
  for (const dir of ['Long', 'Short']) {
    const L = dir === 'Long';
    // Stop 950 / 1050. The last bar opens beyond it and never trades back.
    const gapBar = L ? [930, 935, 920, 925] : [1070, 1080, 1065, 1075];
    const c = await go([...flat(1000, WARM), gapBar], { dir, entry: 1000, stop: L ? 950 : 1050, stage: 'Active', alerts: true });
    const m = planMsgs(c);
    check(m.length === 1 && /Stop crossed at 1?,?0?9?50/.test(m[0]) && /gapped through/.test(m[0]),
      `O2 ${dir.toLowerCase()}: a bar that gaps clean over the stop is reported, and reported as a gap — "${m[0] ?? 'nothing delivered'}"`);
    const tBar = L ? [1120, 1130, 1115, 1125] : [880, 885, 870, 875];
    const t = await go([...flat(1000, WARM), tBar], { dir, entry: 1000, stop: L ? 950 : 1050, stage: 'Active', alerts: true });
    check(planMsgs(t).length === 1 && /Target crossed at 1?,?[0-9]+/.test(planMsgs(t)[0]),
      `O2 ${dir.toLowerCase()}: a gap over the 2R target is reported too`);
  }

  // ===================================================================== 3 ==
  // OBSERVATION 3 — a level that moves every bar re-armed every bar, and a
  // market-following entry is by definition inside its own bar.
  {
    const wander = [...flat(1000, WARM), ...Array.from({ length: 12 }, (_, i) => [1000 + i * 7, 1012 + i * 7, 996 + i * 7, 1007 + i * 7])];
    const c = await go(wander, { alerts: true, rtFrom: WARM }, { alertMode: 'historical' });
    check(planMsgs(c).length === 0,
      `O3 PLANNING with a market-following entry and an ATR stop sends nothing over 12 realtime bars (${planMsgs(c).length} sent)`);
    // Manual entry far from price + ATR stop: the stop moves every bar, the entry does not, nothing is crossed.
    const d = await go(wander, { entry: 2000, atr: true, dir: 'Short', alerts: true, rtFrom: WARM }, { alertMode: 'historical' });
    check(planMsgs(d).length === 0, `O3 an ATR stop moving under an untouched manual entry sends nothing (${planMsgs(d).length} sent)`);
    // ...and the manual entry itself still alerts, once, when price gets there.
    const e = await go([...wander, [1084, 1205, 1080, 1200], [1200, 1210, 1190, 1195]], { entry: 1150, stop: 900, alerts: true, rtFrom: WARM }, { alertMode: 'historical' });
    check(planMsgs(e).length === 1 && /Entry crossed at 1,?150/.test(planMsgs(e)[0]), `O3 ...while the manual entry alerts exactly once when it is crossed (${planMsgs(e).length} sent)`);
  }

  // ===================================================================== 4 ==
  // OBSERVATION 4 — several events in one bar. The Pine documentation says each
  // alert() call triggers the first time IT executes in the realtime bar, so
  // separate calls are not documented as lost; they are merged anyway so that
  // one bar is one message with the stop first. One bar here trades through the
  // stop (950), 1R (1050) and the target (1100).
  {
    const c = await go([...flat(1000, WARM), [1000, 1110, 940, 1000]], { entry: 1000, stop: 950, stage: 'Active', alerts: true, alertR: true });
    const m = planMsgs(c);
    check(m.length === 1, `O4 stop, 1R and target crossed in one bar arrive as ONE message (${m.length} delivered)`);
    const s = m[0] ?? '';
    check(s.indexOf('Stop crossed') >= 0 && s.indexOf('Stop crossed') < s.indexOf('Target crossed') && /1R crossed/.test(s) && /2R crossed/.test(s),
      `O4 the message lists every level, the stop first — "${s}"`);
    check(/ORDER UNKNOWN/.test(s), 'O4 a stop and a target in the same bar are marked as order unknown');
    check(/LONG/.test(s) && /entry 1,?000/.test(s) && /stop 950/.test(s) && /qty 0\.10* /.test(s),
      'O4 the message carries direction, entry, stop and quantity, so a stale server-side alert can be recognised');
    const only = await go([...flat(1000, WARM), [1000, 1010, 940, 960]], { entry: 1000, stop: 950, stage: 'Active', alerts: true });
    check(planMsgs(only).length === 1 && !/ORDER UNKNOWN/.test(planMsgs(only)[0]), 'O4 a stop alone carries no order caveat');
  }

  // ===================================================================== 5 ==
  // OBSERVATION 5 — an open position resized itself and its R moved.
  // The position: 0.2 filled at 1000.37, initial stop 950. Everything else is
  // varied; quantity and 1R may not move. 1R is recovered from live R, which is
  // (close - fill) / 1R by definition.
  {
    const bars = [...flat(1000, WARM), [1000, 1040, 990, 1030]];
    const pos = { entry: 1000.37, stop: 950, stage: 'Active', fillQty: 0.2 };
    const VARY = [
      ['baseline', {}], ['equity x50', { eq: 500000 }], ['equity /100', { eq: 100 }], ['risk 10%', { risk: 10 }],
      ['fixed cash risk', { riskCash: 5 }], ['max exposure 0.1x', { lev: 0.1 }], ['ATR stop switched on', { atr: true, rawStop: 950 }],
      ['ATR multiple 10', { atr: true, rawStop: 950, atrMult: 10 }], ['costs 0 / 200 bp', { entryBp: 0, exitBp: 200 }],
      ['current stop trailed to 1010', { curStop: 1010 }], ['current stop loosened to 900', { curStop: 900 }],
      ['quantity step 0.5', { step: 0.5 }], ['tick 5', { tick: 5 }],
    ];
    const seen = [];
    for (const [why, extra] of VARY) {
      const c = await go(bars, { ...pos, ...extra });
      const q = last(c, 't_qty'), R = (1030 - 1000.37) / last(c, 't_liveR');
      seen.push([why, q, R]);
    }
    const badQ = seen.filter(([, q]) => q !== 0.2), badR = seen.filter(([, , R]) => !near(R, 50.37));
    check(badQ.length === 0, `O5 ACTIVE quantity is the filled 0.2 under ${VARY.length} setting changes${badQ.length ? ' — moved by: ' + badQ.map(([w, q]) => `${w} → ${q}`).join('; ') : ''}`);
    check(badR.length === 0, `O5 ACTIVE 1R is |fill − initial stop| = 50.37 under the same changes${badR.length ? ' — moved by: ' + badR.map(([w, , R]) => `${w} → ${R}`).join('; ') : ''}`);
    const fillKept = await go(bars, { ...pos, tick: 5 });
    check(last(fillKept, 't_entry') === 1000.37, `O5 the average fill is used as typed, never snapped to the tick (${last(fillKept, 't_entry')})`);

    const noQty = await go(bars, { ...pos, fillQty: 0 });
    check(bser(noQty, 'needFill').at(-1) === 1 && !Number.isFinite(last(noQty, 't_qty')) && /FILL PRICE AND QUANTITY/.test(panel(noQty)),
      'O5 an open position with no quantity asks for one — the planned size is not substituted');
    const noFill = await go(bars, { ...pos, rawEntry: '0.0' });
    check(bser(noFill, 'needFill').at(-1) === 1 && !Number.isFinite(last(noFill, 't_qty')), 'O5 ...and so does one with no fill price');

    // The four ACTIVE figures are separate numbers. Stop trailed above the fill.
    const tr = await go(bars, { ...pos, curStop: 1010 });
    const t = truth({ ...pos, curStop: 1010 }, 1030);
    check(near(last(tr, 't_actRisk'), t.lossAtStop) && t.lossAtStop > 0, `O5 initial risk is the simulated loss at the INITIAL stop (${t.lossAtStop.toFixed(4)})`);
    check(near(last(tr, 'k_stopPnl'), t.atStopNow) && t.atStopNow > 0, `O5 the result at the CURRENT stop is separate, and a trailed stop is a profit (+${t.atStopNow.toFixed(4)})`);
    check(near(last(tr, 't_liveR'), t.liveR) && near(last(tr, 't_pnlNet'), t.pnlNet), 'O5 live R and live net P&L are the other two, each against simulation');
    check(bser(tr, 'planOK').at(-1) === 1, 'O5 a current stop beyond the fill on the profitable side is a valid plan, not a wrong-side stop');
    const p = panel(tr);
    check(/^INITIAL RISK \| \$/m.test(p) && /^AT STOP NOW \| \+\$/m.test(p) && /^NET P&L \| [+-]\$\d+ \| gross \+[\d.]+R/m.test(p), 'O5 the panel shows all four, each under its own label');
  }

  // ===================================================================== 6 ==
  // OBSERVATION 6 — "net" P&L was once the gross one. The switch that caused it is
  // gone; that both fees are charged in every money figure is still checked.
  for (const dir of ['Long', 'Short']) {
    const o = { dir, entry: 1000, stop: dir === 'Long' ? 950 : 1050, stage: 'Active', fillQty: 0.5, entryBp: 4, exitBp: 6 };
    const c = await go([...flat(1000, WARM), [1000, 1040, 990, 1030]], o);
    const t = truth(o, 1030);
    check(near(last(c, 't_pnlNet'), t.pnlNet) && Math.abs(t.pnlNet - t.pnlGross) > 0.4,
      `O6 ${dir.toLowerCase()}: net P&L still pays both fees (${t.pnlNet.toFixed(4)} net vs ${t.pnlGross.toFixed(4)} gross; got ${last(c, 't_pnlNet')})`);
    check(near(last(c, 't_bePx'), t.be) && t.be !== 1000, `O6 ${dir.toLowerCase()}: break-even still includes them (${t.be.toFixed(4)})`);
    check(near(last(c, 't_actRisk'), t.lossAtStop), `O6 ${dir.toLowerCase()}: so does the estimated loss at the stop (${t.lossAtStop.toFixed(4)})`);
  }

  // ===================================================================== 7 ==
  // OBSERVATION 7 — |distance| made "through the stop" read as "away from it".
  for (const dir of ['Long', 'Short']) {
    const L = dir === 'Long';
    const o = { dir, entry: 1000, stop: L ? 950 : 1050, stage: 'Active' };
    const c = await go([...flat(1000, WARM), L ? [1000, 1001, 920, 925] : [1000, 1080, 999, 1075]], o);
    check(near(last(c, 't_toStopR'), -0.5), `O7 ${dir.toLowerCase()}: half an R THROUGH the stop is −0.50R, not +0.50R (got ${last(c, 't_toStopR')})`);
    check(/THROUGH by 0\.50?R/.test(panel(c)), `O7 ${dir.toLowerCase()}: and the panel says THROUGH`);
  }

  // The same defect on the other side: distance-to-target was an absolute value
  // too, so a position half an R PAST its target read as half an R short of it.
  for (const dir of ['Long', 'Short']) {
    const L = dir === 'Long';
    // Target 2R: 1100 / 900. The last bar closes 0.5R beyond it.
    const o = { dir, entry: 1000, stop: L ? 950 : 1050, stage: 'Active' };
    const c = await go([...flat(1000, WARM), L ? [1000, 1130, 999, 1125] : [1000, 1001, 870, 875]], o);
    check(near(last(c, 't_toTargetR'), -0.5), `O7 ${dir.toLowerCase()}: half an R PAST the target is −0.50R, not +0.50R (got ${last(c, 't_toTargetR')})`);
    check(/^TARGET \| [^|]*\| REACHED/m.test(panel(c)), `O7 ${dir.toLowerCase()}: and the panel says REACHED`);
    // Short of the target it is still the plain positive distance.
    const b = await go([...flat(1000, WARM), L ? [1000, 1060, 999, 1050] : [1000, 1001, 940, 950]], o);
    check(near(last(b, 't_toTargetR'), 1) && near(last(b, 't_toStopR'), 2) && near(last(b, 't_liveR'), 1),
      `O7 ${dir.toLowerCase()}: at +1R the target is 1R ahead, the stop 2R behind and live R is +1 (${last(b, 't_toTargetR')} / ${last(b, 't_toStopR')} / ${last(b, 't_liveR')})`);
  }

  // ===================================================================== 8 ==
  // OBSERVATION 8 — size came from unrounded prices, and from no order step.
  {
    const bars = [...flat(60000, WARM, 300)];
    for (const dir of ['Long', 'Short']) {
      const L = dir === 'Long';
      const o = { dir, entry: 60000.37, stop: L ? 58000.11 : 62000.11, eq: 25000, risk: 2, tick: 0.5, step: 0.001 };
      const c = await go(bars, o), t = truth(o, 60000);
      check(last(c, 't_entry') === 60000.5 && last(c, 't_stop') === (L ? 58000 : 62000.5),
        `O8 ${dir.toLowerCase()}: entry snaps to the nearest tick and the stop AWAY from entry (${last(c, 't_entry')} / ${last(c, 't_stop')})`);
      check(near(last(c, 't_qty'), t.qty) && near(t.qty / 0.001, Math.round(t.qty / 0.001)),
        `O8 ${dir.toLowerCase()}: the size is computed from the snapped prices and floored to the 0.001 step (${t.qty.toFixed(3)}; got ${last(c, 't_qty')})`);
      check(near(last(c, 't_actRisk'), t.lossAtStop) && t.lossAtStop <= 500 + 1e-9,
        `O8 ${dir.toLowerCase()}: risk is recomputed from the stepped size and never exceeds the 500 budget (${t.lossAtStop.toFixed(4)})`);
      const p = panel(c);
      check(p.includes(L ? '58000.00' : '62000.50') && p.includes('60000.50') && near(last(c, 't_rskBot'), L ? 58000 : 60000.5) && near(last(c, 't_rskTop'), L ? 60000.5 : 62000.5),
        `O8 ${dir.toLowerCase()}: the panel and the drawing show those same prices`);
    }
    // HALF A TICK GOES UP, every time. 57999.95 / 0.1 is 579999.4999… in binary,
    // and plain rounding sent it down to 57999.9 while 60000.25 on a 0.5 tick went
    // up. The stop is not rounded this way at all: it goes away from the entry.
    for (const dir of ['Long', 'Short']) {
      const L = dir === 'Long';
      const c = await go(flat(58500, WARM, 300), { dir, entry: 58500, rawEntry: 58500.05, stop: L ? 57000 : 60000, rawStop: L ? 57000.05 : 60000.05, target: L ? 59999.95 : 56999.95, rawTarget: L ? 59999.95 : 56999.95, eq: 25000, risk: 2, tick: 0.1, step: 0.001 });
      check(near(last(c, 't_entry'), 58500.1, 1e-12) && near(last(c, 'k_tgtPx'), L ? 60000 : 57000, 1e-12) && near(last(c, 't_stop'), L ? 57000 : 60000.1, 1e-12),
        `O8 ${dir.toLowerCase()}: on a 0.1 tick, half a tick rounds up for the entry and the target (${last(c, 't_entry')} / ${last(c, 'k_tgtPx')}), and the stop still goes away from the entry (${last(c, 't_stop')})`);
    }
    // On-tick prices are not moved by the conservative rounding.
    const on = await go(bars, { entry: 60000, stop: 58000.5, tick: 0.5 });
    check(last(on, 't_stop') === 58000.5, 'O8 a stop already on the tick is left where it is');

    // Below the minimum: no executable quantity is shown at all.
    const small = { entry: 60000, stop: 58000, eq: 100, risk: 1, minQty: 0.001 };
    const s = await go(bars, small);
    check(!Number.isFinite(last(s, 't_qty')) && bser(s, 'qtyTooSmall').at(-1) === 1, 'O8 a size below the minimum order yields no quantity');
    check(/BELOW MINIMUM ORDER/.test(panel(s)) && /cannot be placed/.test(panel(s)) && !/^(SIZE|LOSS AT STOP) \|/m.test(panel(s)),
      'O8 ...and the panel says it cannot be placed instead of printing a SIZE row');
    // Exchange step unknown: said, and the user's own step is honoured.
    const unk = await go(bars, { entry: 60000, stop: 58000, sym: { ticker: 'BTCUSDT', mincontract: NaN } });
    check(/STEP UNKNOWN/.test(panel(unk)), 'O8 with no step from the exchange the size is labelled STEP UNKNOWN');
    const own = await go(bars, { entry: 60000, stop: 58000, eq: 25000, risk: 2, step: 0.01 });
    const tOwn = truth({ entry: 60000, stop: 58000, eq: 25000, risk: 2, step: 0.01 }, 60000);
    check(near(last(own, 't_qty'), tOwn.qty) && !/STEP UNKNOWN/.test(panel(own)), `O8 a user-supplied step is applied (${tOwn.qty.toFixed(2)})`);
  }

  // ===================================================================== 9 ==
  // OBSERVATION 9 — a custom target on the wrong side just disappeared.
  for (const dir of ['Long', 'Short']) {
    const L = dir === 'Long';
    const c = await go(flat(1000, WARM), { dir, entry: 1000, stop: L ? 950 : 1050, target: L ? 980 : 1020 });
    const p = panel(c);
    check(/wrong side/.test(p) && new RegExp(`must be ${L ? 'above' : 'below'} entry`).test(p),
      `O9 ${dir.toLowerCase()}: a custom target on the wrong side is named as one, with the side it must be on`);
    check(Number.isFinite(last(c, 't_qty')) && !Number.isFinite(last(c, 't_tgtGrossR')), `O9 ${dir.toLowerCase()}: the plan still sizes; only the target is unused`);
  }

  // ================================================================ matrix ==
  // Long/Short × Planning/Active × two cost settings × normal/gap, each
  // against the simulated truth, with a tick and a step in force.
  section('PLAN — direction × stage × costs × bar shape, against simulated trades');
  for (const dir of ['Long', 'Short']) for (const stage of ['Planning', 'Active']) for (const [entryBp, exitBp] of [[3, 7], [0, 0]]) for (const shape of ['normal', 'gap']) {
    const L = dir === 'Long';
    const lastBar = shape === 'normal' ? [1000, 1024, 992, L ? 1018.5 : 985.5] : (L ? [930, 936, 921, 927.5] : [1070, 1079, 1064, 1072.5]);
    const o = { dir, stage, entry: 1000.2, stop: L ? 950.3 : 1049.7, eq: 20000, risk: 1.5, entryBp, exitBp, tick: 0.5, step: 0.001, fillQty: 0.337, curStop: stage === 'Active' ? (L ? 960.2 : 1040.3) : 0 };
    const c = await go([...flat(1000, WARM), lastBar], o), close = lastBar[3], t = truth(o, close);
    const F = [['t_entry', t.entry], ['t_stop', t.stop], ['k_stopNow', t.stopNow], ['t_qty', t.qty], ['t_actRisk', t.lossAtStop], ['k_stopPnl', t.atStopNow],
      ['t_pnlNet', t.pnlNet], ['t_pnlGross', t.pnlGross], ['t_liveR', t.liveR], ['t_toStopR', t.toStopR], ['t_bePx', t.be], ['t_target', t.target]];
    const bad = F.filter(([k, w]) => !near(last(c, k), w));
    check(bad.length === 0, `${dir} · ${stage} · costs ${entryBp}/${exitBp} bp · ${shape} — ${F.length} quantities match${bad.length ? ': ' + bad.map(([k, w]) => `${k} got ${last(c, k)} want ${w}`).join('; ') : ''}`);
  }

  // =============================================================== extreme ==
  // Nothing here may print NaN, a negative quantity or an infinity, or throw.
  section('PLAN — degenerate and extreme inputs');
  {
    const EXT = [
      ['stop 0 (unset)', { entry: 1000, rawStop: '0.0', stop: 1 }],
      ['manual entry 0', { rawEntry: '0.0', entry: 1000, stop: 950 }],
      ['stop equal to entry', { entry: 1000, stop: 1000 }],
      ['stop one tick from entry, 10% risk, 10x cap', { entry: 1000, stop: 999.5, tick: 0.5, risk: 10, lev: 10 }],
      ['equity 1', { entry: 1000, stop: 950, eq: 1, minQty: 0.001 }],
      ['ATR multiple 10 on a short', { dir: 'Short', atr: true, atrMult: 10 }],
      ['ATR stop that would be below zero', { atr: true, atrMult: 10, entry: 20 }],
      ['short whose 2R/3R would be below zero', { dir: 'Short', entry: 1000, stop: 1600, tgtR: 20 }],
      ['costs at the 200 bp ceiling', { entry: 1000, stop: 950, entryBp: 200, exitBp: 200 }],
      ['active, quantity 0', { entry: 1000, stop: 950, stage: 'Active', fillQty: 0 }],
      ['active, current stop far through price', { entry: 1000, stop: 950, stage: 'Active', curStop: 5000 }],
      ['active, enormous quantity', { entry: 1000, stop: 950, stage: 'Active', fillQty: 1e9 }],
      ['leverage 1x long (no liquidation above zero)', { entry: 1000, stop: 950, posLev: 1 }],
      ['leverage 125x, stop beyond liquidation', { entry: 1000, stop: 950, posLev: 125 }],
      ['target on the wrong side', { entry: 1000, stop: 950, target: 900 }],
      ['step larger than the size', { entry: 1000, stop: 950, step: 1000 }],
    ];
    for (const mode of ['Decision', 'Plan detail']) for (const [why, o] of EXT) {
      let p = '', q = NaN, err = '';
      try { const c = await go([...flat(1000, WARM), [1000, 1010, 990, 1005]], { ...o, mode, alerts: true }); p = panel(c); q = last(c, 't_qty'); } catch (e) { err = String(e.message ?? e); }
      const ugly = /NaN|Infinity|∞|undefined/.test(p) || /(POSITION|SIZE) \|[^|]*-\d/.test(p);
      check(!err && !ugly && !(q < 0), `${mode}: ${why} — no NaN, no negative size, no infinity${err ? ' — threw ' + err : ugly ? ' — panel: ' + p.split('\n').filter((l) => /NaN|Infinity|-\d/.test(l)).join(' / ') : ''}`);
    }
    const zero = await go(flat(1000, WARM), { atr: true, atrMult: 10, entry: 20 });
    check(bser(zero, 'planOK').at(-1) !== 1 && bser(zero, 'needStop').at(-1) === 1, 'an ATR stop at or below zero is no stop: the plan asks for one instead of sizing against a negative price');
  }

  // ============================================================== leverage ==
  section('PLAN — optional margin and estimated liquidation');
  {
    const bars = flat(1000, WARM);
    const off = await go(bars, { entry: 1000, stop: 950 });
    check(!/LIQUIDATION|MARGIN/.test(panel(off)) && /levIn\s+= input\.float\(0\.0,/.test(RAW), 'off by default: no margin or liquidation row, and nothing else changes');
    for (const dir of ['Long', 'Short']) {
      const L = dir === 'Long', lev = 10, m = 0.005;
      const o = { dir, entry: 1000, stop: L ? 950 : 1050, eq: 10000, risk: 1, posLev: lev, mmr: 0.5 };
      const c = await go(bars, o), t = truth(o, 1000);
      // Independent derivation: find the price at which margin + P&L equals the
      // maintenance requirement, by bisection rather than by the closed form.
      const eqAt = (P) => 1000 / lev + (L ? P - 1000 : 1000 - P) - m * P;
      let lo = L ? 1 : 1000, hi = L ? 1000 : 3000;
      for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if ((eqAt(mid) > 0) === L) hi = mid; else lo = mid; }
      check(near(last(c, 'k_liqPx'), lo, 1e-9), `${dir.toLowerCase()} 10x, 0.5% maintenance: liquidation is where margin + P&L meets maintenance (${lo.toFixed(4)}; got ${last(c, 'k_liqPx')})`);
      check(near(last(c, 'k_margin'), t.qty * 1000 / lev), `${dir.toLowerCase()}: margin is notional / leverage (${(t.qty * 100).toFixed(4)})`);
      check(last(c, 'k_liqWarn') === 0, `${dir.toLowerCase()}: a stop inside the liquidation price raises no warning`);
      const w = await go(bars, { ...o, stop: L ? 880 : 1120 });
      check(last(w, 'k_liqWarn') === 1 && /BEYOND THE ESTIMATED LIQUIDATION/.test(panel(w)), `${dir.toLowerCase()}: a stop beyond it does, on the panel`);
      check(near(last(c, 't_qty'), t.qty), `${dir.toLowerCase()}: switching the estimate on does not change the size (${t.qty})`);
    }
  }

  await settleV8();
}

// =========================================================== alert state ====
export async function planAlertChecks() {
  section('PLAN ALERTS — history to realtime, timing, and once per level');
  {
    // ALREADY THROUGH AT LOAD. History closes below the stop; the realtime bar
    // is below it too. Nothing just happened, so nothing is sent — and it is said.
    const pre = await go([...flat(1000, WARM), [1000, 1001, 930, 935], [935, 940, 925, 930]], { entry: 1000, stop: 950, stage: 'Active', alerts: true });
    check(planMsgs(pre).length === 0, `price already through the stop at load is not a new event (${planMsgs(pre).length} sent)`);
    check(last(pre, 'k_preStop') === 1 && /already through the stop when this loaded/.test(panel(pre)) && /THROUGH by/.test(panel(pre)), '...and the panel reports it');

    // RE-ARMED BY A CLOSE BACK INSIDE. Through at load is not through for ever:
    // once a REALTIME bar closes back on the untouched side, the level is live
    // again and the next crossing is a new event — sent once, like any other.
    // Checked in both timings; offline each bar is one execution, so what differs
    // between them here is only that the same rule holds.
    for (const intrabar of [false, true]) for (const dir of ['Long', 'Short']) {
      const L = dir === 'Long', when = intrabar ? 'intrabar' : 'bar close';
      // Stop 950 / 1050. History ends through it. Realtime: still through; closes
      // back inside (its own range still spans the stop); crosses again; recovers;
      // crosses a second time.
      const m = (a) => (L ? a : a.map((x) => 2000 - x)).sort((x, y) => x - y);
      const bar = (o, h, l, c) => { const [lo, hi] = m([l, h]); return [L ? o : 2000 - o, hi, lo, L ? c : 2000 - c]; };
      const seq = [...flat(1000, WARM), bar(1000, 1001, 925, 930),
        bar(930, 940, 925, 935), bar(935, 965, 930, 960), bar(960, 962, 940, 945), bar(945, 970, 940, 965), bar(965, 966, 930, 935)];
      const o = { dir, entry: 1000, stop: L ? 950 : 1050, stage: 'Active', alerts: true, intrabar, rtFrom: WARM + 1 };
      const still = await go(seq.slice(0, WARM + 2), o, { alertMode: 'historical' });
      check(planMsgs(still).length === 0 && last(still, 'k_preStop') === 1, `${when} · ${dir.toLowerCase()}: through the stop at load and still through — nothing sent, panel flag on`);
      const back = await go(seq.slice(0, WARM + 3), o, { alertMode: 'historical' });
      check(planMsgs(back).length === 0 && last(back, 'k_preStop') === 0 && !/already through/.test(panel(back)),
        `${when} · ${dir.toLowerCase()}: the bar that closes back inside sends nothing itself and clears the flag (flag ${last(back, 'k_preStop')})`);
      const again = await go(seq, o, { alertMode: 'historical' });
      const sent = planMsgs(again);
      check(sent.length === 1 && /Stop crossed/.test(sent[0] ?? ''), `${when} · ${dir.toLowerCase()}: the next crossing of the stop IS sent, once, across two further crossings (${sent.length} sent)`);

      // Target 1100 / 900 with 1R and 2R behind price at load, 3R ahead of it.
      const fav = [...flat(1000, WARM), bar(1000, 1125, 995, 1120), bar(1120, 1125, 1030, 1040), bar(1040, 1160, 1035, 1155), bar(1155, 1160, 1030, 1040), bar(1040, 1160, 1035, 1155)];
      const f = await go(fav, { ...o, alertR: true }, { alertMode: 'historical' });
      const fm = planMsgs(f);
      check(fm.length === 1 && ['Target crossed', '1R crossed', '2R crossed', '3R crossed'].every((w) => fm[0].includes(w)),
        `${when} · ${dir.toLowerCase()}: target, 1R and 2R through at load re-arm the same way and are sent once with 3R (${fm.length} sent${fm[0] ? ': ' + fm[0].split(' | ')[0].split(' · ').slice(3).join(' · ') : ''})`);
    }
    // A FORMING bar back inside the stop re-arms nothing: only a close does.
    {
      const nowSlot = Math.floor(Date.now() / H4) * H4;
      const seq = [...flat(1000, WARM), [1000, 1001, 925, 930], [930, 965, 925, 960]];
      const forming = await go(seq, { entry: 1000, stop: 950, stage: 'Active', alerts: true, intrabar: true }, { t0: nowSlot - (seq.length - 1) * H4 });
      check(last(forming, 'k_preStop') === 1 && planMsgs(forming).length === 0, 'intrabar: a forming bar trading back inside the stop does not re-arm it — only its close can');
    }

    // HISTORY NEVER COUNTS. 30 historical bars cross the stop and the target
    // repeatedly; the counters stay at zero until realtime starts.
    const churn = [...flat(1000, WARM), ...Array.from({ length: 30 }, (_, i) => (i % 2 ? [1000, 1110, 990, 1000] : [1000, 1010, 940, 1000]))];
    const h = await go(churn, { entry: 1000, stop: 950, stage: 'Active', alerts: true, alertR: true, rtFrom: churn.length + 5 }, { alertMode: 'historical' });
    check(last(h, 't_alFire') === 0 && last(h, 't_alSup') === 0 && planMsgs(h).length === 0, 'thirty historical crossings change no alert state: nothing sent, nothing latched, nothing counted');

    // ONCE PER LEVEL in a realtime stream: the stop is crossed on three
    // realtime bars; one message, two suppressions.
    const osc = [...flat(1000, WARM), [1000, 1010, 940, 1000], [1000, 1010, 945, 1000], [1000, 1010, 948, 1000]];
    const o1 = await go(osc, { entry: 1000, stop: 950, stage: 'Active', alerts: true, rtFrom: WARM - 1 }, { alertMode: 'historical' });
    check(planMsgs(o1).length === 1 && last(o1, 't_alFire') === 1 && last(o1, 't_alSup') === 2, `price oscillating across an unchanged stop alerts once (${planMsgs(o1).length} sent, ${last(o1, 't_alSup')} suppressed)`);
    // A different level later is a different message.
    const seq = [...flat(1000, WARM), [1000, 1060, 990, 1050], [1050, 1110, 1040, 1100], [1100, 1105, 940, 945]];
    const o2 = await go(seq, { entry: 1000, stop: 950, stage: 'Active', alerts: true, alertR: true, rtFrom: WARM - 1 }, { alertMode: 'historical' });
    const m2 = planMsgs(o2);
    check(m2.length === 3 && /^[^|]*1R crossed/.test(m2[0]) && /Target crossed/.test(m2[1]) && /Stop crossed/.test(m2[2]) && !/ORDER UNKNOWN/.test(m2.join('')),
      `1R, then the target, then the stop on three bars are three messages in that order (${m2.length})`);

    // TIMING. The last bar is made genuinely unconfirmed by ending the series in
    // the current 4H slot, so its close time is in the future. It OPENED AFTER THE
    // LOAD (the script loads on the flat bar before it), so its wick is something
    // that happened while the alert was running. The same wick on the bar the
    // script loaded on is planLoadChecks.
    const nowSlot = Math.floor(Date.now() / H4) * H4;
    const wick = [...flat(1000, WARM), [1000, 1010, 940, 1000]];
    const t0 = nowSlot - (wick.length - 1) * H4;
    const closeMode = await go(wick, { entry: 1000, stop: 950, stage: 'Active', alerts: true }, { t0 });
    check(planMsgs(closeMode).length === 0, 'BAR CLOSE (default): a forming bar that opened after the load and has wicked through the stop sends nothing yet');
    const tickMode = await go(wick, { entry: 1000, stop: 950, stage: 'Active', alerts: true, intrabar: true }, { t0 });
    check(planMsgs(tickMode).length === 1 && /intrabar$/.test(planMsgs(tickMode)[0]), 'INTRABAR: the same forming bar, opened after the load, alerts as soon as the level trades');
    const closed = await go(wick, { entry: 1000, stop: 950, stage: 'Active', alerts: true });
    check(planMsgs(closed).length === 1 && /bar close$/.test(planMsgs(closed)[0]), 'BAR CLOSE: once that bar has closed, the wick IS reported — a stop order would have filled on it');
    check(/alertWhen = input\.string\(AL_CLOSE,/.test(RAW), 'bar close is the default timing');

    // STRUCTURE. What these declarations do between ticks is run in planLoadChecks.
    const LATCHES = ['sentEntry', 'sentStop', 'sentTgt', 'sentR1', 'sentR2', 'sentR3'];
    check(LATCHES.every((n) => new RegExp(`^varip bool ${n}\\s+= false$`, 'm').test(RAW)),
      'all six once-per-level latches are varip, so a realtime rollback cannot re-arm them between ticks');
    const body = RAW.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
    const sec20 = body.slice(body.indexOf('varip array<int> alStat'), body.indexOf('bgLum'));
    check((sec20.match(/\balert\(/g) ?? []).length === 1, 'the plan section has exactly one alert() call — one evaluation, one message');
    check(/^alEval\s+= alRT and \(alIntrabar or barstate\.isconfirmed\)$/m.test(RAW) && /^alRT\s+= barstate\.isrealtime$/m.test(RAW),
      'every alert condition is gated on a realtime bar');
    check(/ALERTS ON/.test(panel(closed)) && /recreate the alert after ANY change/.test(panel(closed)), 'the panel tells the user to recreate the alert after any change');
    check(!/MAX LOSS/i.test(body), 'the words "max loss" appear nowhere in the script');
    check(/a gap or slippage loses more/.test(panel(closed)) && /excl\. funding/.test(panel(closed)), 'the panel says a stop can fill worse than its price, and that funding is not included');
    note('NOT VERIFIED OFFLINE: delivery by a server-side alert. See TRADINGVIEW-VALIDATION.md.');
  }

  await settleV8();
}

// Its own section, like planDecisionChecks, to keep each process short: a run costs
// more the later it comes in one.
export async function planNonStdChecks() {
  section('PLAN — a non-standard chart: nothing live, nothing sent, nothing sized from it');
  {
    // A NON-STANDARD CHART. Its bars never traded at the prices they show, so nothing
    // live is computed from them and no plan alert is sent. The same bars on a
    // standard chart do both.
    for (const dir of ['Long', 'Short']) for (const [stage, re, lastBar] of [['Planning', /Entry crossed/, [990, 1010, 980, 1005]], ['Active', /Stop crossed/, dir === 'Long' ? [1000, 1010, 940, 960] : [1000, 1060, 990, 1040]]]) {
      const o = { dir, stage, entry: 1000, stop: dir === 'Long' ? 950 : 1050, alerts: true }, bars = [...flat(990, WARM, 5), lastBar];
      const std = await go(bars, o), ns = await go(bars, { ...o, nonStd: true }), p = panel(ns);
      check(planMsgs(std).length === 1 && re.test(planMsgs(std)[0]) && Number.isFinite(last(std, 't_pnlNet')), `${dir} ${stage}: on a standard chart the crossing alerts and live P&L is computed`);
      check(planMsgs(ns).length === 0 && /ALERTS IDLE · none are sent on a non-standard chart/.test(p), `${dir} ${stage}, non-standard chart: no plan alert is sent, and the panel says so (${planMsgs(ns).length} sent)`);
      check(/^Non-standard chart type/.test(p.split('\n')[1]) && ['t_pnlNet', 't_pnlGross', 't_liveR', 't_toStopR', 't_toTargetR', 't_toEntryR'].every((k) => !Number.isFinite(last(ns, k))) && !/NaN|(NET P&L|PRICE→ENTRY) \| [+-]/.test(p),
        `${dir} ${stage}, non-standard chart: warned about, with no live P&L or distance`);
      check(['t_qty', 't_actRisk', 't_bePx', 't_stop', 't_target'].every((k) => last(ns, k) === last(std, k)), `${dir} ${stage}, non-standard chart: size, risk and levels from the typed prices are unchanged`);
    }

    // ...and no quantity comes from a synthetic price: the market price as entry, or an
    // ATR stop. Both levels typed is the one way to size there (checked above).
    for (const dir of ['Long', 'Short']) for (const mode of ['Decision', 'Plan detail']) {
      const typed = { dir, mode, entry: 1000, stop: dir === 'Long' ? 950 : 1050, alerts: true };
      for (const [why, o, from] of [
        ['ATR stop, typed entry', { ...typed, atr: true }, 'an ATR stop'],
        ['market entry, typed stop', { ...typed, entry: 0 }, 'the market price'],
        ['market entry, ATR stop', { ...typed, entry: 0, atr: true }, 'the market price or an ATR stop'],
      ]) {
        const ns = await go(flat(1000, WARM), { ...o, nonStd: true }), std = await go(flat(1000, WARM), o), p = panel(ns);
        check(['t_qty', 't_actRisk', 't_bePx', 't_target'].every((k) => !Number.isFinite(last(ns, k))) && bser(ns, 'planFatal').at(-1) === 1 && !/^(SIZE|LOSS AT STOP) \|/m.test(p)
          && p.includes(`nothing is sized from ${from}. Switch to a normal candle chart, or type both entry and stop.`) && last(std, 't_qty') > 0,
          `${dir} ${mode}, non-standard chart, ${why}: not sized, with the reason and what to do; sized on a normal chart`);
      }
    }
  }
  await settleV8();
}

// ====================================================== the plan screens ==
export async function planDecisionChecks() {
  section('PLAN — the Decision screens: order, height and warnings');
  {
    // Labels in order. Hand-written bars carry no daily history, so the data
    // warning is on throughout; it is one of the warnings under test.
    const split = (c) => { const t = readTable(c), at = t.findIndex((l) => /^BTC 4H CONTEXT|^(LONG|SHORT) · /.test(l)); return { warn: t.slice(0, at), body: t.slice(at).map((l) => l.split(' | ')[0]), text: t.join('\n'), last: t.at(-1) }; };
    const PLANNING = ['ENTRY', 'STOP', 'TARGET', 'SIZE', 'LOSS AT STOP', 'COST / BREAKEVEN'], ACTIVE = ['NET P&L', 'STOP', 'TARGET', 'SIZE', 'INITIAL RISK', 'AT STOP NOW', 'COST / BREAKEVEN'];
    for (const dir of ['Long', 'Short']) {
      const L = dir === 'Long', b = { dir, entry: 1000, stop: L ? 950 : 1050, alerts: true, posLev: 5 };
      for (const [stage, extra, rowsWanted] of [
        ['Planning', {}, [...PLANNING, 'PRICE→ENTRY', 'MARGIN / LIQUIDATION']],
        ['Planning', { entry: 0, posLev: null }, PLANNING],
        ['Active', {}, [...ACTIVE, 'MARGIN / LIQUIDATION']],
        ['Active', { posLev: null }, ACTIVE],
      ]) {
        const s = split(await go(flat(1000, WARM), { ...b, stage, ...extra }));
        const want = [`${dir.toUpperCase()} · ${stage.toUpperCase()}`, ...rowsWanted, 'MARKET', '30D RANGE', STATEMENT];
        check(s.body.join(' / ') === want.join(' / ') && want.length <= 12 && s.warn.length === 1, `${want[0]}${extra.posLev === null ? ', no leverage' : ''}: ${s.body.length} rows in the agreed order${s.body.join() === want.join() ? '' : ' — got ' + s.body.join(' / ')}`);
      }
      // EVERY WARNING, all that can be true at once, above the plan and in order.
      const m = (p) => (L ? p : 2000 - p), bars = [...flat(1000, WARM), [1000, 1001, 899, 900].map(m)].map(([o, h, l, c]) => [o, Math.max(h, l), Math.min(h, l), c]);
      const DATA = /^DATA ISSUE/, BTC = /^Chart is not BTC/, STD = /^Non-standard chart type/, THRU = /^PRICE IS AT OR THROUGH YOUR STOP, by /, PRE = /^Price was already through the stop/, LIQ = /^STOP IS AT OR BEYOND THE ESTIMATED LIQUIDATION/, MIN = /^BELOW MINIMUM ORDER/, CAP = /^SIZE CAPPED/;
      const all = { dir, entry: 1000, stop: m(950), posLev: 125, nonBtc: true, lev: 0.1, eq: 100, risk: 10, step: 1 };
      for (const [why, o, want] of [
        ['Planning, price through the stop', all, [DATA, BTC, THRU, LIQ, MIN, CAP]],
        ['Planning, non-standard chart', { ...all, nonStd: true }, [DATA, BTC, STD, LIQ, MIN, CAP]],
        ['Active, price through the stop, no alerts', { ...all, stage: 'Active' }, [DATA, BTC, THRU, LIQ]],
        ['Active, loaded with price through the stop', { ...all, stage: 'Active', alerts: true, rtFrom: bars.length }, [DATA, BTC, THRU, PRE, LIQ]],
        ['Active, non-standard chart', { ...all, stage: 'Active', nonStd: true }, [DATA, BTC, STD, LIQ]],
      ]) {
        for (const mode of ['Decision', 'Market detail', 'Plan detail', 'Diagnostics']) {
          const s = split(await go(bars, { ...o, mode }));
          check(s.warn.length === want.length && want.every((re, i) => re.test(s.warn[i])) && s.last === STATEMENT, `${dir} · ${why} · ${mode}: all ${want.length} warnings come first, in order, and the statement is still last${s.warn.length === want.length ? '' : ' — got ' + s.warn.join(' / ')}`);
        }
      }
    }
    check(/dash := table\.new\([^\n]*bgcolor = color\.new\(chart\.bg_color, 0\)/.test(RAW), 'the panel background is opaque');
    for (const [draw, on, full] of [['Off', 0, 0], ['Entry, stop, target', 1, 0], ['Full', 1, 1]]) {
      const c = await go(flat(1000, WARM), { entry: 1000, stop: 950, draw });
      check(last(c, 'k_vizOn') === on && last(c, 'k_vizFull') === full && Number.isFinite(last(c, 't_rskTop')) === !!on, `drawing "${draw}": plan ${on ? 'drawn' : 'not drawn'}, break-even and R lines ${full ? 'drawn' : 'not drawn'}`);
    }
    check(['lnBE', 'lnR1', 'lnR2', 'lnR3'].every((h) => new RegExp(`${h}\\s+:= lvlLine\\(${h},\\s+lineL, vizFull \\?`).test(RAW)), 'break-even and the three R lines are the ones "Full" adds');
  }

  // ========================================================= correctness ==
  section('PLAN — zero ATR, tick noise and impossible leverage');
  {
    // Bars with no range at all: ATR(14) is exactly 0.
    for (const mode of ['Decision', 'Plan detail']) for (const stage of ['Planning', 'Active']) {
      const p = panel(await go(flat(1000, WARM, 0), { entry: 1000, stop: 950, stage, mode }));
      check(!/Infinity|NaN|∞/.test(p) && (mode === 'Decision' || /5\.00% · ATR n\/a/.test(p)), `ATR 0, ${stage}, ${mode}: the stop distance is a percentage and no infinite ATR multiple is shown`);
    }
    const z = await go(flat(1000, WARM, 0), { atr: true });
    check(/ATR STOP CANNOT BE COMPUTED/.test(panel(z)) && !/wrong side/.test(panel(z)) && !Number.isFinite(last(z, 't_qty')), 'ATR 0 with the ATR stop on: said to be impossible to compute, not called a stop on the wrong side');

    // A stop ON the tick stays there. At 200,000 on a 0.01 tick p / mtick is 2e7,
    // where the noise of one subtraction is larger than a fixed 1e-9. Bars of
    // half-range r make ATR 2r, so a 1.5 ATR stop is entry -/+ 3r: on the tick.
    for (const [dir, p, r, stop] of [['Long', 200000.08, 100.13, 199699.69], ['Long', 200000.08, 100.19, 199699.51], ['Short', 200000.01, 100.13, 200300.40], ['Short', 200000.01, 101.63, 200304.90]]) {
      const c = await go(flat(p, WARM, r), { dir, entry: p, atr: true, tick: 0.01 });
      check(near(last(c, 't_stop'), stop, 1e-12), `${dir.toLowerCase()}, 0.01 tick at 200,000: a stop that lands on the tick is not pushed one further (${stop}; got ${last(c, 't_stop')})`);
    }
    // The runs above cannot show the noise: the offline runtime rounds what a function
    // returns to ten decimals, and TradingView does not. So the three shipped rounding
    // expressions are also evaluated here in plain float64, on the same kind of stop.
    {
      const fn = (name) => new Function('p', 'mtick', 'TICK_REL', `return ${RAW.match(new RegExp(`^${name}\\(p\\)\\s*=> na\\(p\\) or not tickOK \\? p : (.*)$`, 'm'))[1].replace(/math\./g, 'Math.')}`);
      const rel = +(RAW.match(/^TICK_REL = (\S+)$/m)?.[1] ?? 0), [near_, down, up] = ['rt', 'rtDn', 'rtUp'].map(fn);
      let n = 0, moved = 0;
      for (let c = 20000001; c < 20004000; c += 7) for (let rc = 10001; rc < 10400; rc += 2) {
        const p = c / 100, r = rc / 100, atr = (p + r) - (p - r), at = (x) => Math.round(x / 0.01);
        n += 1;
        if (at(down(p - 1.5 * atr, 0.01, rel)) !== c - 3 * rc || at(up(p + 1.5 * atr, 0.01, rel)) !== c + 3 * rc || at(near_(p + 1.5 * atr, 0.01, rel)) !== c + 3 * rc) moved += 1;
      }
      check(n > 100000 && moved === 0, `0.01 tick at 200,000, unrounded arithmetic: none of ${n} computed stops that land on the tick is moved off it (${moved} moved)`);
    }
    // Finer still, a typed price is enough.
    const fine = await go(flat(150100, WARM, 30), { entry: 150100, stop: 150000, rawStop: 150000.004, tick: 0.001 });
    check(near(last(fine, 't_stop'), 150000.004, 1e-13), `0.001 tick: a typed stop on the tick stays where it was typed (${last(fine, 't_stop')})`);
    const off = await go(flat(200000, WARM, 300), { entry: 200000, stop: 199000, rawStop: 199000.019, tick: 0.01 });
    check(near(last(off, 't_stop'), 199000.01, 1e-12), `...while one between ticks still goes away from the entry (${last(off, 't_stop')})`);

    // 1/leverage at or under the maintenance rate: liquidated as it opens.
    for (const dir of ['Long', 'Short']) for (const mode of ['Decision', 'Plan detail']) {
      const o = { dir, entry: 1000, stop: dir === 'Long' ? 950 : 1050, mode, posLev: 50 };
      const bad = await go(flat(1000, WARM), { ...o, mmr: 2 }), ok = await go(flat(1000, WARM), { ...o, mmr: 1.9 });
      check(!Number.isFinite(last(bad, 'k_liqPx')) && last(bad, 'k_liqWarn') === 0 && /INCOMPATIBLE: 50(\.0+)?x posts 2(\.0+)?% margin, maintenance needs 2(\.0+)?%/.test(panel(bad)) && !/none above zero/.test(panel(bad)),
        `${dir.toLowerCase()} 50x with 2% maintenance, ${mode}: called incompatible, with no liquidation price`);
      check(Number.isFinite(last(ok, 'k_liqPx')) && !/INCOMPATIBLE/.test(panel(ok)), `${dir.toLowerCase()} 50x with 1.9% maintenance, ${mode}: a liquidation price is shown`);
    }
  }

  await settleV8();
}

// ==================================================== load, ticks, rollback ==
// Several updates of one bar, with rollback — see runLive. `load` is the forming
// bar as it was when the script loaded; its wicks are from before that.
// How the runtime may show the forming bar at the load: run as history first
// (what TradingView documents), or not seen until its first realtime update.
const HOWS = ['seen as history', 'first seen live'];
const live = async (hist, load, ticks, o, how = HOWS[0], onTick) => {
  const slot = Math.floor(Date.now() / H4) * H4;
  const row = (b, k) => mk([b], slot + k * H4)[0];
  const past = mk(hist, slot - hist.length * H4);
  const first = how === HOWS[0] ? [] : [{ row: row(load, 0) }];
  const c = await runLive(how === HOWS[0] ? [...past, row(load, 0)] : past,
    [...first, ...ticks.map(({ b, k = 0, ...t }) => ({ row: row(b, k), ...t }))], { source: build({ alerts: true, ...o }), closes: o.closes, onTick: onTick && ((c, i) => onTick(c, i - first.length)) });
  const sent = c.sent.slice(first.length).map((m) => m.filter((x) => / · (PLANNING|ACTIVE) · /.test(x)));
  return { c, sent, n: sent.map((m) => m.length).join(','), early: c.sent.slice(0, first.length).flat().length };
};
const H = flat(60000, WARM, 50);
const long = { entry: 60000, stop: 59000, stage: 'Active' }, short = { dir: 'Short', entry: 60000, stop: 61000, stage: 'Active' };

export async function planLoadChecks() {
  section('PLAN ALERTS — the bar the script loaded on, tick by tick');
  // [name, settings, load bar with the old wick, a price through the level, a later bar that gaps over it, message]
  const up = [60000, 61200, 59950, 60300], dn = [60000, 60050, 58800, 59700];
  const CASES = [
    ['long, stop 59000', long, [60000, 60250, 58500, 60200], 58900, [58800, 58900, 58700, 58850], /Stop crossed at 59000/],
    ['short, stop 61000', short, [60000, 61500, 59750, 59800], 61100, [61200, 61300, 61100, 61150], /Stop crossed at 61000/],
    ['long, stop moved to 60500', { ...long, curStop: 60500, hist: 60800 }, [60800, 61050, 60200, 61000], 60400, [60300, 60350, 60250, 60300], /Stop crossed at 60500/],
    ['short, stop moved to 59500', { ...short, curStop: 59500, hist: 59200 }, [59200, 59800, 58950, 59000], 59600, [59700, 59750, 59650, 59700], /Stop crossed at 59500/],
    ['long, target 61000', { ...long, target: 61000 }, up, 61100, [61300, 61400, 61250, 61300], /Target crossed at 61000/],
    ['short, target 59000', { ...short, target: 59000 }, dn, 58900, [58700, 58750, 58600, 58700], /Target crossed at 59000/],
    ['long, 1R/2R/3R', { ...long, target: 70000, alertR: true }, [60000, 63200, 59950, 60300], 63100, [63300, 63400, 63250, 63300], /1R crossed at 61000.*2R crossed at 62000.*3R crossed at 63000/],
    ['short, 1R/2R/3R', { ...short, target: 50000, alertR: true }, [60000, 60050, 56800, 59700], 56900, [56700, 56750, 56600, 56700], /1R crossed at 59000.*2R crossed at 58000.*3R crossed at 57000/],
    ['planning, entry 60500 above price', { entry: 60500, stop: 59000 }, [60000, 60700, 59950, 60200], 60600, [60800, 60900, 60750, 60800], /Entry crossed at 60500/],
    ['planning, entry 59500 below price', { dir: 'Short', entry: 59500, stop: 61000 }, [60000, 60050, 59300, 59800], 59400, [59200, 59250, 59100, 59200], /Entry crossed at 59500/],
  ];
  for (const [name, { hist, ...o }, load, thru, gap, re] of CASES) for (const intrabar of [false, true]) {
    const h = hist ? flat(hist, WARM, 50) : H, when = intrabar ? 'intrabar' : 'bar close', at = (c) => [...load.slice(0, 3), c];
    for (const how of HOWS) {
      // The old wick is on the bar at every update and at its close; then a new bar gaps over the level.
      const r = await live(h, load, [{ b: load }, { b: load, confirmed: true }, { b: gap, k: 1, isnew: true }, { b: gap, k: 1, confirmed: true }], { ...o, intrabar }, how);
      const m = r.sent.flat().join('');
      check(r.early === 0 && r.n === (intrabar ? '0,0,1,0' : '0,0,0,1') && re.test(m) && (/gapped through/.test(m) || /1R/.test(m)),
        `${when} · ${name} · ${how}: a wick from before the load sends nothing, the next bar's gap is sent once (${r.early ? 'sent at load; ' : ''}${r.n})`);
    }
    const r = await live(h, load, [{ b: load }, { b: at(thru) }, { b: load }, { b: at(thru) }, { b: load, confirmed: true }], { ...o, intrabar });
    const m = r.sent.flat().join('');
    check(r.n === (intrabar ? '0,1,0,0,0' : '0,0,0,0,1') && re.test(m) && !/gapped/.test(m), `${when} · ${name}: traded through AFTER the load, inside the old wick, and back — sent once (${r.n})`);
  }

  // THROUGH AT THE LOAD, though the last bar before it closed inside.
  for (const intrabar of [false, true]) for (const how of HOWS) for (const L of [true, false]) {
    const m = (b) => (L ? b : [120000 - b[0], 120000 - b[2], 120000 - b[1], 120000 - b[3]]);
    const o = { ...(L ? long : short), intrabar }, load = m([60000, 60050, 58700, 58800]);
    const tag = `${intrabar ? 'intrabar' : 'bar close'} · ${L ? 'long 58800 under a 59000' : 'short 61200 over a 61000'} stop at the load · ${how}`;
    const back = m([60000, 60250, 58700, 60200]), again = m([60200, 60250, 58850, 58900]);
    let said = false;
    const r = await live(H, load, [{ b: load }, { b: back, confirmed: true }, { b: again, k: 1, isnew: true }, { b: again, k: 1, confirmed: true }], o, how,
      (c, i) => { if (i === 0) said = last(c, 'k_preStop') === 1 && /already through the stop when this loaded/.test(panel(c)); });
    check(r.sent[0].length + r.early === 0 && said, `${tag}: nothing sent, and the panel says so`);
    check(r.n === (intrabar ? '0,0,1,0' : '0,0,0,1') && last(r.c, 'k_preStop') === 0, `${tag}: after a close back inside the next crossing is sent once (${r.n})`);
  }
  // The same for the target and the R ladder, all four behind price at the load.
  for (const intrabar of [false, true]) for (const L of [true, false]) {
    const m = (b) => (L ? b : [120000 - b[0], 120000 - b[2], 120000 - b[1], 120000 - b[3]]);
    const o = { ...(L ? long : short), target: L ? 61500 : 58500, alertR: true, intrabar }, load = m([60000, 63200, 59950, 63100]);
    const back = m([60000, 63200, 59950, 60200]), again = m([60200, 63200, 60100, 63100]);
    const r = await live(H, load, [{ b: load }, { b: load }, { b: back, confirmed: true }, { b: again, k: 1, isnew: true }, { b: again, k: 1, confirmed: true }], o);
    check(r.n === (intrabar ? '0,0,0,1,0' : '0,0,0,0,1') && /Target crossed.*1R crossed.*2R crossed.*3R crossed/.test(r.sent.flat()[0]),
      `${intrabar ? 'intrabar' : 'bar close'} · ${L ? 'long' : 'short'}: target and 1R/2R/3R already behind price at the load send nothing until a close back inside, then once (${r.n})`);
  }
  {
    const load = [58800, 60250, 58700, 60200], h = [...H, [60000, 60010, 58700, 58800]];
    for (const how of HOWS) {
      const r = await live(h, load, [{ b: load, confirmed: true }], long, how);
      check(r.sent.flat().length + r.early === 0 && last(r.c, 'k_preStop') === 0, `the last bar closed through the stop but price is back inside at the load · ${how}: not flagged, nothing sent`);
    }
  }

  // BETWEEN THE LOAD AND THE FIRST UPDATE, and between two updates.
  for (const L of [true, false]) {
    const m = (b) => (L ? b : [120000 - b[0], 120000 - b[2], 120000 - b[1], 120000 - b[3]]);
    const o = { ...(L ? long : short), intrabar: true }, dir = L ? 'long' : 'short', load = m([60000, 60250, 58500, 60200]);
    const a = await live(H, load, [{ b: m([60000, 60250, 58500, 58900]) }], o);
    check(a.n === '1' && last(a.c, 'k_preStop') === 0, `${dir}: inside at the load and through on the first update — a crossing, not "already through" (${a.n})`);
    const b = await live(H, load, [{ b: load }, { b: m([60000, 60250, 58300, 60100]) }], { ...o, stop: L ? 58400 : 61600 });
    check(b.n === '0,1', `${dir}: the bar makes a new extreme through the stop between two updates and is back inside — sent (${b.n})`);
    const c = await live(H, load, [{ b: m([58800, 58900, 58700, 58850]), k: 1, isnew: true }], o);
    check(c.n === '1' && /gapped through/.test(c.sent[0][0]), `${dir}: no update until the next bar opens, gapped over the stop — sent (${c.n})`);
  }

  // ON THE MANUAL ENTRY AT THE LOAD.
  {
    const o = { entry: 60500, stop: 59000, intrabar: true }, load = [60000, 60700, 59950, 60500], at = (c) => ({ b: [...load.slice(0, 3), c] });
    const a = await live(H, load, [at(60500), at(60550), at(60500), at(60520)], o);
    check(a.n === '0,0,0,0', `price on the manual entry at the load, then only above it: not a crossing (${a.n})`);
    const b = await live(H, load, [at(60500), at(60550), at(60450), at(60550)], o);
    check(b.n === '0,0,1,0', `...then through to the other side: sent once (${b.n})`);
  }

  // ONCE PER LEVEL ACROSS ROLLBACKS. A bar that opened after the load, updated
  // again and again with every level inside its range. Each latch must survive the
  // rollback before the next update; declared `var`, it re-sends on every one.
  {
    const quiet = [60000, 60050, 59950, 60000], bars = (...b) => b.map((x, i) => ({ b: x, k: 1, isnew: i === 0 }));
    const O = { ...long, target: 60800, alertR: true, intrabar: true };
    const a = await live(H, quiet, bars([60000, 60850, 59990, 60850], [60000, 61100, 59990, 60000], [60000, 62100, 59990, 60000], [60000, 63100, 59990, 60000], [60000, 63100, 58900, 58900], [60000, 63100, 58900, 60000], [60000, 63100, 58900, 58900]), O);
    const one = ['Target', '1R', '2R', '3R', 'Stop'];
    check(a.n === '1,1,1,1,1,0,0' && one.every((w, i) => a.sent[i][0].includes(`${w} crossed`) && one.every((v, j) => j === i || !a.sent[i][0].includes(`${v} crossed`))),
      `one bar, seven updates: target, 1R, 2R, 3R and stop are each sent on the update that crossed them and never again (${a.n})`);
    const e = await live(H, quiet, bars([60000, 60600, 59990, 60600], [60000, 60600, 59990, 60400], [60000, 60600, 59990, 60600]), { entry: 60500, stop: 59000, intrabar: true });
    check(e.n === '1,0,0', `one bar, three updates across the manual entry: sent once (${e.n})`);
  }
  // THE PANEL AFTER AN UPDATE is the one drawn by that update, not the one that was
  // on screen at the load. And the counters outlive the rollback between updates.
  for (const intrabar of [false, true]) {
    const at = (c) => [60000, 60900, 59950, c], seen = [];
    await live(H, at(60000), [{ b: at(60100) }, { b: at(60400) }, { b: at(60800), confirmed: true }, { b: [60800, 60850, 60200, 60300], k: 1, isnew: true }], { ...long, fillQty: 1, intrabar }, HOWS[0],
      (c) => seen.push(+panel(c).match(/^NET P&L \| [^|]* \| gross [+-][\d.]+R \/ \+\$([\d,]+)/m)?.[1].replace(',', '')));
    check(seen.join() === '100,400,800,300', `${intrabar ? 'intrabar' : 'bar close'}: after each update the panel shows that update's gross P&L (${seen.join()})`);
  }
  {
    const thru = [60000, 60050, 58900, 58950], count = [];
    const r = await live(H, [60000, 60050, 59950, 60000], [{ b: thru }, { b: thru }, { b: thru, confirmed: true }, { b: thru, k: 1, isnew: true }, { b: thru, k: 1 }, { b: thru, k: 1, confirmed: true }], { ...long, intrabar: true }, HOWS[0],
      (c) => count.push(`${last(c, 't_alFire')}/${last(c, 't_alSup')}`));
    check(r.n === '1,0,0,0,0,0' && count.join() === '1/0,1/0,1/1,1/1,1/1,1/2', `intrabar: the message sent on the first update stays counted after the rollback, and a repeat is counted once per bar (sent/repeats ${count.join()})`);
  }
  note('Rollback is modelled from its documentation, not recorded from TradingView. See TRADINGVIEW-VALIDATION.md.');
  await settleV8();
}

// What TradingView reports for each symbol, read on live charts: type, currency, base,
// point value, mincontract, expiry — and what the plan must do with it. `null` is
// blocked: a USD-quoted derivative may be coin-margined, and nothing reported tells.
const EXP = Date.UTC(2027, 2, 26), DEFAULT = ['BTC default step', 0.001], TV_STEP = (x) => ['UNCONFIRMED TradingView step', x];
const INSTRUMENTS = [
  ['BINANCE:BTCUSD.P', 'crypto', 'USD', 'BTC', 1, 0.000001, NaN, null],
  ['BYBIT:BTCUSD.P', 'crypto', 'USD', 'BTC', 1, 0.001, NaN, null],
  ['OKX:BTCUSD.P', 'crypto', 'USD', 'BTC', 1, 0.000001, NaN, null],
  ['BITMEX:BTCUSD.P', 'crypto', 'USD', 'BTC', 1, 0.000001, NaN, null],
  ['BINANCE:BTCUSDH2027', 'crypto', 'USD', 'BTC', 1, 0.000001, EXP, null],
  ['BYBIT:BTCUSDH2027', 'crypto', 'USD', 'BTC', 1, 0.001, EXP, null],
  ['COINBASE:BTCUSD.P', 'crypto', 'USD', 'BTC', 1, 0.000001, NaN, null],
  ['CME:BTC1!', 'futures', 'USD', 'BTC', 5, 0.000001, NaN, null],
  ['BINANCE:BTCUSDT.P', 'crypto', 'USDT', 'BTC', 1, 0.000001, NaN, DEFAULT],
  ['BYBIT:BTCUSDT.P', 'crypto', 'USDT', 'BTC', 1, 0.001, NaN, DEFAULT],
  ['OKX:BTCUSDT.P', 'crypto', 'USDT', 'BTC', 1, 0.000001, NaN, DEFAULT],
  ['BINANCE:BTCUSDC.P', 'crypto', 'USDC', 'BTC', 1, 0.000001, NaN, DEFAULT],
  ['BINANCE:ETHUSDT.P', 'crypto', 'USDT', 'ETH', 1, 0.0001, NaN, TV_STEP(0.0001)],
  ['COINBASE:BTCUSD', 'crypto', 'USD', 'BTC', 1, 0.000001, NaN, TV_STEP(0.000001)],
  ['BITSTAMP:BTCUSD', 'crypto', 'USD', 'BTC', 1, 0.000001, NaN, TV_STEP(0.000001)],
  ['BINANCE:BTCUSDT', 'crypto', 'USDT', 'BTC', 1, 0.00001, NaN, TV_STEP(0.00001)],
  ['BINANCE:ETHBTC', 'crypto', 'BTC', 'ETH', 1, 0.0001, NaN, TV_STEP(0.0001)],
  // Not read on a chart: the rule for a dated contract settled in USDT.
  ['a dated BTCUSDT contract', 'crypto', 'USDT', 'BTC', 1, 0.000001, EXP, DEFAULT, 'BTCUSDTH2027'],
];

// In processes of their own: planChecks and planLoadChecks are long already.
export async function planInstrumentChecks() {
  section('PLAN — which instruments are sized, by what TradingView reports for them');
  const bars = [...flat(48000, WARM, 100), [48000, 48500, 47950, 48450]], plan_ = { entry: 48400, stop: 47600, posLev: 10, alerts: true };
  let market = null;
  for (const [name, type, currency, basecurrency, pointvalue, mincontract, expiration_date, want, t = name.split(':').at(-1)] of INSTRUMENTS) {
    const sym = { ticker: t, type, currency, basecurrency, pointvalue, mincontract, expiration_date }, o = { ...plan_, sym };
    const c = await go(bars, o), d = panel(await go(bars, { ...o, mode: 'Plan detail', alerts: false })), p = panel(c), sent = planMsgs(c).length;
    // The market readings come from the reference symbol, whatever the chart is.
    const now = JSON.stringify(['t_refClose', 't_atr14', 't_px24', 't_oiChg24', 't_statPack', 't_dirPack'].map((k) => ser(c, k)));
    market ??= now;
    if (!want) {
      const why = pointvalue === 1 ? /^This USD contract may be coin-margined \(inverse\)\. .*cannot tell.*USDT or USDC contract/m : /^Non-linear instrument .* Point value 5/m;
      check(['t_qty', 't_actRisk', 't_pnlNet', 'k_stopPnl', 'k_liqPx', 'k_margin', 't_notional'].every((k) => !Number.isFinite(last(c, k))) && sent === 0 && why.test(p) && !/^(SIZE|LOSS AT STOP|MARGIN)/m.test(p) && /^PLAN \| .* \| BLOCKED$/m.test(d) && p.split('\n').every((l) => l.length <= 230) && now === market,
        `${name}: blocked — no size, loss or liquidation price, no plan alert, the reason in the warning, market readings unchanged (${p.split('\n').find((l) => why.test(l)) ?? `not blocked, ${last(c, 't_qty')}`})`);
    } else {
      const [src, step] = want, tr = truth({ ...o, step: 0 }, 48450), row = d.split('\n').find((l) => l.startsWith('SIZE |')) ?? '';
      check(near(last(c, 't_qty'), tr.qty) && near(tr.qty / step, Math.round(tr.qty / step), 1e-6) && Number(row.match(new RegExp(`${src} ([\\d.]+)`))?.[1]) === step && sent === 1 && !/coin-margined|Non-linear/.test(p) && now === market,
        `${name}: sized ${tr.qty.toFixed(6)}, a multiple of ${step}, the entry alert is sent, market readings unchanged (${row})`);
    }
  }
  const text = panel(await go(bars, { ...plan_, sym: { ticker: 'BTCUSD.P', currency: 'USD', mincontract: 0.000001 }, mode: 'Diagnostics' }));
  check(/^Instrument \| .* \| MAYBE INVERSE$/m.test(text), 'Diagnostics calls it MAYBE INVERSE, not non-linear: what it is cannot be read');
  const longest = readTable(await go(bars, { entry: 0, atr: true, nonStd: true })).find((l) => /^Non-standard chart type/.test(l)).length, mine = text.split('\n').find((l) => /^This USD contract/.test(l))?.length;
  check(mine <= longest, `the warning, ${mine} characters, is no longer than the longest one, ${longest}`);
  await settleV8();
}

export async function planStepChecks() {
  section('PLAN — the order step: which one is used, and where it comes from');
  // THE STEP WHEN NONE IS TYPED, by symbol. The first three are what TradingView
  // reports on live charts; Binance's perpetual takes 0.001, not the 0.000001 reported.
  {
    const P = { ticker: 'BTCUSDT.P', basecurrency: 'BTC' }, SPOT = { ticker: 'BTCUSDT', basecurrency: 'BTC' };
    const YOUR = /your step/, DEF = /BTC default step 0\.0010*$/, TV = /UNCONFIRMED TradingView step [\d.]+, check exchange/, NONE = /STEP UNKNOWN · unrounded/;
    for (const [why, sym, step, unit, src] of [
      ['Binance perpetual, reported 0.000001', { ...P, mincontract: 0.000001 }, 0, 0.001, DEF],
      ['Bybit perpetual, reported 0.001', { ...P, mincontract: 0.001 }, 0, 0.001, DEF],
      ['Binance spot, reported 0.00001', { ...SPOT, mincontract: 0.00001 }, 0, 0.00001, TV],
      ['BTC perpetual, coarser 0.01 reported', { ...P, mincontract: 0.01 }, 0, 0.01, TV],
      ['BTC perpetual, nothing reported', { ...P, mincontract: NaN }, 0, 0.001, DEF],
      ['BTC perpetual, 0 reported', { ...P, mincontract: 0 }, 0, 0.001, DEF],
      ['BTC spot, nothing reported', { ...SPOT, mincontract: NaN }, 0, null, NONE],
      ['BTC perpetual, finer step typed', { ...P, mincontract: 0.000001 }, 0.0001, 0.0001, YOUR],
      ['BTC perpetual, coarser step typed', { ...P, mincontract: 0.000001 }, 0.05, 0.05, YOUR],
      ['ETH perpetual, reported 0.01', { ticker: 'ETHUSDT.P', basecurrency: 'ETH', mincontract: 0.01 }, 0, 0.01, TV],
      ['ETHBTC perpetual, reported 0.00001', { ticker: 'ETHBTC.P', basecurrency: 'ETH', mincontract: 0.00001 }, 0, 0.00001, TV],
      ['ETH perpetual, nothing reported', { ticker: 'ETHUSDT.P', basecurrency: 'ETH', mincontract: NaN }, 0, null, NONE],
    ]) for (const [plan_, o] of [
      ['long', { entry: 48400, stop: 47600 }], ['short', { dir: 'Short', entry: 48400, stop: 49300 }],
      ['long, ATR stop', { entry: 48400, atr: true, stop: 47500 }], ['short, size capped', { dir: 'Short', entry: 48400, stop: 48500, lev: 1 }],
    ]) {
      // Flat bars of half-range 300: ATR is 600, so the 1.5 ATR stop is 900 away.
      const c = { ...o, sym, step, eq: 10000, risk: 1 }, t = truth(c, 48400), bars = flat(48400, WARM, 300);
      const d = await go(bars, { ...c, mode: 'Plan detail' }), det = panel(d), q = last(d, 't_qty');
      const row = (p) => p.split('\n').find((l) => l.startsWith('SIZE |')) ?? '';
      check(near(q, t.qty) && (!unit || Math.abs(q / unit - Math.round(q / unit)) < 1e-6) && last(d, 't_actRisk') <= 100 + 1e-9 && bser(d, 'capped').at(-1) === (o.lev ? 1 : 0)
        && src.test(row(det)),
        `step · ${why} · ${plan_}: ${t.qty.toFixed(6)}, ${unit ? `a multiple of ${unit}` : 'unrounded'}, risk within the budget, source shown (got ${q}; ${row(det)})`);
      if (plan_ !== 'long') continue;
      const dec = row(panel(await go(bars, c)));
      check(src === TV || src === NONE ? src.test(dec) : dec !== '' && !/step/i.test(dec), `step · ${why}, Decision: the step is mentioned only when it is unconfirmed or unknown (${dec})`);
    }
    // The case found on a live chart: this risk is far below one step.
    const tiny = { entry: 48400, stop: 47600, eq: 10, risk: 0.05 }, bars = flat(48400, WARM, 300);
    for (const mode of ['Decision', 'Plan detail']) {
      const c = await go(bars, { ...tiny, mode }), p = panel(c);
      check(/^BELOW MINIMUM ORDER · .*the default step is 0\.0010* BTC · cannot be placed · if your exchange takes less, type it in Quantity step$/m.test(p) && !Number.isFinite(last(c, 't_qty')) && (mode === 'Plan detail' || !/^(SIZE|LOSS AT STOP) \|/m.test(p)),
        `step · equity 10, risk 0.05%, ${mode}: BELOW MINIMUM ORDER, no size and no loss, and 0.001 is called the default (${p.split('\n').find((l) => /^BELOW/.test(l)) ?? 'no warning'})`);
    }
    // Plan detail keeps the row and the risk asked for, and claims no loss and no budget used.
    for (const [why, o, asked] of [['long', { ...tiny, eq: 10000, risk: 1, step: 1 }, 100], ['short', { ...tiny, dir: 'Short', stop: 49300, eq: 90, risk: 0.9 }, 1], ['size capped as well', { ...tiny, eq: 10000, risk: 1, step: 1, lev: 0.1 }, 100]]) {
      const p = panel(await go(bars, { ...o, mode: 'Plan detail' })), row = p.split('\n').find((l) => l.startsWith('LOSS AT STOP |')) ?? '';
      check(/^BELOW MINIMUM ORDER/m.test(p) && row === `LOSS AT STOP | no order can be placed  (asked $${asked}) | NO ORDER`, `step · below one step, ${why}, Plan detail: no order to lose on, and the risk asked for (${row})`);
    }
    const typed = panel(await go(bars, { ...tiny, step: 0.0001 })), eth = panel(await go(bars, { ...tiny, sym: { ticker: 'ETHUSDT.P', basecurrency: 'ETH', mincontract: 0.01 } }));
    check(/the smallest order is 0\.00010* BTC · cannot be placed$/m.test(typed) && /the smallest order is 0\.010* ETH \(TradingView, unconfirmed\) · cannot be placed$/m.test(eth), 'step · below a typed step, and below an unconfirmed one: each named for what it is');
    // 0.0005 BTC is a normal spot order and must not be blocked.
    const half = { entry: 48400, stop: 47600, rawStop: 47600, eq: 42.41, risk: 1, sym: { ...SPOT, mincontract: 0.00001 } };
    const s = await go(bars, half);
    check(near(last(s, 't_qty'), 0.0005) && !/BELOW MINIMUM/.test(panel(s)), `step · Binance spot: 0.0005 BTC is sized, not blocked (${last(s, 't_qty')})`);
    // An open position holds what it holds.
    const act = await go(bars, { entry: 48400, stop: 47600, stage: 'Active', fillQty: 0.0001234 });
    check(last(act, 't_qty') === 0.0001234 && !/BELOW MINIMUM|step/i.test(panel(act)), 'step · an open position keeps its typed quantity, finer than any step');
    // The alert says the size the panel says.
    const al = await go([...flat(48000, WARM, 100), [48000, 48500, 47950, 48450]], { entry: 48400, stop: 47600, alerts: true }), size = panel(al).match(/^SIZE \| ([\d.]+ BTC)/m)?.[1];
    check(planMsgs(al).length === 1 && /^0\.1170* BTC$/.test(size ?? '') && planMsgs(al)[0].includes(`qty ${size} |`), `step · the alert carries the panel's size (${size}; ${planMsgs(al)[0]})`);
    const dg = panel(await go(bars, { entry: 48400, stop: 47600, mode: 'Diagnostics' })), dn = panel(await go(bars, { entry: 48400, stop: 47600, mode: 'Diagnostics', sym: { ...P, mincontract: NaN } }));
    check(/TradingView mincontract 0\.0000010* · step used 0\.0010* /.test(dg) && /TradingView mincontract none · step used 0\.0010* /.test(dn), 'step · Diagnostics shows the reported value and the used one apart');
    // WIDTH. The longest warning is known to fit the pane on a live chart (see
    // planScreenChecks), so neither the new warning nor a whole row with a new text in
    // it may be longer. On Decision it fits its column as it was.
    const fits = readTable(await go(bars, { entry: 0, atr: true, nonStd: true })).find((l) => /^Non-standard chart type/.test(l)).length;
    const low = panel(await go(bars, tiny)).split('\n').find((l) => /^BELOW/.test(l)).length;
    check(low <= fits, `step · the longest BELOW MINIMUM ORDER warning, ${low} characters, is no longer than the longest warning, ${fits}`);
    const wide = { entry: 48400, stop: 47600, eq: 850000, risk: 1, posLev: 5, alerts: true, sym: { ...P, ticker: 'ETHUSDT.P', basecurrency: 'ETH', mincontract: 0.000001 } };
    for (const mode of ['Decision', 'Plan detail', 'Diagnostics']) {
      const cells = readTable(await go(bars, { ...wide, mode })).map((l) => l.split(' | ')), k = mode === 'Decision' ? 2 : 1, name = mode === 'Diagnostics' ? 'Instrument' : 'SIZE';
      const mine = cells.find((x) => x[0] === name)[k], other = cells.filter((x) => x[0] !== name && x.length > k).map((x) => x[k]).reduce((a, b) => (b.length > a.length ? b : a), '');
      const widest = (j) => Math.max(...cells.filter((x) => x.length > 1).map((x) => (x[j] ?? '').length)), [size, most] = mode === 'Decision' ? [mine.length, other.length] : [widest(0) + mine.length + widest(2), fits];
      check(size <= most, `step · ${mode}: the ${name} ${mode === 'Decision' ? 'text' : 'row with every column at its widest'}, ${size} characters, fits in ${most} ("${mine}")`);
    }
  }
  await settleV8();
}

export async function planRerunChecks() {
  section('ALERTS — a closing update that runs more than once');
  // The harness runs every alert test with one and with two closing executions (see
  // onceAndTwice). Here the number is written out, up to three. The close that makes a level ordinary again
  // is on a bar whose own range still reaches through it, so running that bar again
  // must not read as a crossing. The next bar's crossing is sent once.
  for (const intrabar of [false, true]) for (const L of [true, false]) for (const [what, o, load, back, gap, re, gapRe] of [
    ['stop', {}, [60000, 60050, 58700, 58800], [58800, 60250, 58700, 60200], [58800, 58900, 58700, 58850], /Stop crossed/, /Stop crossed at [\d.,]+ \(gapped through/],
    ['target, 1R, 2R and 3R', { target: 61500, alertR: true }, [60000, 63200, 59950, 63100], [63100, 63200, 59950, 60200], [63200, 63300, 63100, 63150], /Target crossed.*1R crossed.*2R crossed.*3R crossed/, /Target crossed at [\d.,]+ \(gapped through/],
  ]) {
    const m = (b) => (L ? b : [120000 - b[0], 120000 - b[2], 120000 - b[1], 120000 - b[3]]);
    const S = { ...(L ? long : short), ...o, ...(o.target && !L ? { target: 58500 } : {}), intrabar, closes: 1 };
    const thru = [60200, Math.max(60250, load[1]), load[2], load[3]], calm = [60200, 60250, 60150, 60200], tag = `${intrabar ? 'intrabar' : 'bar close'} · ${L ? 'long' : 'short'} · ${what}`;
    const close = { b: m(back), confirmed: true };
    for (const times of [1, 2, 3]) {
      const re0 = Array(times).fill(close), z = re0.map(() => 0);
      const a = await live(H, m(load), [{ b: m(load) }, ...re0, { b: m(calm), k: 1, isnew: true }, { b: m(thru), k: 1 }, { b: m(thru), k: 1, confirmed: true }, { b: m(thru), k: 2, isnew: true }, { b: m(thru), k: 2, confirmed: true }], S);
      check(a.n === [0, ...z, 0, ...(intrabar ? [1, 0] : [0, 1]), 0, 0].join() && re.test(a.sent.flat()[0]), `${tag}, closing update run ${times}x: the bar that re-arms sends nothing, the next crossing is sent once (${a.n})`);
      const g = await live(H, m(load), [{ b: m(load) }, ...re0, { b: m(gap), k: 1, isnew: true }, { b: m(gap), k: 1, confirmed: true }], S);
      check(g.n === [0, ...z, ...(intrabar ? [1, 0] : [0, 1])].join() && gapRe.test(g.sent.flat().at(-1)), `${tag}, closing update run ${times}x: the next bar opens beyond it — sent once, as a gap (${g.n})`);
    }
  }
  for (const intrabar of [false, true]) {
    const thru = [60000, 60050, 58900, 58950], twice = async (n) => {
      const c = (k) => Array(n).fill({ b: thru, k, confirmed: true });
      const r = await live(H, [60000, 60050, 59950, 60000], [{ b: thru }, ...c(0), { b: thru, k: 1, isnew: true }, ...c(1)], { ...long, intrabar, closes: 1 });
      return `${last(r.c, 't_alFire')}/${last(r.c, 't_alSup')}`;
    };
    const [one, three] = [await twice(1), await twice(3)];
    check(one === (intrabar ? '1/2' : '1/1') && three === one, `${intrabar ? 'intrabar' : 'bar close'}: running each closing update three times counts the same messages and repeats as once (${one}, ${three})`);
  }

  // TWO SEQUENCES SEEN ON A LIVE CHART, at made-up prices: the alert is created with
  // price through the stop, a later bar closes back inside after opening through it,
  // and the stop is crossed again. Only that last crossing is news.
  for (const [name, o, load, ...bars] of [
    ['short, back inside on the second bar', short, [61050, 61140, 61010, 61120], [61120, 61130, 60700, 60790], [60790, 60900, 60600, 60850], [60850, 61190, 60800, 60950]],
    ['long, back inside on the third bar', long, [58860, 58900, 58700, 58760], [58740, 59020, 58500, 58990], [58990, 59510, 58920, 59400], [59400, 59450, 59100, 59200], [59200, 59250, 58900, 59100]],
  ]) for (const times of [1, 2]) {
    const back = bars.length - 3, r = await live(H, load, [{ b: load }, { b: load, confirmed: true },
      ...bars.flatMap((b, i) => [{ b, k: i + 1, isnew: true }, ...Array(times).fill({ b, k: i + 1, confirmed: true })])], { ...o, intrabar: true, closes: 1 });
    const per = bars.map((_, i) => r.sent.slice(2 + i * (times + 1), 2 + (i + 1) * (times + 1)).flat().length);
    check(per.join() === bars.map((_, i) => (i === bars.length - 1 ? 1 : 0)).join() && r.sent.slice(0, 2).flat().length === 0 && /Stop crossed/.test(r.sent.flat()[0]) && !/gapped/.test(r.sent.flat()[0]),
      `${name}, closing update run ${times}x: nothing on bar ${back + 1} that re-arms it, one message when the stop is crossed again (messages per bar ${per.join()})`);
  }

  // MARKET ALERTS. One closing update makes one call to alert(), so running it again
  // must not make another. An event is put in by hand; the call keeps the frequency the
  // script gives it, which must be freq_all: under any other, the offline runtime hides a
  // second call and TradingView's choice between the two executions is not known.
  {
    const probe = (x) => rewrite(x, /^    \/\/ --- data health ---$/m, '    fire("PROBE")', 'market event');
    const b = [60000, 60050, 59950, 60000], slot = Math.floor(Date.now() / H4) * H4, at = (k) => mk([b], slot + k * H4)[0];
    const c = await runLive([...mk(H, slot - H.length * H4), at(0)], [{ row: at(0) }, ...Array(3).fill({ row: at(0), confirmed: true }), { row: at(1), isnew: true }, ...Array(2).fill({ row: at(1), confirmed: true })], { source: probe(build({})), closes: 1 });
    const n = c.sent.map((m) => m.filter((x) => /PROBE/.test(x)).length).join();
    check(n === '0,1,0,0,0,1,0', `market alert: one call per closed bar, however often its closing update runs (${n})`);
    const freq = [...new Set(c.alerts.filter((x) => /PROBE/.test(x.message)).map((x) => x.freq))].join();
    check(freq === 'alert.freq_all', `market alert: sent with alert.freq_all, so no frequency limit decides which closing execution counts (${freq})`);
  }
  await settleV8();
}
