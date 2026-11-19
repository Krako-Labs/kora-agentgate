import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Validates the literal independent-review decision gate in the guide.
// All fixtures are SYNTHETIC; this is NOT external macOS acceptance evidence.
const guideURL = new URL('../docs/CORE_ONLY_INDEPENDENT_TESTER_CHECKLIST.md', import.meta.url);
const baseline = '49b100d7e110753affc05ac3d5ea0fe608097566';
const candidate = 'a'.repeat(40);
const artifact = 'b'.repeat(64);
const checks = [
  'help', 'pass-and-current-evidence', 'failed-and-current-evidence',
  'missing-contract-unknown', 'malformed-contract-unknown',
  'stop-hook-block', 'real-project-pass-fail-repair', 'stale-success-not-current',
];

test('core independent gate rejects missing reviewer proof and release identity mismatches', t => {
  const guide = readFileSync(guideURL, 'utf8');
  const snippet = guide.match(/node --input-type=commonjs - "\$ROOT\/core-review\.json" "\$CANDIDATE_SHA" "\$EXPECTED_TARBALL_SHA256" <<'NODE'\n([\s\S]*?)\nNODE/);
  assert.ok(snippet, 'Guide must include an executable reviewed decision gate');
  const root = mkdtempSync(join(tmpdir(), 'agentgate-core-review-guide-'));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const reportPath = join(root, 'core-review.json');
  const valid = {
    platform:'darwin', sourceCommit:candidate, sourceTreeClean:true,
    artifactSha256:artifact, artifactAllowlistMatches:true,
    installedManifestPrivate:false, installedCoreBinOnly:true,
    installedAllPayloadBytesMatch:true, installedManifestBoundaryMatches:true, installedProtectedLauncherAbsent:true,
    independentExternalMacReviewer:true, reviewerMachineDistinctFromMaintainer:true,
    checks:checks.map(name=>({name, status:'PASS'})),
    // An objective evidence check cannot itself grant publication authorization.
    releaseApproved:false,
  };
  const execute = (report, sha=candidate, hash=artifact) => {
    writeFileSync(reportPath, JSON.stringify(report));
    return spawnSync(process.execPath, ['--input-type=commonjs','-',reportPath,sha,hash], {
      input:snippet[1], encoding:'utf8',timeout:10000,
    });
  };
  assert.equal(execute(valid).status, 0, 'Complete synthetic input should satisfy guide syntax');
  for (const [label, report, sha, hash] of [
    ['missing reviewer', {...valid,independentExternalMacReviewer:false}],
    ['same machine', {...valid,reviewerMachineDistinctFromMaintainer:false}],
    ['dirty tree', {...valid,sourceTreeClean:false}],
    ['source mismatch', {...valid,installedAllPayloadBytesMatch:false}],
    ['manifest mismatch', {...valid,installedManifestBoundaryMatches:false}],
    ['protected bin present', {...valid,installedProtectedLauncherAbsent:false}],
    ['private test package', {...valid,installedManifestPrivate:true}],
    ['missing scenario', {...valid,checks:valid.checks.slice(1)}],
    ['duplicate scenario', {...valid,checks:[...valid.checks,valid.checks[0]]}],
    ['failed scenario', {...valid,checks:valid.checks.map((c,i)=>i===0?{...c,status:'FAIL'}:c)}],
    ['not run', {...valid,checks:valid.checks.map((c,i)=>i===1?{...c,status:'NOT_RUN'}:c)}],
    ['unapproved report shortcut', {...valid, releaseApproved:true}],
    ['baseline sha',valid,baseline],
    ['wrong candidate',valid,'c'.repeat(40)],
    ['wrong checksum',valid,candidate,'c'.repeat(64)],
    ['wrong OS',{...valid,platform:'linux'}],
  ]) {
    const result = execute(report,sha,hash);
    assert.notEqual(result.status, 0, `${label} unexpectedly accepted`);
  }
});
