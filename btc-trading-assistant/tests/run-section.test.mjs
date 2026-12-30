// The runner itself: what counts as a finished section, and what never does.
import { fileURLToPath } from 'node:url';
import { check, section } from './harness.mjs';
import { runSection, EXIT_GRACE_MS } from './run-section.mjs';

const CHILD = fileURLToPath(new URL('./fixtures/child.mjs', import.meta.url));

export async function runnerChecks() {
  section('RUNNER — a section that hangs or dies');
  check(EXIT_GRACE_MS === 60_000, 'a section that has reported gets 60 seconds to exit');
  for (const [how, pass, fail, killed] of [
    ['passes, exits', 3, 0, false],
    ['passes, hangs', 3, 0, true],
    ['fails, hangs', 3, 1, true],
    ['half a result, hangs', 0, 1, true],
    ['passes, exits 1', 3, 1, false],
    ['no result', 0, 1, false],
    ['dies', 0, 1, false],
  ]) {
    const r = await runSection(CHILD, how, 500);
    const lines = r.text.split('\n').filter((l) => l.includes('the runner killed it'));
    check(r.pass === pass && r.fail === fail && r.failures.length === fail && lines.length === (killed ? 1 : 0) && r.text.startsWith(`output of ${how}\n`),
      `${how}: ${pass} passed, ${fail} failed${killed ? ', killed with one line saying so' : ''} (${r.pass}, ${r.fail}, ${lines.length} line)`);
  }
}
