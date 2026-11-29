# AgentGate Core — Independent macOS reviewer checklist

**Current status (November 13, 2026): NOT READY FOR EXTERNAL RELEASE-GATE VALIDATION.** There is no approved, published, immutable Core-only v0.2 candidate. The current `npm run test:core` package is temporary, `private:true`, and deleted after local tests. Public GitHub `main` is v0.1.1; public preview SHA `49b100d7e110753affc05ac3d5ea0fe608097566` is an outdated **combined** candidate. Neither proves the latest Core-only code.

This guide is for a **future, explicitly authorized Core-only artifact**, not the [combined Protected Launcher checklist](V02_INDEPENDENT_TESTER_CHECKLIST.md). Do not treat this page, a passing synthetic local smoke test, or a completed form as publication approval.

## Contents

- [Before you begin](#before-you-begin) — confirm you have a real published candidate and an independent Mac
- [Pin source and exact package](#pin-source-and-exact-package) — check Git SHA, tarball SHA-256 and file allowlist
- [Exercise the installed CLI](#exercise-the-installed-cli) — test pass, fail, unknown, Hook blocking and repair
- [Review evidence and decide](#review-evidence-and-decide) — reject incomplete reports without granting release approval
- [Report findings](#report-findings) — return useful redacted results

## Before you begin

**Stop if any of these are missing:**

- An approved announcement giving a **40-character Git commit SHA**, an **exact Core-only `.tgz` artifact**, its **64-character SHA-256**, and the artifact's official download location. A branch name, npm version, local dirty tree, baseline SHA, or a checksum invented by the reviewer does not qualify.
- A **different physical macOS machine** and **independent reviewer**, not the maintainer's MSM2-1. Record the reviewer and test date. Node.js 20+ and Git are required. No Claude login, API key, or customer data is needed.
- A disposable directory and a simple project whose tests the reviewer controls. Do not execute arbitrary scripts or agent instructions from an untrusted contract. Keep evidence and logs private; redact paths and command output before reporting.

The maintainer must publish an approved immutable candidate first. **Do not perform this as a release-gate test against the currently available GitHub branches.** The current local Core-only trial cannot pass this gate because it has no immutable release artifact and is deliberately `private:true`.

## Pin source and exact package

Replace the placeholders **only** with values from an approved candidate announcement. `ARTIFACT_PATH` points to the already downloaded official `.tgz`; this guide does not invent a download URL. Keep the same tarball for installation and verification. Keep the quotation marks around the artifact path for spaces and Unicode; correctly escape any shell metacharacters in the path.

```sh
set -eu
CANDIDATE_SHA=REPLACE_WITH_APPROVED_40_CHARACTER_COMMIT
EXPECTED_TARBALL_SHA256=REPLACE_WITH_OFFICIALLY_PUBLISHED_64_CHARACTER_SHA256
ARTIFACT_PATH="/absolute/path/to/approved-agentgate-core.tgz"
BASELINE_SHA=49b100d7e110753affc05ac3d5ea0fe608097566
printf '%s\n' "$CANDIDATE_SHA" | grep -Eq '^[0-9a-f]{40}$'
printf '%s\n' "$EXPECTED_TARBALL_SHA256" | grep -Eq '^[0-9a-f]{64}$'
test "$CANDIDATE_SHA" != "$BASELINE_SHA"
test -f "$ARTIFACT_PATH"
test "$(shasum -a 256 "$ARTIFACT_PATH" | awk '{print $1}')" = "$EXPECTED_TARBALL_SHA256"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/agentgate-core-review.XXXXXX")"
git clone --quiet https://github.com/Krako-Labs/kora-agentgate.git "$ROOT/source"
git -C "$ROOT/source" checkout --quiet --detach "$CANDIDATE_SHA"
test "$(git -C "$ROOT/source" rev-parse HEAD)" = "$CANDIDATE_SHA"
test -z "$(git -C "$ROOT/source" status --porcelain)"
test "$(uname -s)" = Darwin
node --version
sw_vers -productVersion
```

Check the archive's **exact contents**, not just the package name. A Core-only artifact must not contain a protected binary, runner, policy, script, or extra executable payload. Changing this allowlist requires a documented, independently reviewed new candidate and checklist; do not silently widen it.

```sh
LC_ALL=C tar -tzf "$ARTIFACT_PATH" | LC_ALL=C sort > "$ROOT/actual-files.txt"
cat > "$ROOT/expected-files.txt" <<'FILES'
package/LICENSE
package/README.md
package/agentgate.mjs
package/examples/fail.json
package/examples/pass.json
package/package.json
FILES
LC_ALL=C sort "$ROOT/expected-files.txt" -o "$ROOT/expected-files.txt"
cmp "$ROOT/expected-files.txt" "$ROOT/actual-files.txt"
printf '{"name":"agentgate-review-consumer","private":true}\n' > "$ROOT/package.json"
npm install --prefix "$ROOT" --offline --ignore-scripts --no-audit --no-fund --no-save "$ARTIFACT_PATH"
node --input-type=commonjs - "$ROOT" <<'NODE'
const {readFileSync,existsSync,lstatSync} = require('node:fs');
const {join} = require('node:path');
const [root] = process.argv.slice(2);
const pkgRoot = join(root,'node_modules','kora-agentgate');
const manifest = JSON.parse(readFileSync(join(pkgRoot,'package.json'),'utf8'));
const sourceManifest = JSON.parse(readFileSync(join(root,'source','package.json'),'utf8'));
const payload = [
  ['agentgate.mjs','agentgate.mjs'],
  ['LICENSE','LICENSE'],
  ['README.md','docs/CORE_ONLY_RELEASE_README.md'],
  ['examples/pass.json','examples/pass.json'],
  ['examples/fail.json','examples/fail.json'],
];
for (const [packed,source] of payload) {
  const target = join(pkgRoot,packed);
  if (!existsSync(target) || !lstatSync(target).isFile() ||
      !readFileSync(target).equals(readFileSync(join(root,'source',source)))) {
    throw new Error(`Core-only source bytes mismatch: ${packed} (from ${source})`);
  }
}
if (!(lstatSync(join(pkgRoot,'agentgate.mjs')).mode & 0o111))
  throw new Error('Core-only executable entrypoint mode mismatch');
const allowedManifestKeys = [
  'name','version','private','type','description','bin','files',
  'engines','license','repository',
].sort();
const expectedFiles = ['agentgate.mjs','README.md','LICENSE',
  'examples/pass.json','examples/fail.json'].sort();
const actualFiles = Array.isArray(manifest.files) ? [...manifest.files].sort() : [];
if (manifest.name !== sourceManifest.name ||
    manifest.version !== sourceManifest.version ||
    manifest.private !== false || manifest.type !== 'module' ||
    manifest.license !== sourceManifest.license ||
    JSON.stringify(manifest.engines) !== JSON.stringify(sourceManifest.engines) ||
    JSON.stringify(manifest.repository) !== JSON.stringify(sourceManifest.repository) ||
    typeof manifest.description !== 'string' || !manifest.description ||
    manifest.bin?.agentgate !== './agentgate.mjs' ||
    Object.keys(manifest.bin ?? {}).length !== 1 ||
    JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles) ||
    JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify(allowedManifestKeys)) {
  throw new Error('Core-only package manifest boundary mismatch (private, identity, files, or unreviewed dependency/script)');
}
if (existsSync(join(pkgRoot,'protected-runner.mjs')) ||
    existsSync(join(root,'node_modules','.bin','agentgate-protected'))) {
  throw new Error('Core-only package boundary violated: Protected Launcher included');
}
console.log('Core-only entire installed payload and manifest boundary: PASS (not release approval)');
NODE
```

Record the actual SHA-256 computed from this tarball, the Git SHA, the archive file list and the installed manifest. The release README is separate from `docs/CORE_ONLY_PREVIEW.md`, which only describes the temporary `private:true` smoke-test package. Every installed payload file is compared against the approved Git checkout (the packaged README must match `docs/CORE_ONLY_RELEASE_README.md`). The manifest is restricted to expected fields, without dependencies or lifecycle scripts. These checks protect against accidental mismatch; they are **not** a code-signing or supply-chain authenticity guarantee. A clean Git checkout does not mean the reviewer has checked the integrity of all external dependencies or hosts.

## Exercise the installed CLI

Use the **installed** `"$ROOT/node_modules/.bin/agentgate"`, not `node agentgate.mjs` in the checkout. Every run must use fresh current evidence. Compare the live report's `id` and `status` with the saved audit. Do not accept an older `VERIFIED` file as a new result.

```sh
CLI="$ROOT/node_modules/.bin/agentgate"
"$CLI" --help
set +e
"$CLI" verify --contract "$ROOT/node_modules/kora-agentgate/examples/pass.json" --evidence "$ROOT/pass-audit.json" > "$ROOT/pass-report.json"
PASS_EXIT=$?
"$CLI" verify --contract "$ROOT/node_modules/kora-agentgate/examples/fail.json" --evidence "$ROOT/fail-audit.json" > "$ROOT/fail-report.json"
FAIL_EXIT=$?
"$CLI" verify --contract "$ROOT/no-such-contract.json" --evidence "$ROOT/unknown-audit.json" > "$ROOT/unknown-report.json"
UNKNOWN_EXIT=$?
printf '{"checks":[null]}\n' > "$ROOT/malformed.json"
"$CLI" verify --contract "$ROOT/malformed.json" --evidence "$ROOT/malformed-audit.json" > "$ROOT/malformed-report.json"
MALFORMED_EXIT=$?
"$CLI" verify --contract "$ROOT/node_modules/kora-agentgate/examples/fail.json" --evidence "$ROOT/hook-audit.json" --claude-hook > "$ROOT/hook-report.json"
HOOK_EXIT=$?
set -e
printf 'Exit codes: pass=%s fail=%s unknown=%s malformed=%s hook=%s\n' "$PASS_EXIT" "$FAIL_EXIT" "$UNKNOWN_EXIT" "$MALFORMED_EXIT" "$HOOK_EXIT"
test "$PASS_EXIT" -eq 0
test "$FAIL_EXIT" -eq 1
test "$UNKNOWN_EXIT" -eq 2
test "$MALFORMED_EXIT" -eq 2
test "$HOOK_EXIT" -eq 0
node --input-type=commonjs - "$ROOT" <<'NODE'
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const root = process.argv[2];
const load = name => JSON.parse(readFileSync(join(root,name+'.json'),'utf8'));
for (const [name,expected] of [['pass','VERIFIED'],['fail','FAILED'],['unknown','UNKNOWN'],['malformed','UNKNOWN']]) {
  const live=load(name+'-report'), audit=load(name+'-audit');
  if (live.status !== expected || audit.status !== expected || !live.id ||
      live.id !== audit.id || live.evidenceWriteSucceeded !== true)
    throw new Error(`Live/current evidence mismatch for ${name}`);
}
const hook=load('hook-report'), audit=load('hook-audit');
if (hook.decision !== 'block' || !hook.reason || audit.status !== 'FAILED' || !audit.id)
  throw new Error('Failed Stop Hook did not block with fresh FAILED evidence');
console.log('Installed CLI and fresh evidence outcomes: PASS');
NODE
```

In the same disposable consumer folder, create a real `npm test` that asserts two results from a small module. Run the installed CLI with a contract whose `argv` is `["npm","test"]`. Check this sequence and retain **all four** current results:

1. Correct module: `npm test` exits 0, AgentGate returns `VERIFIED`, audit ID matches the live result.
2. Deliberately break the module: `npm test` exits nonzero, AgentGate returns `FAILED` with a **new ID**, and replaces the previous success evidence.
3. With the module still broken, invoke `--claude-hook`: exit 0, parseable JSON `decision:"block"`, fresh `FAILED` audit. Do not run a real Claude agent.
4. Repair the module: `npm test` exits 0, AgentGate returns `VERIFIED` with a **new ID** that matches the latest evidence.

The following commands create a disposable project and exercise the installed CLI. They use neither Claude Code nor a live agent. An old success must never substitute for a later failure.

```sh
set -eu
CLI="$ROOT/node_modules/.bin/agentgate"
APP="$ROOT/real-project"
mkdir -p "$APP"
cat > "$APP/package.json" <<'JSON'
{"name":"agentgate-review-example","private":true,"scripts":{"test":"node test.cjs"}}
JSON
cat > "$APP/test.cjs" <<'JS'
const assert = require('node:assert/strict');
const {sum} = require('./add.cjs');
assert.equal(sum(2, 3), 5);
assert.equal(sum(-1, 1), 0);
JS
cat > "$APP/.agentgate.json" <<'JSON'
{"checks":[{"name":"project-tests","argv":["npm","test"],"timeoutMs":20000}]}
JSON
printf 'module.exports.sum=(a,b)=>a+b;\n' > "$APP/add.cjs"
(
  cd "$APP"
  npm test > "$ROOT/project-direct-pass.log" 2>&1
  "$CLI" verify --contract .agentgate.json --evidence evidence/latest.json > "$ROOT/project-pass.json"
  cp evidence/latest.json "$ROOT/project-pass-audit.json"

  printf 'module.exports.sum=(a,b)=>a-b;\n' > add.cjs
  set +e
  npm test > "$ROOT/project-direct-fail.log" 2>&1
  DIRECT_FAIL=$?
  "$CLI" verify --contract .agentgate.json --evidence evidence/latest.json > "$ROOT/project-fail.json"
  CHECK_FAIL=$?
  set -e
  test "$DIRECT_FAIL" -ne 0
  test "$CHECK_FAIL" -eq 1
  cp evidence/latest.json "$ROOT/project-fail-audit.json"
  "$CLI" verify --contract .agentgate.json --evidence evidence/latest.json --claude-hook > "$ROOT/project-hook.json"
  cp evidence/latest.json "$ROOT/project-hook-audit.json"

  printf 'module.exports.sum=(a,b)=>Number(a)+Number(b);\n' > add.cjs
  npm test > "$ROOT/project-direct-repair.log" 2>&1
  "$CLI" verify --contract .agentgate.json --evidence evidence/latest.json > "$ROOT/project-repair.json"
  cp evidence/latest.json "$ROOT/project-repair-audit.json"
)
node --input-type=commonjs - "$ROOT" <<'NODE'
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const root = process.argv[2];
const load = name => JSON.parse(readFileSync(join(root, name + '.json'), 'utf8'));
const runs = [['pass','VERIFIED'],['fail','FAILED'],['repair','VERIFIED']];
const ids = [];
for (const [step, status] of runs) {
  const live = load('project-' + step), audit = load('project-' + step + '-audit');
  if (live.status !== status || audit.status !== status || !live.id ||
      live.id !== audit.id || live.evidenceWriteSucceeded !== true ||
      audit.checks?.[0]?.name !== 'project-tests')
    throw new Error('Project ' + step + ': missing or stale evidence');
  ids.push(live.id);
}
const hook = load('project-hook'), hookAudit = load('project-hook-audit');
if (hook.decision !== 'block' || !hook.reason || hookAudit.status !== 'FAILED' || !hookAudit.id)
  throw new Error('Failed project did not block Stop Hook');
ids.push(hookAudit.id);
if (new Set(ids).size !== 4 || ids[0] === ids[1] || ids[1] === ids[2])
  throw new Error('Run IDs were reused or stale success accepted');
const latest = JSON.parse(readFileSync(join(root,'real-project','evidence','latest.json'),'utf8'));
if (latest.id !== load('project-repair').id || latest.status !== 'VERIFIED')
  throw new Error('Latest evidence did not follow repair');
console.log('Real project pass/fail/Hook/repair and fresh evidence: PASS');
NODE
```

Also verify that a deliberately stale earlier `VERIFIED` file does not override a failed evidence write, even when the current check itself passes. Run this as an ordinary user (not root). Only a newly created disposable directory is made read-only; its permissions are restored on normal shell exit. If permission restrictions cannot be reproduced, record the check as NOT_RUN or FAIL, never PASS.

```sh
(
  set -eu
  test "$(id -u)" -ne 0
  CLI="$ROOT/node_modules/.bin/agentgate"
  CONTRACT="$ROOT/node_modules/kora-agentgate/examples/pass.json"
  STALE="$(mktemp -d "$ROOT/stale-audit.XXXXXX")"
  trap 'chmod 700 "$STALE"' EXIT
  "$CLI" verify --contract "$CONTRACT" --evidence "$STALE/latest.json" > "$ROOT/stale-first.json"
  cp "$STALE/latest.json" "$ROOT/stale-first-audit.json"
  chmod 500 "$STALE"
  set +e
  "$CLI" verify --contract "$CONTRACT" --evidence "$STALE/latest.json" > "$ROOT/stale-current.json"
  CURRENT_EXIT=$?
  "$CLI" verify --contract "$CONTRACT" --evidence "$STALE/latest.json" --claude-hook > "$ROOT/stale-hook.json"
  HOOK_EXIT=$?
  set -e
  test "$CURRENT_EXIT" -eq 2
  test "$HOOK_EXIT" -eq 0
  cmp "$STALE/latest.json" "$ROOT/stale-first-audit.json"
  node --input-type=commonjs - "$ROOT" <<'NODE'
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const root = process.argv[2];
const load = name => JSON.parse(readFileSync(join(root,name+'.json'),'utf8'));
const first = load('stale-first'), audit = load('stale-first-audit');
const current = load('stale-current'), hook = load('stale-hook');
if (first.status !== 'VERIFIED' || audit.status !== 'VERIFIED' ||
    !first.id || first.id !== audit.id || first.evidenceWriteSucceeded !== true ||
    current.status !== 'UNKNOWN' || !current.id || current.id === audit.id ||
    current.evidenceWriteSucceeded !== false ||
    current.checks?.length !== 1 || current.checks[0].passed !== true ||
    current.checks[0].exitCode !== 0 ||
    !/stale|previous evidence/i.test(current.evidenceError ?? '') ||
    hook.decision !== 'block' || !/stale|previous evidence/i.test(hook.reason ?? ''))
  throw new Error('Stale evidence was not rejected or current evidence is incomplete');
console.log('Stale audit write failure and Stop Hook block: PASS');
NODE
)
```

The commands above exercise the packaged CLI, not any model or external workspace process. A malicious agent can still change workspace-local tests; this checklist does **not** establish test integrity, process containment, network restrictions or authenticated audit records.

## Review evidence and decide

The reviewer must record outcomes observed on the independent Mac. The JSON below is a **blank template**, not a test result. Keep `releaseApproved:false` here: publishing is a separate explicit human decision, never implied by this checklist.

```json
{
  "platform": "NOT_RUN",
  "sourceCommit": "NOT_RUN",
  "sourceTreeClean": false,
  "artifactSha256": "NOT_RUN",
  "artifactAllowlistMatches": false,
  "installedManifestPrivate": true,
  "installedCoreBinOnly": false,
  "installedAllPayloadBytesMatch": false,
  "installedManifestBoundaryMatches": false,
  "installedProtectedLauncherAbsent": false,
  "independentExternalMacReviewer": false,
  "reviewerMachineDistinctFromMaintainer": false,
  "checks": [
    {"name":"help","status":"NOT_RUN"},
    {"name":"pass-and-current-evidence","status":"NOT_RUN"},
    {"name":"failed-and-current-evidence","status":"NOT_RUN"},
    {"name":"missing-contract-unknown","status":"NOT_RUN"},
    {"name":"malformed-contract-unknown","status":"NOT_RUN"},
    {"name":"stop-hook-block","status":"NOT_RUN"},
    {"name":"real-project-pass-fail-repair","status":"NOT_RUN"},
    {"name":"stale-success-not-current","status":"NOT_RUN"}
  ],
  "releaseApproved": false
}
```

After running **each** check on the distinct Mac, fill in only observed results and save the JSON as `"$ROOT/core-review.json"`. Then run this **report-completeness gate**. It rejects unknown, failed, missing, duplicate, baseline-only, dirty, private-package, or non-independent inputs. A syntactically valid report cannot authenticate its author; require the actual redacted logs and reviewer identity separately.

```sh
node --input-type=commonjs - "$ROOT/core-review.json" "$CANDIDATE_SHA" "$EXPECTED_TARBALL_SHA256" <<'NODE'
const {readFileSync} = require('node:fs');
const [reportFile, approvedSha, approvedArtifactSha] = process.argv.slice(2);
const r = JSON.parse(readFileSync(reportFile, 'utf8'));
const required = [
  'help', 'pass-and-current-evidence', 'failed-and-current-evidence',
  'missing-contract-unknown', 'malformed-contract-unknown',
  'stop-hook-block', 'real-project-pass-fail-repair', 'stale-success-not-current',
];
const baseline = '49b100d7e110753affc05ac3d5ea0fe608097566';
const checks = r.checks;
if (!/^[a-f0-9]{40}$/.test(approvedSha) || approvedSha === baseline ||
    !/^[a-f0-9]{64}$/.test(approvedArtifactSha) ||
    r.platform !== 'darwin' || r.sourceCommit !== approvedSha ||
    r.artifactSha256 !== approvedArtifactSha ||
    r.sourceTreeClean !== true || r.artifactAllowlistMatches !== true ||
    r.installedManifestPrivate !== false || r.installedCoreBinOnly !== true ||
    r.installedAllPayloadBytesMatch !== true || r.installedManifestBoundaryMatches !== true ||
    r.installedProtectedLauncherAbsent !== true ||
    r.independentExternalMacReviewer !== true || r.reviewerMachineDistinctFromMaintainer !== true ||
    r.releaseApproved !== false || !Array.isArray(checks) ||
    checks.length < required.length ||
    checks.some(c => !c || typeof c.name !== 'string' || c.status !== 'PASS') ||
    new Set(checks.map(c => c.name)).size !== checks.length ||
    !required.every(name => checks.some(c => c.name === name))) {
  throw new Error('Core-only independent acceptance evidence is incomplete or mismatched');
}
console.log('Core-only reviewer report completeness: PASS (NOT release authorization)');
NODE
```

A PASS from this gate means only that the provided report **claims** the required outcomes and identities. It cannot prove external independence, prevent dishonest reports, or override a security finding. **The release decision remains NO-GO until an approved published candidate and genuine independent macOS evidence exist and are reviewed.**

## Report findings

Send a redacted report to the [project issue tracker](https://github.com/Krako-Labs/kora-agentgate/issues) or the maintainer: approved announcement URL, exact Git SHA, official tarball SHA-256, macOS/Node versions, separate-machine reviewer identity, package file list, command exit codes, output status/IDs, new/old audit behavior, and any unexpected results. Do not include credentials, customer source, local private paths or raw sensitive output. Mark each unperformed check `NOT_RUN`; a failed or incomplete test is not a PASS.

Do not mark this page complete on the maintainer's MSM2-1, from a private disposable preview, or from the public combined baseline.
