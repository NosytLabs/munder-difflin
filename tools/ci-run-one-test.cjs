'use strict';
// CI helper: run one test file with a hard timeout and, on failure, emit a
// GitHub Actions error annotation carrying the tail of its output, so the
// failing file and reason are visible from check annotations alone.
const { spawnSync } = require('node:child_process');

const file = process.argv[2];
if (!file) { console.error('usage: ci-run-one-test.cjs <test-file>'); process.exit(2); }

const res = spawnSync(process.execPath, ['--test', file], {
  encoding: 'utf8',
  timeout: 60000,
  killSignal: 'SIGKILL',
  maxBuffer: 16 * 1024 * 1024
});
const out = `${res.stdout || ''}${res.stderr || ''}`;
process.stdout.write(out.split('\n').slice(-120).join('\n'));

let code = res.status;
if (res.error && res.error.code === 'ETIMEDOUT') code = 124;
if (code === null || code === undefined) code = 1;
if (code !== 0) {
  const tail = out.slice(-1800);
  const esc = tail.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::error title=${file} exit=${code}::${esc}`);
}
process.exit(code);
