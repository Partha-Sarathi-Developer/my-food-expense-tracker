// Starts a static server on a free port and runs the browser test scripts against it, one after another.
// Usage: node tests/run-e2e.cjs [script ...]      (default: the CI-safe scripts below)
const { start } = require('./serve.cjs');
const { spawn } = require('child_process');
const path = require('path');
const DEFAULT = ['e2e-phase3.cjs', 'e2e-phase5.cjs', 'e2e-phase7.cjs'];
(async () => {
  const server = await start(0);
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const scripts = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT;
  let failed = 0;
  for (const s of scripts) {
    console.log('\n=== ' + s + ' ===');
    const code = await new Promise(res => spawn(process.execPath, [path.join(__dirname, s)], { stdio: 'inherit', env: { ...process.env, BASE: base } }).on('exit', res));
    if (code !== 0) failed++;
  }
  server.close();
  console.log(failed ? `\n${failed} script(s) failed` : '\nall browser scripts passed');
  process.exit(failed ? 1 : 0);
})();
