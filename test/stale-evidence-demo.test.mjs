import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../examples/stale-evidence-demo.mjs', import.meta.url));
test('public stale-evidence demo proves fresh UNKNOWN and Hook block', {
  skip: process.platform === 'win32' || (process.getuid?.() === 0),
  timeout: 15000
}, () => {
  const run = spawnSync(process.execPath, [script], {encoding: 'utf8', timeout: 12000});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.deepEqual(result.firstRun, {status: 'VERIFIED', exitCode: 0});
  assert.deepEqual(result.nextRun, {
    status: 'UNKNOWN', exitCode: 2,
    declaredCheckPassed: true, evidenceWriteSucceeded: false
  });
  assert.equal(result.previousEvidenceFileStillSays, 'VERIFIED');
  assert.equal(result.oldAndNewRunIdsDiffer, true);
  assert.deepEqual(result.claudeStopHook, {decision: 'block', exitCode: 0});
  assert.equal(result.releaseApproved, false);
});
