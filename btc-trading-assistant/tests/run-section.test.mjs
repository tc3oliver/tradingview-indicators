// The runner itself: what counts as a finished section, and what never does.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { check, section } from './harness.mjs';
import { runSection, EXIT_GRACE_MS, SECTION_LIMIT_MS } from './run-section.mjs';

const CHILD = fileURLToPath(new URL('./fixtures/child.mjs', import.meta.url));

// What the workflow really does: comment lines do nothing, so they count for nothing.
const readCi = (yml) => {
  const live = yml.replace(/^\s*#.*\n/gm, '');
  return {
    groups: [...live.matchAll(/^ {10}- \{ name: [^,{}]+, run: node tests\/run\.mjs (--group=\S+) \}$/gm)].map((m) => m[1]),
    gate: /^ {10}- \{ name: [^,{}]+, run: npm run test:collector \}$/m.test(live) && /^ {6}- run: \$\{\{ matrix\.run \}\}$/m.test(live)
      && /^  test:\n    needs: group\n    if: always\(\)\n/m.test(live) && /^ {10}\[ "\$RESULT" = success \]\s*(?![^])/m.test(live)
      && !/continue-on-error/.test(live),
  };
};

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

  {
    const r = await runSection(CHILD, 'hangs', 500, 2000);
    check(SECTION_LIMIT_MS === 600_000 && r.pass === 0 && r.fail === 1 && /hangs did not finish \(SIGKILL, .*limit 2 s\)/.test(r.failures[0]) && r.seconds < 10,
      `hangs without ever reporting: ended at the time limit and failed (${r.failures[0]}); the limit is 10 minutes`);
  }

  // CI runs the suite in groups. What it runs is read from the workflow and each
  // command is asked for its own list, so a section can be neither lost nor run twice.
  const yml = readFileSync(new URL('../../.github/workflows/btc-trading-assistant.yml', import.meta.url), 'utf8');
  const { groups, gate } = readCi(yml);
  const lists = groups.map((g) => execFileSync(process.execPath, [fileURLToPath(new URL('./run.mjs', import.meta.url)), g, '--list'], { encoding: 'utf8' }).trim().split('\n'));
  const wrong = sections.filter((s) => lists.flat().filter((x) => x === s).length !== 1);
  check(groups.length === 3 && wrong.length === 0 && lists.flat().length === sections.length && lists.every((l) => l.length > 0),
    `CI runs each of the ${sections.length} sections in exactly one group (${lists.map((l) => l.length).join(' + ')}${wrong.length ? `; not once: ${wrong.join(', ')}` : ''})`);
  check(gate, 'the check named test runs whatever the groups did, and passes only when all of them, the collector included, succeeded');
  // The guard itself: a workflow that no longer does this must not pass it.
  const broken = [
    ['a group commented out', /^( +)(- \{.*--group=2 \})$/m, '$1# $2', (c) => c.groups.length === 2],
    ['the collector commented out', /^( +)(- \{.*test:collector \})$/m, '$1# $2', (c) => !c.gate],
    ['the matrix command commented out', /^( +)(- run: \$\{\{ matrix\.run \}\})$/m, '$1# $2', (c) => !c.gate],
    ['the result test commented out', /^( +)(\[ "\$RESULT" = success \])$/m, '$1# $2', (c) => !c.gate],
    ['the result test behind an echo', /^( +)(\[ "\$RESULT" = success \])$/m, '$1echo $2', (c) => !c.gate],
    ['continue-on-error', /^( +)fail-fast: false$/m, '$1fail-fast: false\n    continue-on-error: true', (c) => !c.gate],
  ].filter(([, re, to, seen]) => { const y = yml.replace(re, to); return y === yml || !seen(readCi(y)); }).map(([what]) => what);
  check(broken.length === 0, `a workflow that skips a group, the collector or the result, or continues on error, is caught${broken.length ? ` — not: ${broken.join(', ')}` : ''}`);
}
