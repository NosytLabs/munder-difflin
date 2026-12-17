'use strict';
/**
 * CI test runner.
 *
 * Why not `node --test test/*.test.cjs` (the test:focused script)? That runs
 * every file in parallel with no per-file bound: when the suite was first
 * wired into CI (PR #12) it hung for over 40 minutes with no way to tell
 * which file was responsible. Run one file at a time here instead, each with
 * a 60s hard timeout, sharded across parallel jobs. Sequential-per-shard is
 * still fast (most files finish in under a second) and a hang is killed and
 * named instead of wedging the job.
 *
 * Files listed in tools/ci-test-quarantine.json are known-failing on Ubuntu
 * CI (assertion drift against current code, plus one flaky file) and do not
 * gate merges. They still run in the non-gating "Tests (quarantined)" job so
 * their state stays visible, and a quarantined file that starts passing is
 * flagged for removal from the list. Fixing a quarantined file means fixing
 * the test or the code it caught, then deleting its entry here.
 *
 * Usage:
 *   node tools/ci-run-tests.cjs --shard <n> --shards <m>   gating files, shard n of m
 *   node tools/ci-run-tests.cjs --quarantined              quarantined files, never fails
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PER_FILE_TIMEOUT_MS = 60000;

const quarantine = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'ci-test-quarantine.json'), 'utf8')
);
const all = fs.readdirSync(path.join(ROOT, 'test'))
  .filter((f) => f.endsWith('.test.cjs'))
  .sort();

for (const f of Object.keys(quarantine)) {
  if (!all.includes(f)) {
    console.log(`::warning title=ci-test-quarantine.json::entry ${f} no longer exists in test/; remove it`);
  }
}

const args = process.argv.slice(2);
const quarantinedMode = args.includes('--quarantined');
let files;
if (quarantinedMode) {
  files = all.filter((f) => f in quarantine);
} else {
  const shard = Number(args[args.indexOf('--shard') + 1]);
  const shards = Number(args[args.indexOf('--shards') + 1]);
  if (!Number.isInteger(shard) || !Number.isInteger(shards) || shards < 1 || shard < 0 || shard >= shards) {
    console.error('usage: ci-run-tests.cjs --shard <n> --shards <m> | --quarantined');
    process.exit(2);
  }
  files = all.filter((f) => !(f in quarantine)).filter((_, i) => i % shards === shard);
}

function annotate(level, title, body) {
  const esc = body.slice(0, 1800).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::${level} title=${title}::${esc}`);
}

function failureDigest(out) {
  const lines = out.split('\n');
  const picked = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^not ok /.test(l) || l.includes('✗') || /^ {2}error:/.test(l) ||
        /^# (tests|pass|fail) /.test(l) || /^#? ?FAIL /.test(l) || /Error:/.test(l)) {
      picked.push(l);
      // Plain-script tests print "FAIL  <name>" then the message indented.
      if (/^#? ?FAIL /.test(l) && lines[i + 1]) picked.push(lines[i + 1]);
    }
  }
  return picked.slice(0, 16).join('\n') || out.slice(-1200);
}

let passed = 0;
const failed = [];
const nowPassing = [];
for (const file of files) {
  const started = Date.now();
  const res = spawnSync(process.execPath, ['--test', path.join('test', file)], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: PER_FILE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: 16 * 1024 * 1024
  });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  let code = res.status;
  if (res.error && res.error.code === 'ETIMEDOUT') code = 124;
  if (code === null || code === undefined) code = 1;
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  if (code === 0) {
    passed++;
    console.log(`PASS test/${file} (${secs}s)`);
    if (quarantinedMode) nowPassing.push(file);
  } else {
    failed.push(file);
    console.log(`FAIL test/${file} exit=${code} (${secs}s)`);
    console.log(out.split('\n').slice(-60).join('\n'));
    if (quarantinedMode) {
      // Collected into one summary annotation below: GitHub shows at most
      // 10 annotations per step, so per-file warnings would hide most.
    } else {
      annotate('error', `test/${file} exit=${code}`, failureDigest(out));
    }
  }
}

if (quarantinedMode) {
  annotate('warning', 'Quarantined tests summary',
    `${failed.length} still failing: ${failed.join(', ') || 'none'}\n` +
    `${nowPassing.length} now passing (remove from tools/ci-test-quarantine.json): ${nowPassing.join(', ') || 'none'}`);
}
console.log(`\n${passed} passed, ${failed.length} failed, ${files.length} files` +
  (quarantinedMode ? ' (quarantined, non-gating)' : ''));
if (failed.length) console.log(`failed: ${failed.join(', ')}`);
process.exit(quarantinedMode ? 0 : (failed.length ? 1 : 0));
