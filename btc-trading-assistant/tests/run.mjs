import { results } from './harness.mjs';
import { datasetChecks } from './dataset.test.mjs';
import { differential, tieDifferential, plannerDifferential } from './differential.test.mjs';
import {
  sourceChecks, timeframeChecks, independenceChecks, dataHonestyChecks,
  semanticChecks, panelChecks, paletteChecks, instrumentChecks,
  plannerChecks, alertChecks, drawingChecks, uxChecks, geometryChecks,
  scaleAlignmentChecks,
} from './main.test.mjs';
import { planChecks } from './plan.test.mjs';
import { contextChecks } from './context.test.mjs';

console.log('='.repeat(94));
console.log('BTC Trading Assistant — offline verification');
console.log('='.repeat(94));

await datasetChecks();
await sourceChecks();
await differential();
await tieDifferential();
await plannerDifferential();
await timeframeChecks();
await independenceChecks();
await dataHonestyChecks();
await semanticChecks();
await panelChecks();
await paletteChecks();
await instrumentChecks();
await plannerChecks();
await alertChecks();
await drawingChecks();
await uxChecks();
await geometryChecks();
await scaleAlignmentChecks();
await planChecks();
await contextChecks();

console.log(`\n${'='.repeat(94)}`);
console.log(`${results.pass} passed, ${results.fail} failed, ${results.known.length} known issue(s)`);
if (results.known.length) { console.log('\nknown issues (reproduced, not failures):'); for (const k of results.known) console.log('  - ' + k); }
if (results.fail) { console.log('\nfailures:'); for (const f of results.failures) console.log('  - ' + f); }
process.exit(results.fail ? 1 : 0);
