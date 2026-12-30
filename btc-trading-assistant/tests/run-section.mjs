// Runs one section of the suite in its own process and returns its result.
import { fork } from 'node:child_process';
import { once } from 'node:events';

// Node can hang for ever inside process.exit() while V8's compiler threads shut
// down (see settleV8 in plan.test.mjs). By then the section has reported, so the
// parent waits this long and ends the process itself.
export const EXIT_GRACE_MS = 60_000;
// A section that never reports is ended after this long and fails. The slowest one
// takes about 7 minutes on the CI runner.
export const SECTION_LIMIT_MS = 10 * 60_000;

const complete = (m) => Number.isInteger(m?.pass) && Number.isInteger(m?.fail)
  && Array.isArray(m.known) && Array.isArray(m.failures) && Number.isFinite(m.rss);

export async function runSection(file, name, graceMs = EXIT_GRACE_MS, limitMs = SECTION_LIMIT_MS) {
  const t0 = Date.now(), out = [];
  let msg = null, timer = null, killed = false;
  // --no-sparkplug: V8's baseline code for every script a section runs is never given
  // back. After about a hundred it fills the space there is for code, and the process
  // then spends 19 of 20 seconds collecting garbage.
  const child = fork(file, [name], { silent: true, execArgv: ['--no-sparkplug'] });
  const limit = setTimeout(() => child.kill('SIGKILL'), limitMs);
  child.stdout.on('data', (b) => out.push(b));
  child.stderr.on('data', (b) => out.push(b));
  child.on('message', (m) => {
    if (complete(m)) msg = m;
    clearTimeout(limit);
    timer ??= setTimeout(() => { killed = child.kill('SIGKILL'); }, graceMs);
  });
  // Both: `close` is the end of its output, `disconnect` the end of its messages.
  const [[code, signal]] = await Promise.all([once(child, 'close'), once(child, 'disconnect')]);
  clearTimeout(timer);
  clearTimeout(limit);
  const r = msg ?? { pass: 0, fail: 0, known: [], failures: [], rss: 0 };
  // Killed here after a complete result is the one abnormal end that is not a failure.
  if (!msg || (code !== 0 && r.fail === 0 && !killed)) {
    r.fail += 1;
    r.failures.push(`${name} did not finish (${signal ?? `exit ${code}`}, ${((Date.now() - t0) / 1000).toFixed(1)} s, limit ${limitMs / 1000} s)`);
  }
  let text = Buffer.concat(out).toString();
  if (killed) text += `${name}: still running ${graceMs / 1000} s after it reported, so the runner killed it (${msg ? 'its result counts' : 'its result was incomplete'})\n`;
  return { ...r, name, seconds: (Date.now() - t0) / 1000, text };
}
