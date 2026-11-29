#!/usr/bin/env node
// Reproduce a stale success receipt without modifying a real project.
// macOS/Linux only: POSIX directory permissions are part of this fixture.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.platform === 'win32' || (process.getuid?.() === 0)) {
  console.error('This demo needs a non-root macOS/Linux user and POSIX directory permissions.');
  process.exitCode = 2;
} else {
  const cli = fileURLToPath(new URL('../agentgate.mjs', import.meta.url));
  const scratch = mkdtempSync(join(tmpdir(), 'agentgate-evidence-demo-é-'));
  const evidenceDir = join(scratch, 'evidence');
  const evidence = join(evidenceDir, 'latest.json');
  const contract = join(scratch, 'checks.json');
  const invoke = (hook = false) => {
    const args = [cli, 'verify', '--contract', contract, '--evidence', evidence];
    if (hook) args.push('--claude-hook');
    const run = spawnSync(process.execPath, args, {cwd: scratch, encoding: 'utf8', timeout: 8000});
    assert.ifError(run.error);
    assert.equal(run.signal, null, 'CLI was terminated unexpectedly');
    return {exitCode: run.status, output: JSON.parse(run.stdout)};
  };

  try {
    mkdirSync(evidenceDir);
    // The declared check really exits successfully on every invocation.
    writeFileSync(contract, JSON.stringify({checks: [
      {name: 'project-tests', argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 3000}
    ]}) + '\n');

    const first = invoke();
    assert.equal(first.exitCode, 0);
    assert.equal(first.output.status, 'VERIFIED');
    assert.equal(first.output.evidenceWriteSucceeded, true);
    const earlierBytes = readFileSync(evidence, 'utf8');
    const earlierReceipt = JSON.parse(earlierBytes);
    assert.equal(earlierReceipt.id, first.output.id);

    // Deny creation/rename of the evidence worker's temporary file.
    // This changes only a disposable directory owned by this demo.
    chmodSync(evidenceDir, 0o555);
    let refused, hook;
    try {
      refused = invoke();
      assert.equal(refused.exitCode, 2);
      assert.equal(refused.output.status, 'UNKNOWN');
      assert.equal(refused.output.checks[0].passed, true);
      assert.equal(refused.output.evidenceWriteSucceeded, false);
      assert.match(refused.output.evidenceError, /previous evidence may be stale/i);
      assert.notEqual(refused.output.id, earlierReceipt.id);
      assert.equal(readFileSync(evidence, 'utf8'), earlierBytes);

      hook = invoke(true);
      assert.equal(hook.exitCode, 0);
      assert.equal(hook.output.decision, 'block');
      assert.match(hook.output.reason, /previous evidence may be stale/i);
      assert.equal(readFileSync(evidence, 'utf8'), earlierBytes);
    } finally {
      chmodSync(evidenceDir, 0o755);
    }

    console.log(JSON.stringify({
      scenario: 'previous VERIFIED evidence becomes stale after a later write failure',
      firstRun: {status: first.output.status, exitCode: first.exitCode},
      nextRun: {
        status: refused.output.status,
        exitCode: refused.exitCode,
        declaredCheckPassed: refused.output.checks[0].passed,
        evidenceWriteSucceeded: refused.output.evidenceWriteSucceeded
      },
      previousEvidenceFileStillSays: earlierReceipt.status,
      oldAndNewRunIdsDiffer: earlierReceipt.id !== refused.output.id,
      claudeStopHook: {decision: hook.output.decision, exitCode: hook.exitCode},
      conclusion: 'Use the current exit/Hook decision and run ID; old VERIFIED JSON is not fresh evidence',
      releaseApproved: false
    }, null, 2));
  } catch (error) {
    console.error('Stale-evidence demo FAILED:', error.message);
    process.exitCode = 1;
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
}
