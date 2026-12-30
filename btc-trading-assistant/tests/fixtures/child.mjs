// A stand-in for a section process, for run-section.test.mjs: how it ends is its argument.
const how = process.argv[2];
const full = { pass: 3, fail: 0, known: [], failures: [], rss: 1024 };
const send = (m) => new Promise((ok) => process.send(m, ok));
// Blocks the main thread, as the hang it stands for does.
const hang = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);

console.log(`output of ${how}`);
if (how === 'passes, exits') { await send(full); process.exit(0); }
if (how === 'passes, hangs') { await send(full); hang(); }
if (how === 'fails, hangs') { await send({ ...full, fail: 1, failures: ['a check'] }); hang(); }
if (how === 'half a result, hangs') { await send({ pass: 3 }); hang(); }
if (how === 'passes, exits 1') { await send(full); process.exit(1); }
if (how === 'hangs') hang();
if (how === 'no result') process.exit(0);
if (how === 'dies') process.kill(process.pid, 'SIGKILL');
