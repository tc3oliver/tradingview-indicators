// Seeded synthetic 4H market data: the dataset every default test run uses.
//
// Nothing in here comes from a market. No exchange data is read, resampled,
// fitted or used to calibrate anything: the series is a seeded random walk
// through a hand-written regime schedule, and the timestamps are arbitrary
// labels on a 4H grid. That is deliberate — exchange history carries licence
// terms that do not allow redistributing it from a public repository, and a
// generated series can be committed, checksummed and reproduced by anyone.
//
// The rows have the shape tools/fetch-4h.mjs writes, so real data fetched
// locally can stand in for them (README.md, "Tests"):
//
//   t                                     bar open time, ms, 4H grid, UTC
//   open high low close volume            perpetual
//   spotOpen spotHigh spotLow spotClose spotVolume
//   oi oiValue                            open interest, base units and quote value
//   funding fundingAgeH                   rate in force at bar close, and its age
//
// Only + - * / and Math.round/min/max/abs/imul are used, never exp/log/sin, so
// the output is bit-identical on any conforming JavaScript engine.
//
//   node tests/fixtures/synthetic.mjs     rewrite the committed dataset and checksum
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const SEED = 67;
export const START = Date.UTC(2025, 0, 1); // an arbitrary label, not a market date
export const DATA_URL = new URL('./btc-4h.synthetic.json', import.meta.url);
export const SHA_URL = new URL('./btc-4h.synthetic.sha256', import.meta.url);
export const COLUMNS = [
  't', 'open', 'high', 'low', 'close', 'volume',
  'spotOpen', 'spotHigh', 'spotLow', 'spotClose', 'spotVolume',
  'oi', 'oiValue', 'funding', 'fundingAgeH',
];

const H4 = 4 * 3600_000;

// The regime schedule. `drift` and `vol` are per-bar fractions. Each half
// (1,500 bars — the default test window is the second) holds every regime:
// up, down and range, each both quiet and volatile.
export const SCHEDULE = [
  { name: 'range-quiet',    bars: 200, drift: 0,       vol: 0.0040 },
  { name: 'up-quiet',       bars: 250, drift: 0.0010,  vol: 0.0050 },
  { name: 'up-volatile',    bars: 150, drift: 0.0015,  vol: 0.0140 },
  { name: 'range-volatile', bars: 200, drift: 0,       vol: 0.0130 },
  { name: 'down-volatile',  bars: 200, drift: -0.0018, vol: 0.0160 },
  { name: 'down-quiet',     bars: 250, drift: -0.0007, vol: 0.0050 },
  { name: 'range-quiet',    bars: 250, drift: 0,       vol: 0.0035 },
  { name: 'up-volatile',    bars: 200, drift: 0.0014,  vol: 0.0120 },
  { name: 'range-quiet',    bars: 150, drift: 0,       vol: 0.0040 },
  { name: 'down-quiet',     bars: 200, drift: -0.0008, vol: 0.0050 },
  { name: 'down-volatile',  bars: 150, drift: -0.0020, vol: 0.0170 },
  { name: 'range-volatile', bars: 200, drift: 0,       vol: 0.0120 },
  { name: 'up-quiet',       bars: 300, drift: 0.0009,  vol: 0.0045 },
  { name: 'range-quiet',    bars: 150, drift: 0,       vol: 0.0040 },
  { name: 'up-volatile',    bars: 150, drift: 0.0025,  vol: 0.0130 },
];
export const BARS = SCHEDULE.reduce((s, x) => s + x.bars, 0); // 3,000

// Bars that open away from the previous close, as a fraction of that close.
// A perpetual trades continuously, so every other bar opens where the last one
// closed; these are the exceptions a level or a stop has to survive.
export const GAPS = [
  { bar: 430, size: 0.028 }, { bar: 905, size: -0.035 }, { bar: 1290, size: 0.021 },
  { bar: 1620, size: 0.030 }, { bar: 1975, size: -0.040 }, { bar: 2340, size: -0.022 },
  { bar: 2610, size: 0.026 }, { bar: 2790, size: -0.024 },
];

// mulberry32: integer-exact, so the stream is the same everywhere.
const prng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), a | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
};
const round = (x, dp) => { const k = 10 ** dp; return Math.round(x * k) / k; };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Returns { rows, segments, gaps }. `segments` are [from, to) bar indices into
// `rows`, so a test can ask for "a quiet down-trend" by name instead of by
// eyeballing a chart; `gaps` are the indices of the bars that open on a gap.
export function generate({ seed = SEED, start = START, priceDp = 2 } = {}) {
  const u = prng(seed);
  // Sum of twelve uniforms: a unit normal without a transcendental function.
  const g = () => { let s = -6; for (let i = 0; i < 12; i++) s += u(); return s; };
  const gapAt = new Map(GAPS.map((x) => [x.bar, x.size]));

  const rows = [], segments = [];
  const PREM_BASE = -0.0004; // perp trades a few bp under spot on average
  let close = 40000, prem = 0, oi = 80000, funding = 0.0001;
  const prems = [0, 0];
  let i = 0;

  for (const seg of SCHEDULE) {
    segments.push({ name: seg.name, from: i, to: i + seg.bars });
    const anchor = close;
    for (let k = 0; k < seg.bars; k++, i++) {
      const t = start + i * H4;
      const premOpen = PREM_BASE + prem;

      const open = close * (1 + (gapAt.get(i) ?? 0));
      // A range is pulled back to where it started; a trend is not.
      const pull = seg.drift === 0 ? -0.02 * (open / anchor - 1) : 0;
      const ret = seg.drift + pull + seg.vol * g();
      close = open * (1 + ret);
      const high = Math.max(open, close) * (1 + 0.5 * seg.vol * Math.abs(g()));
      const low = Math.min(open, close) * (1 - 0.5 * seg.vol * Math.abs(g()));

      const busy = (seg.vol / 0.008) * (0.5 + u()) * (1 + 0.5 * Math.abs(ret) / seg.vol);
      const volume = 9000 * busy;
      const spotVolume = volume * (0.15 + 0.2 * u());

      // Premium: mean-reverting, and it leans the way the bar went.
      prem = 0.9 * prem + 0.00012 * g() + 0.02 * ret;
      const premClose = PREM_BASE + prem;
      const premMid = (premOpen + premClose) / 2;

      // Open interest builds on movement and is flushed by a sharp drop.
      oi *= 1 + 0.003 * g() + 0.25 * Math.abs(ret) - 0.0012 * (seg.vol / 0.008) - 0.003 * (oi / 80000 - 1);
      if (ret < -2.2 * seg.vol) oi *= 0.96;

      // Funding settles every 8h, at the open of every second bar, from the
      // premium of the two bars before it.
      const settles = t % (2 * H4) === 0;
      if (settles) funding = clamp(0.0001 + 0.6 * (prems[0] + prems[1]) / 2, -0.00075, 0.00075);
      prems[0] = prems[1]; prems[1] = premClose;

      // Two decimals by default, not the 0.1 a perpetual really ticks in: on a
      // coarse grid two multi-bar price changes are regularly EQUAL to the last
      // digit, and a rank over a window then turns on float noise instead of on
      // the data. `priceDp: 1` builds that case on purpose (see tieDifferential).
      const o = round(open, priceDp), c = round(close, priceDp);
      const so = round(open / (1 + premOpen), 2), sc = round(close / (1 + premClose), 2);
      rows.push({
        t,
        open: o, high: Math.max(round(high, priceDp), o, c), low: Math.min(round(low, priceDp), o, c), close: c,
        volume: round(volume, 3),
        spotOpen: so,
        spotHigh: Math.max(round(high / (1 + premMid), 2), so, sc),
        spotLow: Math.min(round(low / (1 + premMid), 2), so, sc),
        spotClose: sc,
        spotVolume: round(spotVolume, 3),
        oi: round(oi, 3),
        oiValue: round(oi * close, 2),
        funding: round(funding, 8),
        fundingAgeH: settles ? 4 : 8,
      });
    }
  }
  return { rows, segments, gaps: GAPS.map((x) => x.bar) };
}

// On disk the rows are columnar, one bar per line: a third of the size of an
// array of objects, and a changed bar is a one-line diff.
export const encode = (rows) =>
  `{"columns":${JSON.stringify(COLUMNS)},"rows":[\n${rows.map((r) => JSON.stringify(COLUMNS.map((c) => r[c]))).join(',\n')}\n]}\n`;
export const decode = ({ columns, rows }) =>
  rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])));
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = encode(generate().rows);
  writeFileSync(DATA_URL, text);
  // `shasum -a 256 -c` format, relative to this directory.
  writeFileSync(SHA_URL, `${sha256(text)}  btc-4h.synthetic.json\n`);
  console.log(`wrote ${BARS} bars, ${(text.length / 1024).toFixed(0)} KB, sha256 ${sha256(text)}`);
}
