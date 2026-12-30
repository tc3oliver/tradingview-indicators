// Shared offline test harness.
//
// PineTS runs the real main.pine on Node, but its bundled Binance provider only
// ever calls /klines — it cannot fetch BTCUSDT.P or _OI. Worse, when a plain
// array is the data source, request.security() on a SECOND symbol silently
// returns the chart's own series with no error, so a suite built that way would
// pass while testing nothing.
//
// Symbols are therefore served by a BaseProvider subclass reading a local
// dataset (synthetic by default — see tests/fixtures/synthetic.mjs). Cross-symbol request.security then resolves offline and
// honours lookahead and the [1] offset.

import { PineTS, BaseProvider } from 'pinets';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { instrument } from './build-instrumented.mjs';
import { DATA_URL, SHA_URL, sha256, decode as decodeRows } from './fixtures/synthetic.mjs';

export const SRC_URL = new URL('../main.pine', import.meta.url);
// RAW is the SHIPPED file, byte for byte. Every assertion about what the
// product contains — plot count, request count, absent test hooks, absent
// research vocabulary — is made against this and never against the
// instrumented build, because checking a ceiling on a file nobody pastes into
// TradingView would be checking nothing.
export const RAW = readFileSync(SRC_URL, 'utf8');
export const HASH = createHash('sha256').update(RAW).digest('hex');

// The two indicators this product replaces, frozen as fixtures. They are the
// only way the migration differential can be re-run after the original
// directories are deleted, which is the whole point of keeping them.
export const BASELINE_RADAR = readFileSync(new URL('./baseline/market-radar-v3.3.pine', import.meta.url), 'utf8');
export const BASELINE_PLANNER = readFileSync(new URL('./baseline/trade-risk-planner-v1.0.pine', import.meta.url), 'utf8');

// PineTS-only rewrites, applied to every run. Both are limitations of the
// offline runtime, not of the indicator:
// (a) PineTS implements request.security() by re-running the ENTIRE script in a
//     secondary context at the requested timeframe; TradingView evaluates only
//     the expression. The timeframe guard — correct on TradingView — would
//     therefore fire from inside the "1D" request. Only the runtime.error line
//     is removed; `tfOK` itself stays and is asserted.
// (b) the baseline used request.security_lower_tf for an estimated flow proxy,
//     which PineTS cannot serve and which this product dropped.
export const rewrite = (src, re, to, name) => {
  const next = src.replace(re, to);
  if (next === src) throw new Error(`rewrite "${name}" no longer matches its source — fix the harness`);
  return next;
};

export const stripGuard = (src) => rewrite(src, /if not tfOK\n\s+runtime\.error\([^\n]*\n/, '', 'tf guard');

// THE BUILD EVERY BEHAVIOURAL TEST RUNS. Production source, guard stripped for
// the offline runtime, plus the observation layer appended. The two are kept
// separate on purpose: RAW is what ships, BASE is what can be measured.
export const PROD = stripGuard(RAW);
export const BASE = instrument(PROD);

// The frozen v1.0 baselines carry their own hooks and are never instrumented —
// they are fixtures, not sources under development.
let baseline = stripGuard(BASELINE_RADAR);
baseline = rewrite(baseline,
  /\[perpUp, perpDn\] = request\.security_lower_tf\([^\n]*\n\[spotUp, spotDn\] = request\.security_lower_tf\([^\n]*\n/,
  'perpUp = array.new<float>(0)\nperpDn = array.new<float>(0)\nspotUp = array.new<float>(0)\nspotDn = array.new<float>(0)\n',
  'baseline lower-tf flow');
export const BASELINE = baseline;

export const setInput = (src, decl, from, to, name) =>
  rewrite(src, new RegExp(`input\\.${decl}\\(${from},`), `input.${decl}(${to},`, name);
// v1.1 froze the research-defined windows and thresholds into constants. They
// are no longer settings, so the suite substitutes them by rewriting the
// declaration — testable at other values without being tunable in production.
export const setConst = (src, name, v) =>
  rewrite(src, new RegExp(`^${name}(\\s*)= [^\\n]+$`, 'm'), `${name}$1= ${v}`, `const ${name}`);
// The offline runtime returns na for syminfo.pointvalue and syminfo.mintick (and
// for syminfo.mincontract on a symbol SYMBOLS below does not know), and always
// reports a standard chart. Each of those is
// read at exactly ONE site in main.pine, deliberately, so the value can be
// substituted there. What is
// under test is the GUARD, and the guard is downstream of the substitution.
export const symOverride = (src, name, expr) =>
  rewrite(src, new RegExp(`^(${name}\\s*)= syminfo\\.\\w+$`, 'm'), `$1= ${expr}`, `syminfo ${name}`);
export const chartStandard = (src, expr) =>
  rewrite(src, /^stdChart = chart\.is_standard$/m, `stdChart = ${expr}`, 'chart.is_standard');
export const asMode = (src, m) =>
  m === 'Decision' ? src : rewrite(src, /input\.string\("Decision", "Detail level"/, `input.string("${m}", "Detail level"`, `mode ${m}`);

// ------------------------------------------------------------ market data ---
// The default dataset is the committed synthetic one (tests/fixtures/), and it
// is verified against its checksum before a single bar is read: a truncated or
// edited file must stop the run, not quietly change what every test measures.
// BTC_DATA points the suite at another file instead — locally fetched exchange
// data, which is never committed and so has no checksum to check.
function loadRows() {
  if (process.env.BTC_DATA) return JSON.parse(readFileSync(process.env.BTC_DATA, 'utf8'));
  const buf = readFileSync(DATA_URL);
  const want = readFileSync(SHA_URL, 'utf8').split(/\s+/)[0];
  const got = sha256(buf);
  if (got !== want) {
    throw new Error(`tests/fixtures/btc-4h.synthetic.json is corrupt: sha256 ${got}, expected ${want}. ` +
      'Restore it with `git checkout -- tests/fixtures`, or rebuild it with `npm run fixture`.');
  }
  return decodeRows(JSON.parse(buf));
}
// Every bar of the dataset; `rows` is the window the suite runs on by default.
export const allRows = loadRows();
export const N_DEFAULT = +(process.env.BARS ?? 1500);
export const rows = allRows.slice(-N_DEFAULT).filter((r) => r.spotClose != null);

// Plan levels for the tests that pin them, DERIVED from the dataset. They used
// to be typed in (entry 60,000, stop 58,000), which was only a valid long plan
// while the market happened to trade above 58,000: once it did not, a live
// entry sat below its own stop and the plan was — correctly — voided.
// STOP is below every low in the window, so a long plan built on it is valid on
// every bar whatever the data does; the rest is laid out from it in the old
// proportions (a stop 1/30 under the entry, a target 2.5 stop distances above).
export const STOP = Math.floor(Math.min(...rows.map((r) => r.low)) * 0.95 / 100) * 100;
export const DIST = Math.max(100, Math.round(STOP / 29 / 100) * 100);
export const ENTRY = STOP + DIST;
export const TARGET = ENTRY + 2.5 * DIST;

// What TradingView itself reports for these symbols, read on a live chart. The
// perpetual's mincontract is finer than the 0.001 its exchange accepts. This
// provider used to leave mincontract out, so the script saw na, every planned size
// was unrounded, and no test could see a size the exchange refuses.
export const SYMBOLS = {
  'BTCUSDT.P': { basecurrency: 'BTC', mincontract: 0.000001 },
  'BTCUSDT': { basecurrency: 'BTC', mincontract: 0.00001 },
  'ETHUSDT': { basecurrency: 'ETH' },
};

const H4 = 4 * 3600_000;
const bar = (t, o, h, l, c, v) => ({
  openTime: t, open: o, high: h, low: l, close: c, volume: v, closeTime: t + H4 - 1,
  quoteAssetVolume: v * c, numberOfTrades: 1, takerBuyBaseAssetVolume: v / 2, takerBuyQuoteAssetVolume: (v / 2) * c, ignore: '0',
});
const flat = (t, x) => bar(t, x, x, x, x, 0);

// The chart runs on BTCUSDT.P so perp and spot are genuinely DIFFERENT series.
// A chart symbol of "BTCUSDT" collides with the stripped form of
// "BINANCE:BTCUSDT": spot silently resolves to the reference, premium becomes
// identically zero, and the suite passes while testing nothing. That trap was
// hit once during development; the guard in the suite keeps it shut.
export const CHART = 'BTCUSDT.P';
// A deliberately non-BTC chart series for the independence test: same bar times,
// completely different prices and volumes.
export const ALT = 'ETHUSDT';

export function buildSeries(src, { usdOI = false } = {}) {
  return {
    'BTCUSDT.P': src.map((r) => bar(r.t, r.open, r.high, r.low, r.close, r.volume)),
    'BTCUSDT': src.map((r) => bar(r.t, r.spotOpen, r.spotHigh, r.spotLow, r.spotClose, r.spotVolume)),
    'BTCUSDT.P_OI': src.map((r) => flat(r.t, usdOI ? r.oiValue : r.oi)),
    // Roughly ETH-shaped: ~1/30 of BTC, inverted intrabar shape, different
    // volume scale. Nothing about it may reach a context reading.
    [ALT]: src.map((r, i) => bar(r.t, r.open / 31 + i, r.high / 29 + i, r.low / 33 + i, r.close / 30 + i, r.volume * 7 + 11)),
  };
}

// One row per UTC day, from the 4H rows that exist in it: a day with a bar
// missing is still a day, and closes on the last bar it has.
export const dailyOf = (src) => {
  const out = [];
  for (const r of src) {
    const t = r.t - (r.t % (6 * H4)), d = out.at(-1);
    if (d?.t !== t) { out.push({ ...r, t }); continue; }
    for (const k of ['close', 'spotClose', 'oi', 'oiValue']) d[k] = r[k];
    for (const k of ['volume', 'spotVolume']) d[k] += r[k];
    d.high = Math.max(d.high, r.high); d.low = Math.min(d.low, r.low);
    d.spotHigh = Math.max(d.spotHigh, r.spotHigh); d.spotLow = Math.min(d.spotLow, r.spotLow);
  }
  return out;
};
export const dailySeries = (days) => Object.fromEntries(Object.entries(buildSeries(days)).map(([k, bars]) => [k, bars.map((b) => ({ ...b, closeTime: b.openTime + 6 * H4 - 1 }))]));

// The provider is TIMEFRAME-AWARE, and it has to be. This indicator requests 4H
// data from a chart that may be running at 1H, so a provider that returned the
// same array whatever timeframe was asked for would make the lower-timeframe
// tests pass while testing nothing at all — request.security(sym, "240") would
// hand back the chart's own bars and the "context is the previous completed 4H
// bar" claim would never be exercised. `byTf` maps a requested timeframe to its
// own series; anything unmapped falls back to 4H, and the runtime then builds the
// daily bars itself by counting six 4H bars. That is right only while no 4H bar
// is missing. A test that removes one, or a day, passes real daily bars in
// `byTf.D` (dailyOf below) and the request is served those.
export function makeProvider(byTf, opts = {}) {
  const lookup = (id, tf) => (byTf[tf] ?? byTf['240'])?.[String(id).split(':').pop()];
  return new (class extends BaseProvider {
    constructor() { super({ requiresApiKey: false, providerName: 'Local' }); }
    getSupportedTimeframes() { return new Set(['240', '60', '15', '5', ...(byTf.D ? ['D'] : [])]); }
    async _getMarketDataNative(id, tf) { return lookup(id, tf) ?? []; }
    async getSymbolInfo(id) {
      // A base-unit OI feed is not a currency amount, so TradingView reports
      // "NONE". oiCurrency lets a test claim otherwise and check the guard.
      const isOI = String(id).includes('_OI');
      return {
        ticker: id, name: id, type: 'crypto', currency: isOI ? (opts.oiCurrency ?? 'NONE') : 'USDT',
        basecurrency: 'BTC', timezone: 'Etc/UTC', minmov: 1, pricescale: 100,
        // opts.sym describes another chart symbol over the same bars.
        ...SYMBOLS[String(id).split(':').pop()], ...(isOI ? {} : opts.sym),
      };
    }
  })();
}

// `opts.byTf` supplies extra timeframes; without it the chart series is served
// for every request, which is correct when the chart already runs at 4H.
//
// The runtime is deterministic and nothing here writes to a finished run, so
// one input is run once per process and every check on it shares the result.
// The key is everything that reaches the runtime.
const ran = new Map();
export const run = (src, opts = {}) => {
  const key = createHash('sha256').update(JSON.stringify([src, { ...opts, source: opts.source ?? BASE }])).digest('hex');
  if (!ran.has(key)) ran.set(key, opts.alertMode && !opts.closes ? onceAndTwice((closes) => runOnce(src, { ...opts, closes })) : runOnce(src, opts));
  return ran.get(key);
};

// THE CLOSE OF A BAR IS EXECUTED TWICE. Measured on running TradingView alerts of this
// script: every confirmed bar, two executions a few milliseconds apart. varip state
// written by the first is there for the second. So every run whose alerts are read is
// done with one closing execution per bar and with two, and nothing may differ: not a
// message, a plotted value, a panel row or a varip value. opts.closes asks for one
// number of executions and no comparison. run.mjs reports the outcome as a check.
export const twice = { runs: 0, differ: [] };
const onceAndTwice = async (go) => {
  const [one, two] = [await go(1), await go(2)], a = stateOf(one), b = stateOf(two);
  const bad = Object.keys(a).filter((k) => a[k] !== b[k]);
  twice.runs += 1;
  // Any other frequency makes the offline runtime drop the second call, so the two runs
  // would agree whatever the script does. What TradingView does with it is not known.
  const limited = [...new Set(two.alerts.map((x) => x.freq))].filter((f) => f !== 'alert.freq_all');
  if (limited.length) twice.differ.push(`run ${twice.runs}: sent with ${limited.join(', ')}`);
  if (bad.length) twice.differ.push(`run ${twice.runs}: ${bad.map((k) => `${k} ${a[k].slice(0, 160)} / ${b[k].slice(0, 160)}`).join('; ')}`);
  return two;
};
const stateOf = (c) => ({
  messages: JSON.stringify(c.sent ?? c.alerts.map((x) => [x.bar_index, x.message])),
  panel: readTable(c).join('\n'),
  ...Object.fromEntries(Object.keys(c.plots).filter((k) => !k.startsWith('__')).map((k) => [k, JSON.stringify(ser(c, k))])),
  // loadAt is the clock at the load.
  ...Object.fromEntries(c.varip().filter(([k]) => !k.endsWith('_loadAt')).map(([k, s]) => [k, JSON.stringify(s.data.at(-1)?.array ?? s.data.at(-1) ?? null)])),
});

const runOnce = async (src, opts) => {
  const byTf = { '240': buildSeries(src, opts), ...(opts.byTf ?? {}) };
  const p = new PineTS(makeProvider(byTf, opts), opts.chart ?? CHART, opts.tf ?? '240', src.length);
  if (opts.alertMode) p.setAlertMode(opts.alertMode);
  if (!opts.closes) return p.run(opts.source ?? BASE);
  const source = opts.source ?? BASE;
  const held = keepVarip(p, source), execute = p._executeIterations.bind(p), init = p._initializeContext.bind(p);
  p._initializeContext = (...a) => { const c = init(...a); Object.defineProperty(c.pine.barstate, 'isrealtime', { get: () => true }); return c; };
  p._executeIterations = async (c, code, from, to) => {
    for (let k = from; k < to; k++) {
      const snap = p._snapshotVarState(c), undraw = plotMark(c);
      await execute(c, code, k, k + 1);
      // The first bar has no state before it to go back to.
      if (k === 0 || opts.closes < 2 || p.closeTime[k] > Date.now()) continue;
      undoBar(p, c, k, snap, undraw);
      await execute(c, code, k, k + 1);
    }
  };
  const ctx = await p.run(source);
  ctx.varip = () => held(ctx);
  return ctx;
};

// Bar k as it was before its execution, on the same data.
const undoBar = (p, c, k, snap, undraw) => {
  p._restoreVarState(c, snap);
  for (const s of new Set(Object.values(c.data))) if (Array.isArray(s?.data)) s.data.pop();
  for (const s of Array.isArray(c.result) ? [c.result] : Object.values(c.result ?? {})) if (Array.isArray(s)) s.pop();
  undraw();
  c.rollbackDrawings(k);
};

// Every execution adds a point to every plot. This cuts them back to where they were.
const plotMark = (c) => {
  const was = Object.values(c.plots).filter((x) => Array.isArray(x.data)).map((x) => [x.data, x.data.length]);
  return () => { for (const [d, n] of was) d.length = n; };
};

// The offline runtime can undo a bar and run it again, but rolls `varip` back
// like `var`. Here every name the SOURCE declares varip keeps its value, which is
// the one difference Pine defines between them — so declaring one `var` instead
// changes what these tests see. A `var` array is rolled back by its contents too,
// which the runtime alone does not do. Returns the varip series of a context.
const keepVarip = (p, source) => {
  const names = [...source.matchAll(/^varip\s+[\w<>]+\s+(\w+)\s*=/gm)].map((m) => m[1]);
  const held = (c) => ['var', 'let'].flatMap((k) => Object.entries(c[k] ?? {})).filter(([k]) => names.some((n) => k === n || k.endsWith(`_${n}`)));
  const scopes = (c) => [c, ...(c.lctx?.values() ?? [])];
  const slots = (c) => scopes(c).flatMap((x) => ['const', 'var', 'let', 'params'].flatMap((k) => Object.entries(x[k] ?? {}).map(([name, s]) => [x[k], name, s])));
  const seriesOf = (c) => slots(c).filter(([,, s]) => Array.isArray(s?.data) || Array.isArray(s));
  const kept = (c) => held(c).map(([, s]) => s);
  const snapshot = p._snapshotVarState.bind(p), restore = p._restoreVarState.bind(p);
  p._snapshotVarState = (c) => {
    const keep = kept(c);
    const arrays = scopes(c).flatMap((x) => Object.values(x.var ?? {})).filter((s) => !keep.includes(s)).map((s) => s.data?.at(-1)).filter((a) => Array.isArray(a?.array));
    return Object.assign(snapshot(c), { arrays: arrays.map((a) => [a, a.array.slice()]), known: new Set(seriesOf(c).map(([,, s]) => s)),
      plain: slots(c).filter(([,, s]) => Array.isArray(s)).map(([,, s]) => [s, s.length, s.at(-1)]) });
  };
  p._restoreVarState = (c, snap) => {
    const keep = kept(c).map((s) => [s, s.data.at(-1)]);
    restore(c, snap);
    // A branch entered for the first time on the undone bar left series the runtime does not undo.
    if (snap) for (const [at, name, s] of seriesOf(c)) if (!snap.known.has(s)) delete at[name];
    // Nor does it undo the ones it keeps as plain arrays, such as f()[1].
    for (const [s, n, v] of snap?.plain ?? []) { s.length = n; if (n) s[n - 1] = v; }
    for (const [a, was] of snap?.arrays ?? []) a.array = was.slice();
    for (const [s, v] of keep) s.data[s.data.length - 1] = v;
  };
  return (c) => {
    const found = held(c);
    if (names.length !== found.length) throw new Error(`${names.length} varip names in the source, ${found.length} found in the runtime — fix the harness`);
    return found;
  };
};

// ------------------------------------------------------------- accessors ----
export const ser = (ctx, key, len) => {
  const p = ctx.plots?.[key];
  if (!p) return new Array(len ?? rows.length).fill(NaN);
  return p.data.map((d) => (d && typeof d === 'object' ? d.value : d)).map((v) => (v == null ? NaN : v));
};
export const eq = (a, b) => a === b || (Number.isNaN(a) && Number.isNaN(b));
export const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
export const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
export const fin = (a) => a.filter(Number.isFinite);

// Bit order is fixed in tests/build-instrumented.mjs and mirrored here.
export const BOOL_BITS = {
  tfOK: 1, oiObs: 2, partOK: 4, oiOK: 8, oiNotional: 16, changed: 32, newCtx: 64,
  planOK: 128, capped: 256, planActive: 512, stdChart: 2048,
  qtyTooSmall: 4096, linearOK: 8192, planFatal: 16384, needStop: 32768, needFill: 65536,
};
export const bser = (ctx, name, len) =>
  ser(ctx, 't_boolPack', len).map((v) => (Number.isFinite(v) ? ((Math.round(v) & BOOL_BITS[name]) ? 1 : 0) : NaN));

// Pack decoders. Order must match the plot expressions at the foot of main.pine.
export const unpack = (v, base, n) => {
  if (!Number.isFinite(v)) return new Array(n).fill(NaN);
  const out = []; let x = Math.round(v);
  for (let i = 0; i < n; i++) { out.push(x % base); x = Math.floor(x / base); }
  return out;
};
const KEYS = {
  stat: ['ref', 'spot', 'oi', 'daily'],
  dir: ['oi24', 'oi4', 'pm', 'pt', 'rs', 'rp', 'mechPx', 'mechOi'],
  lvl: ['oi24', 'oi4', 'pm', 'pt', 'rs', 'rp'],
};
export const decode = (ctx, keys = KEYS) => {
  const { stat: STAT_KEYS, dir: DIR_KEYS, lvl: LVL_KEYS } = keys;
  const sp = ser(ctx, 't_statPack'), dp = ser(ctx, 't_dirPack'), lp = ser(ctx, 't_lvlPack');
  const n = sp.length;
  const out = { stat: {}, dir: {}, lvl: {} };
  for (const k of STAT_KEYS) out.stat[k] = new Array(n);
  for (const k of DIR_KEYS) out.dir[k] = new Array(n);
  for (const k of LVL_KEYS) out.lvl[k] = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = unpack(sp[i], 5, STAT_KEYS.length), d = unpack(dp[i], 3, DIR_KEYS.length), l = unpack(lp[i], 3, LVL_KEYS.length);
    STAT_KEYS.forEach((k, j) => { out.stat[k][i] = s[j]; });
    DIR_KEYS.forEach((k, j) => { out.dir[k][i] = Number.isNaN(d[j]) ? NaN : d[j] - 1; });
    LVL_KEYS.forEach((k, j) => { out.lvl[k][i] = l[j]; });
  }
  return out;
};

// The table is DECLARED at its worst-case height and mostly left empty, so the
// raw cell grid is always TBL_ROWS tall. Only the rows that were actually written are
// returned — "how tall is the panel" is a question about those, not about the
// declaration.
//
// The LAST table is the panel. The script deletes and redraws it on every update,
// but offline an update of a forming bar rolls the handle back and leaves the
// undone table in the list, so the first one is the panel as it was at the load.
export const readTable = (ctx) => {
  const t = ctx.plots?.__tables__?.data?.at(-1)?.value?.at(-1);
  if (!t?.cells) return [];
  return t.cells
    .map((row) => row.map((c) => c?.text ?? '').filter((x, i) => i === 0 || x !== '').join(' | '))
    .filter((line) => line.replace(/\|/g, '').trim() !== '');
};

// ------------------------------------------------------------- reporting ----
export const results = { pass: 0, fail: 0, failures: [], known: [] };
let n = 0; // within this process; run.mjs renumbers across sections
export const check = (ok, msg) => {
  n += 1;
  if (ok) results.pass += 1;
  else { results.fail += 1; results.failures.push(msg); }
  console.log(`${String(n).padStart(3)}. ${ok ? '✅' : '❌'} ${msg}`);
  return ok;
};
// A KNOWN PRODUCT DEFECT, kept as a reproducible case. `ok` is the assertion the
// product SHOULD satisfy and currently does not. While it is false the run
// reports it and still exits 0; the moment it turns true the run FAILS, so the
// fix cannot land without this being promoted to a plain check().
export const known = (ok, msg, why) => {
  n += 1;
  if (ok) { results.fail += 1; results.failures.push(`${msg} — recorded as a known issue but now holds: make it a check()`); }
  else results.known.push(`${msg} (${why})`);
  console.log(`${String(n).padStart(3)}. ${ok ? '❌ no longer reproduces:' : '⚠️  KNOWN ISSUE'} ${msg}`);
  return ok;
};
export const note = (txt) => console.log(`       ${txt}`);
export const section = (txt) => console.log(`\n── ${txt} ${'─'.repeat(Math.max(0, 86 - txt.length))}`);

// ----------------------------------------------------- Pine branch-type lint -
// PineTS performs no type checking whatsoever, so a mismatch Pine refuses to
// compile (CE10235: "Return type of one of the if or switch blocks is not
// compatible with return type of other block(s)") runs happily here. It cost a
// round-trip through the Pine Editor once: array.shift() RETURNS the element it
// removed, so a branch ending on it typed as series int while its sibling branch
// was void.
export function branchTypeLint(text) {
  const VOID = /^(array\.(set|push|unshift|clear|fill|insert|sort|reverse|splice)|table\.(cell|merge_cells|delete|set_\w+)|label\.(delete|set_\w+)|line\.delete|alert|runtime\.error|log\.\w+)\(/;
  const VALUE = /^(array\.(shift|pop|remove|get|size|max|min|avg|sum|indexof|slice|copy|join)|table\.new|label\.new|line\.new|str\.\w+|math\.\w+)\(/;
  const classify = (t) => (VOID.test(t) ? 'void' : VALUE.test(t) ? 'value' : /:=/.test(t) ? 'assign' : 'other');
  const L = text.split('\n');
  const ind = (x) => x.length - x.trimStart().length;
  const bad = [];
  for (let i = 0; i < L.length; i++) {
    if (L[i].trim() !== 'else') continue;
    const d = ind(L[i]);
    let a = null;
    for (let j = i - 1; j >= 0; j--) {
      const t = L[j].trim();
      if (!t || t.startsWith('//')) continue;
      if (ind(L[j]) > d) { a = t; break; }
      break;
    }
    let b = null;
    for (let j = i + 1; j < L.length; j++) {
      const t = L[j].trim();
      if (!t || t.startsWith('//')) continue;
      if (ind(L[j]) > d) b = t;
      break;
    }
    if (!a || !b) continue;
    const ca = classify(a), cb = classify(b);
    if (ca !== cb && (ca === 'void' || cb === 'void') && (ca === 'value' || cb === 'value')) {
      bad.push(`line ${i + 1}: "${a}" (${ca}) vs "${b}" (${cb})`);
    }
  }
  return bad;
}

// ----------------------------------------------------------- several ticks --
// A REALTIME STREAM with rollback, for what one execution per bar cannot show.
// `src` is run as history, its last row standing for the bar as it was when the
// script loaded. Each tick then re-executes a bar: { row, isnew, confirmed }. A
// row with the last row's time updates that bar; a later one opens the next.
// opts.onTick(ctx, i) reads the state between ticks, so one run serves several checks.
//
// This models the documented rollback (see keepVarip); it is not a recording of
// TradingView. A confirmed tick is executed once and, in a second run, twice.
export const runLive = (src, ticks, opts = {}) => (opts.closes ? liveOnce(src, ticks, opts)
  : onceAndTwice((closes) => liveOnce(src, ticks, { ...opts, closes, onTick: closes === 2 ? opts.onTick : undefined })));
const liveOnce = async (src, ticks, opts) => {
  const source = opts.source ?? BASE;
  const candle = (r) => buildSeries([r], opts)[CHART][0];
  const p = new PineTS(makeProvider({ 240: buildSeries(src, opts) }, opts), CHART, '240', src.length);
  const now = { isrealtime: false, isnew: true, isconfirmed: true };
  const init = p._initializeContext.bind(p);
  p._initializeContext = (...a) => {
    const c = init(...a);
    c.pine.barstate = {
      get isrealtime() { return now.isrealtime; }, get ishistory() { return !now.isrealtime; },
      get isnew() { return now.isnew; }, get isconfirmed() { return now.isconfirmed; },
      get isfirst() { return c.idx === 0; }, get islast() { return c.idx === c.length - 1; },
      get islastconfirmedhistory() { return false; },
    };
    return c;
  };
  const held = keepVarip(p, source);
  const ctx = await p.run(source);
  ctx.varip = () => held(ctx);
  ctx.sent = []; // messages sent, by tick
  for (const { row, isnew = false, confirmed = false } of ticks) {
    const before = ctx.alerts.length, c = candle(row), undraw = plotMark(ctx), at = p.data.length - 1;
    Object.assign(now, { isrealtime: true, isnew, isconfirmed: confirmed });
    if (c.openTime === p.data[at].openTime) {
      p._updateMarketData = async () => { p._replaceCandle(at, c); return { newCandles: 0, updatedLastCandle: true }; };
      await p.updateTail(ctx);
    } else {
      ctx._varSnapshot = p._snapshotVarState(ctx);
      p._appendCandle(c);
      ctx.length = p.data.length; ctx.dataVersion = (ctx.dataVersion || 0) + 1;
      await p._executeIterations(ctx, p._transpiledCode, at + 1, at + 2);
    }
    for (let n = 1; confirmed && n < opts.closes; n++) {
      const k = p.data.length - 1;
      now.isnew = false;
      undoBar(p, ctx, k, ctx._varSnapshot, undraw);
      await p._executeIterations(ctx, p._transpiledCode, k, k + 1);
    }
    ctx.sent.push(ctx.alerts.slice(before).map((x) => x.message));
    opts.onTick?.(ctx, ctx.sent.length - 1);
  }
  return ctx;
};
