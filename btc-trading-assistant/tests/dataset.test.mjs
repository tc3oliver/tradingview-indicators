// The dataset itself. Every other section measures the indicator ON this data,
// so what the data is — and that it is what it claims to be — is checked first.
// (The checksum is verified earlier still, in harness.mjs, before a bar is read.)

import { readFileSync } from 'node:fs';
import { allRows, rows, check, note, section, STOP, ENTRY } from './harness.mjs';
import { generate, encode, DATA_URL } from './fixtures/synthetic.mjs';

export async function datasetChecks() {
  section('DATASET — what the suite runs on');

  const H4 = 14_400_000;
  check(allRows.every((r, i) => i === 0 || r.t - allRows[i - 1].t === H4), `${allRows.length} bars on an unbroken 4H grid`);
  check(allRows.every((r) => r.high >= Math.max(r.open, r.close) && r.low <= Math.min(r.open, r.close) && r.low > 0
    && r.spotHigh >= Math.max(r.spotOpen, r.spotClose) && r.spotLow <= Math.min(r.spotOpen, r.spotClose)
    && r.volume > 0 && r.spotVolume > 0 && r.oi > 0 && r.oiValue > 0 && Number.isFinite(r.funding)),
    'every bar is a possible bar: high and low bound open and close, and volume, open interest and funding are present');
  check(rows.every((r) => r.low > ENTRY && ENTRY > STOP),
    `the derived plan levels (entry ${ENTRY}, stop ${STOP}) sit below every bar, so a long plan on them is never through its stop`);

  if (process.env.BTC_DATA) { note('BTC_DATA is set: running on local data, so the synthetic-dataset checks are skipped'); return; }

  // The committed file is the generator's output, byte for byte. This is what
  // makes "synthetic" a checkable claim rather than a label on a file.
  const { rows: gen, segments, gaps } = generate();
  check(encode(gen) === readFileSync(DATA_URL, 'utf8'), 'the committed dataset is exactly what the seeded generator produces');

  // The deepest window in main.pine is the 2,190-bar percentile on top of a
  // 30-bar stdev.
  check(allRows.length >= 2220, `${allRows.length} bars cover the deepest window the indicator has (2,190 + 30)`);

  // Every regime, in the default window, behaving as named.
  const off = allRows.length - rows.length;
  const move = (s) => allRows[s.to - 1].close / allRows[s.from].open - 1;
  const swing = (s) => { const x = allRows.slice(s.from, s.to); return x.reduce((a, r) => a + (r.high - r.low) / r.close, 0) / x.length; };
  const inWindow = segments.filter((s) => s.from >= off);
  for (const kind of ['up-quiet', 'up-volatile', 'down-quiet', 'down-volatile', 'range-quiet', 'range-volatile']) {
    const segs = inWindow.filter((s) => s.name === kind);
    const dir = kind.split('-')[0];
    const ok = segs.length > 0 && segs.every((s) => (dir === 'up' ? move(s) > 0.1 : dir === 'down' ? move(s) < -0.1 : Math.abs(move(s)) < 0.1));
    check(ok, `the default window holds the regime "${kind}" (${segs.map((s) => (move(s) * 100).toFixed(0) + '%').join(', ')})`);
  }
  const quiet = Math.max(...segments.filter((s) => s.name.endsWith('quiet')).map(swing));
  const loud = Math.min(...segments.filter((s) => s.name.endsWith('volatile')).map(swing));
  check(loud > 2 * quiet, `every volatile regime has more than twice the bar range of every quiet one (${(loud * 100).toFixed(2)}% vs ${(quiet * 100).toFixed(2)}%)`);
  const gapSize = (i) => Math.abs(allRows[i].open / allRows[i - 1].close - 1);
  check(gaps.length >= 4 && gaps.every((i) => gapSize(i) > 0.02) && gaps.some((i) => i >= off),
    `${gaps.length} bars open on a gap of more than 2%, up and down, ${gaps.filter((i) => i >= off).length} of them in the default window`);
  check(allRows.every((r, i) => i === 0 || gaps.includes(i) || r.open === allRows[i - 1].close),
    '...and every other bar opens exactly where the last one closed');
}
