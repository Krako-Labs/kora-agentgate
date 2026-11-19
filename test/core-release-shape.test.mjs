import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../scripts/core-only-smoke.mjs', import.meta.url));

test('local publishable-shape dry run uses release README but cannot claim approval', () => {
  const r = spawnSync(process.execPath, [script, '--release-shape-dry-run'], {
    encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.ifError(r.error);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const report = JSON.parse(r.stdout);
  assert.equal(report.result, 'PASS');
  assert.equal(report.passed, 13);
  assert.equal(report.private, false);
  assert.equal(report.releaseShapeDryRun, true);
  assert.equal(report.readmeSource, 'docs/CORE_ONLY_RELEASE_README.md');
  assert.equal(report.externalMacOSValidation, false);
  assert.equal(report.sufficientForRelease, false);
  assert.match(report.packageSha256, /^[0-9a-f]{64}$/);
  assert.ok(report.checks.includes('installed-all-source-bytes-manifest-and-mode-match'));
});

test('core package script rejects all undeclared modes without packaging', () => {
  const r = spawnSync(process.execPath, [script, '--publish'], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024,
  });
  assert.ifError(r.error);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stdout}\n${r.stderr}`, /unsupported core package mode/i);
});
