import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Execute the exact reviewer provenance gate embedded in the Markdown guide.
// Reports are synthetic: this checks guide drift, not external validation.
const guide = readFileSync(new URL('../docs/V02_INDEPENDENT_TESTER_CHECKLIST.md', import.meta.url), 'utf8');
const snippet = guide.match(/node --input-type=commonjs - "\$ROOT\/consumer-smoke\.json" "\$CANDIDATE_SHA" <<'NODE'\n([\s\S]*?)\nNODE/);
const sha = 'a'.repeat(40);
const required = [
  'fresh-offline-install', 'installed-package-identity', 'installed-entrypoints-match-source',
  'help---help', 'help-verify---help', 'help-verify--h', 'VERIFIED', 'FAILED', 'UNKNOWN',
  'malformed-check-replaces-stale-success-and-blocks-hook',
  'real-project-pass-fail-repair', 'real-project-hook-blocks-failed-tests',
  'reused-evidence-matches-current-failure', 'old-verified-evidence-never-claims-fresh-success',
  'stale-evidence-Claude-Stop-Hook-block', 'Claude-Stop-Hook-block',
  'mixed-help-fail-closed', 'macOS-protected-offline-selftest',
  'independent-assertion-baseline', 'workspace-local-launcher-rejected-at-preflight',
  'external-protected-launcher-installed', 'independent-assertion-protected-dry-run',
  'workspace-local-contract-rejected-at-preflight',
  'workspace-local-audit-dir-rejected-at-preflight',
  'symlinked-workspace-audit-dir-rejected-at-preflight',
  'workspace-test-mutation-unsafe-case-reproduced',
  'independent-assertion-legitimate-repair-pass',
  'unknown-audit-flag-never-verifies',
  'missing-evidence-path-never-verifies',
  'contract-evidence-same-path-rejected',
  'contract-evidence-symlink-rejected',
];
const valid = {
  result: 'PASS', platform: 'darwin', evidenceClass: 'synthetic-offline-consumer',
  sourceCommit: sha, sourceTreeDirty: false,
  sourceCommitIdentifiesCurrentTree: true, sourceBytesMatchHead: true,
  sourceModesMatchHead: true, installedEntrypointsMatchSource: true,
  sufficientForRelease: false, externalMacOSValidation: false,
  checks: required, passed: required.length, failed: 0, packageSha256: 'b'.repeat(64),
};

test('published candidate reviewer guide accepts 32 current consumer checks and future additions', (t) => {
  assert.ok(snippet, 'Reviewer gate must exist in the documentation');
  const scratch = mkdtempSync(join(tmpdir(), 'agentgate-guide-check-'));
  t.after(() => rmSync(scratch, {recursive:true, force:true}));
  const reportFile = join(scratch, 'consumer.json');
  const run = (report, candidateSha=sha) => {
    writeFileSync(reportFile, JSON.stringify(report));
    return spawnSync(process.execPath, ['--input-type=commonjs', '-', reportFile, candidateSha], {
      input: snippet[1], encoding:'utf8', timeout:10000,
    });
  };
  const current = run(valid);
  assert.equal(current.status, 0, `Valid 32-check candidate rejected: ${current.stderr}`);
  assert.equal(run({...valid, checks:[...required, 'extra-future-check'], passed:required.length+1}).status, 0,
    'New smoke checks should not require hand-updating a fixed count');
  for (const broken of [
    {...valid, platform:'linux'},
    {...valid, evidenceClass:'synthetic-offline-smoke'},
    {...valid, sufficientForRelease:true},
    {...valid, sourceCommit:'c'.repeat(40)},
    {...valid, sourceTreeDirty:true},
    {...valid, sourceModesMatchHead:false},
    {...valid, installedEntrypointsMatchSource:false},
    {...valid, checks:required.slice(0,12), passed:12},
    {...valid, checks:required.filter(name=>name!=='real-project-hook-blocks-failed-tests'), passed:required.length-1},
    {...valid, checks:required.filter(name=>name!=='malformed-check-replaces-stale-success-and-blocks-hook'), passed:required.length-1},
    {...valid, checks:required.filter(name=>name!=='independent-assertion-protected-dry-run'), passed:required.length-1},
    {...valid, checks:required.filter(name=>name!=='workspace-local-audit-dir-rejected-at-preflight'), passed:required.length-1},
    {...valid, checks:required.filter(name=>name!=='symlinked-workspace-audit-dir-rejected-at-preflight'), passed:required.length-1},
    {...valid, checks:required.filter(name=>name!=='unknown-audit-flag-never-verifies'), passed:required.length-1},
    {...valid, checks:required.filter(name=>name!=='missing-evidence-path-never-verifies'), passed:required.length-1},
    {...valid, checks:required.filter(name=>name!=='contract-evidence-same-path-rejected'), passed:required.length-1},
    {...valid, checks:required.filter(name=>name!=='contract-evidence-symlink-rejected'), passed:required.length-1},
    {...valid, checks:[...required.slice(0,-1), required[0]], passed:required.length},
    {...valid, failed:1},
  ]) {
    const result=run(broken);
    assert.notEqual(result.status, 0, 'Malformed, incomplete, or baseline-only evidence must be rejected');
  }
});
