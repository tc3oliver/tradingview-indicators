// The runner itself: what counts as a finished section, and what never does.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { check, section } from './harness.mjs';
import { runSection, EXIT_GRACE_MS } from './run-section.mjs';

const CHILD = fileURLToPath(new URL('./fixtures/child.mjs', import.meta.url));

export async function runnerChecks(sections) {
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

  // CI runs the suite in groups. What it runs is read from the workflow and each
  // command is asked for its own list, so a section can be neither lost nor run twice.
  const yml = readFileSync(new URL('../../.github/workflows/btc-trading-assistant.yml', import.meta.url), 'utf8');
  const groups = [...yml.matchAll(/run: node tests\/run\.mjs (--group=\S+) \}/g)].map((m) => m[1]);
  const lists = groups.map((g) => execFileSync(process.execPath, [fileURLToPath(new URL('./run.mjs', import.meta.url)), g, '--list'], { encoding: 'utf8' }).trim().split('\n'));
  const wrong = sections.filter((s) => lists.flat().filter((x) => x === s).length !== 1);
  check(groups.length === 2 && wrong.length === 0 && lists.flat().length === sections.length && lists.every((l) => l.length > 0),
    `CI runs each of the ${sections.length} sections in exactly one group (${lists.map((l) => l.length).join(' + ')}${wrong.length ? `; not once: ${wrong.join(', ')}` : ''})`);
  check(/run: npm run test:collector \}/.test(yml) && /^  test:\n    needs: group\n    if: always\(\)\n/m.test(yml) && /\[ "\$RESULT" = success \]\s*$/.test(yml),
    'the check named test runs whatever the groups did, and passes only when all of them, the collector included, succeeded');
}
