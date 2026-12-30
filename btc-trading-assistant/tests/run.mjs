import { fork } from 'node:child_process';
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
import { planChecks, planAlertChecks, planLoadChecks } from './plan.test.mjs';
import { contextChecks } from './context.test.mjs';

// In run order.
const SECTIONS = {
  datasetChecks, sourceChecks, differential, tieDifferential, plannerDifferential,
  timeframeChecks, independenceChecks, dataHonestyChecks, semanticChecks, panelChecks,
  paletteChecks, instrumentChecks, plannerChecks, alertChecks, drawingChecks, uxChecks,
  geometryChecks, scaleAlignmentChecks, planChecks,
  planAlertChecks, planLoadChecks, contextChecks,
};

// `node tests/run.mjs <section>` runs one section and reports to the parent.
const only = process.argv[2];
if (only) {
  if (!SECTIONS[only]) { console.error(`no such section: ${only} (${Object.keys(SECTIONS).join(', ')})`); process.exit(2); }
  await SECTIONS[only]();
  if (process.send) process.send(results);
  process.exit(results.fail ? 1 : 0);
}

console.log('='.repeat(94));
console.log('BTC Trading Assistant — offline verification');
console.log('='.repeat(94));

// ONE PROCESS PER SECTION. The offline runtime does not give back the memory of
// a finished run: in a single process the suite grows past 11 GB on Linux and
// the kernel kills it, which is how the first CI run ended. A section is small
// enough to fit, and its memory goes when its process does. A section that
// dies without reporting is a failure, never a silent skip.
const total = { pass: 0, fail: 0, failures: [], known: [] };
const self = fileURLToPath(import.meta.url);
for (const name of Object.keys(SECTIONS)) {
  const done = total.pass + total.fail + total.known.length;
  const r = await new Promise((resolve) => {
    let msg = null;
    const child = fork(self, [name], { env: { ...process.env, CHECK_OFFSET: String(done) } });
    child.on('message', (m) => { msg = m; });
    child.on('exit', (code, signal) => resolve(msg ?? { pass: 0, fail: 1, known: [], failures: [`${name} did not finish (${signal ?? `exit ${code}`})`] }));
  });
  total.pass += r.pass; total.fail += r.fail;
  total.failures.push(...r.failures); total.known.push(...r.known);
}

console.log(`\n${'='.repeat(94)}`);
console.log(`${total.pass} passed, ${total.fail} failed, ${total.known.length} known issue(s)`);
if (total.known.length) { console.log('\nknown issues (reproduced, not failures):'); for (const k of total.known) console.log('  - ' + k); }
if (total.fail) { console.log('\nfailures:'); for (const f of total.failures) console.log('  - ' + f); }
process.exit(total.fail ? 1 : 0);
