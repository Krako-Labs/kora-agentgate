import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectSource} from '../scripts/source-provenance.mjs';

const script = fileURLToPath(new URL('../scripts/core-only-smoke.mjs', import.meta.url));

test('local publishable-shape dry run uses release README but cannot claim approval', () => {
  const r = spawnSync(process.execPath, [script, '--release-shape-dry-run'], {
    encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.ifError(r.error);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const report = JSON.parse(r.stdout);
  assert.equal(report.result, 'PASS');
  assert.equal(report.passed, 22);
  assert.ok(report.checks.includes('installed-fifo-alias-replaces-stale-success'));
  assert.ok(report.checks.includes('installed-fifo-stop-hook-blocks-with-fresh-audit'));
  assert.ok(report.checks.includes('readme-install-wrong-checksum-blocks'));
  assert.ok(report.checks.includes('readme-install-unfilled-checksum-blocks'));
  assert.ok(report.checks.includes('readme-install-valid-checksum-in-spaced-unicode-location'));
  assert.ok(report.checks.includes('stale-verified-evidence-never-accepted'));
  assert.ok(report.checks.includes('stale-evidence-stop-hook-blocks'));
  assert.ok(report.checks.includes('documented-claude-hook-passes-in-spaced-unicode-project'));
  assert.ok(report.checks.includes('documented-claude-hook-blocks-real-failure'));
  assert.equal(report.private, false);
  assert.equal(report.releaseShapeDryRun, true);
  assert.equal(report.readmeSource, 'docs/CORE_ONLY_RELEASE_README.md');
  assert.equal(report.externalMacOSValidation, false);
  assert.equal(report.sufficientForRelease, false);
  assert.match(report.packageSha256, /^[0-9a-f]{64}$/);
  const source = inspectSource(fileURLToPath(new URL('..', import.meta.url)));
  for (const [key, value] of Object.entries(source)) assert.equal(report[key], value, key);
  assert.equal(report.nodeVersion, process.version);
  assert.equal(report.sourceTreeIsImmutable, false);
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
