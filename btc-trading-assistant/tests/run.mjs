import { fork } from 'node:child_process';
import { once } from 'node:events';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { results } from './harness.mjs';
import { datasetChecks } from './dataset.test.mjs';
import { differential, tieDifferential, plannerDifferential } from './differential.test.mjs';
import {
  sourceChecks, timeframeChecks, independenceChecks, dataHonestyChecks,
  semanticChecks, panelChecks, paletteChecks, instrumentChecks,
  plannerChecks, alertChecks, drawingChecks, uxChecks, geometryChecks,
  scaleAlignmentChecks,
} from './main.test.mjs';
import { planScreenChecks, planChecks, planAlertChecks, planLoadChecks } from './plan.test.mjs';
import { GROUPS } from './context.test.mjs';

// In run order.
const SECTIONS = {
  datasetChecks, sourceChecks, differential, tieDifferential, plannerDifferential,
  timeframeChecks, independenceChecks, dataHonestyChecks, semanticChecks, panelChecks,
  paletteChecks, instrumentChecks, plannerChecks, alertChecks, drawingChecks, uxChecks,
  geometryChecks, scaleAlignmentChecks, planScreenChecks, planChecks,
  planAlertChecks, planLoadChecks,
  // context1, context2, ... numbered as in their headings.
  ...Object.fromEntries(GROUPS.map((g, k) => [`context${k + 1}`, g])),
};

// `node tests/run.mjs <section>` runs one section and reports to the parent.
const only = process.argv[2];
if (only) {
  if (!SECTIONS[only]) { console.error(`no such section: ${only} (${Object.keys(SECTIONS).join(', ')})`); process.exit(2); }
  await SECTIONS[only]();
  // The callback, so the process does not exit with the report half sent.
  if (process.send) await new Promise((ok) => process.send({ ...results, rss: process.resourceUsage().maxRSS }, ok));
  process.exit(results.fail ? 1 : 0);
}

console.log('='.repeat(94));
console.log('BTC Trading Assistant — offline verification');
console.log('='.repeat(94));

// ONE PROCESS PER SECTION. The offline runtime does not give back the memory of
// a finished run: in a single process the suite grows past 11 GB on Linux and
// the kernel kills it, which is how the first CI run ended. A section is small
// enough to fit, and its memory goes when its process does.
//
// UP TO FOUR AT ONCE, one per CPU of the CI runner (4 CPUs, 16 GB). The peak
// memory of every section is printed below: the four largest must fit together.
// SECTIONS_AT_ONCE=1 runs them one after another.
//
// A section that dies, exits non-zero without a failed check, or ends without
// reporting is a failure, never a silent skip.
const total = { pass: 0, fail: 0, failures: [], known: [] };
const self = fileURLToPath(import.meta.url);
const started = Date.now();

async function runSection(name) {
  const t0 = Date.now(), out = [];
  let msg = null;
  const child = fork(self, [name], { silent: true });
  child.stdout.on('data', (b) => out.push(b));
  child.stderr.on('data', (b) => out.push(b));
  child.on('message', (m) => { msg = m; });
  // Both: `close` is the end of its output, `disconnect` the end of its messages.
  const [[code, signal]] = await Promise.all([once(child, 'close'), once(child, 'disconnect')]);
  const r = msg ?? { pass: 0, fail: 0, known: [], failures: [], rss: 0 };
  if (!msg || (code !== 0 && r.fail === 0)) {
    r.fail += 1;
    r.failures.push(`${name} did not finish (${signal ?? `exit ${code}`})`);
  }
  return { ...r, name, seconds: (Date.now() - t0) / 1000, text: Buffer.concat(out).toString() };
}

const names = Object.keys(SECTIONS);
// By far the longest section goes first, so the run does not end waiting for it alone.
const order = names.map((_, k) => k).sort((a, b) => (names[b] === 'planChecks') - (names[a] === 'planChecks'));
const atOnce = Number(process.env.SECTIONS_AT_ONCE ?? Math.min(4, availableParallelism()));
if (!(atOnce >= 1)) throw new Error(`SECTIONS_AT_ONCE must be 1 or more, got ${process.env.SECTIONS_AT_ONCE}`);
const done = [];
let next = 0, printed = 0, number = 0;
// Printed in section order, each as soon as every section before it is out.
const flush = () => {
  for (; done[printed]; printed++) {
    const r = done[printed];
    process.stdout.write(r.text.replace(/^ *\d+(?=\. (?:✅|❌|⚠️))/gm, () => String(++number).padStart(3)));
    total.pass += r.pass; total.fail += r.fail;
    total.failures.push(...r.failures); total.known.push(...r.known);
  }
};
await Promise.all(Array.from({ length: atOnce }, async () => {
  while (next < names.length) {
    const k = order[next++];
    done[k] = await runSection(names[k]);
    flush();
  }
}));

console.log(`\n── TIME AND PEAK MEMORY — ${atOnce} section(s) at once ${'─'.repeat(44)}`);
for (const r of done) console.log(`${r.name.padEnd(24)}${String(r.pass + r.fail + r.known.length).padStart(4)} checks ${r.seconds.toFixed(1).padStart(7)} s ${(r.rss / 1024 / 1024).toFixed(2).padStart(6)} GB`);
console.log(`${'whole Pine suite'.padEnd(24)}${String(number).padStart(4)} checks ${((Date.now() - started) / 1000).toFixed(1).padStart(7)} s`);

console.log(`\n${'='.repeat(94)}`);
console.log(`${total.pass} passed, ${total.fail} failed, ${total.known.length} known issue(s)`);
if (total.known.length) { console.log('\nknown issues (reproduced, not failures):'); for (const k of total.known) console.log('  - ' + k); }
if (total.fail) { console.log('\nfailures:'); for (const f of total.failures) console.log('  - ' + f); }
process.exit(total.fail ? 1 : 0);
