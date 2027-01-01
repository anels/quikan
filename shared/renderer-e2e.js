
// The shared renderer suite. The tests live in e2e/, in the order they run.
const { results } = require('./e2e/harness');

// A run that stops before the summary (a promise that never settles, with nothing
// left to keep Node alive) must not pass.
process.exitCode = 1;

(async () => {
  for (const part of ['markdown', 'features', 'incremental', 'layout', 'pipeline', 'reading', 'folding', 'changes']) {
    await require(`./e2e/${part}`)();
  }
  const { pass, fail } = results();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
