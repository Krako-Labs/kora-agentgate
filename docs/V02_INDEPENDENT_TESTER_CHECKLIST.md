# AgentGate v0.2 — Independent macOS Tester Checklist

**Status (November 12, 2026): NOT READY FOR A v0.2 RELEASE-GATE TEST.** The complete v0.2 candidate has not been published. The protected launcher remains an experimental preview, and public stable release remains v0.1.1. Public baseline smoke feedback is welcome, but it cannot approve v0.2.

**Release-blocking revision warning (November 10, 2026):** The pinned SHA `49b100d7e110753affc05ac3d5ea0fe608097566` below is a **public baseline**, not the current local v0.2 candidate. Recent timeout, process cleanup, and postflight checks are **uncommitted and absent** from that SHA. A PASS from these baseline commands **does not count** as independent v0.2 release validation. The release gate remains NO-GO until the full candidate is published at an approved, immutable revision and independently tested on another macOS machine.

**Additional release blocker (November 11, 2026):** Local macOS attack tests show that separately detached descendants from either the model or postflight verification can edit the disposable workspace after `accepted:true`. This candidate has **no guarantee of process quiescence**. Independently test this exact failure mode on an authorized published candidate; passing the baseline write-boundary smoke test cannot waive it. A release is **NO-GO** until containment or the security requirement is explicitly redesigned and revalidated.

## Scope and safety

Run this test only on a **disposable macOS project**, not on a real repository with credentials or customer data. Node.js 20+ is required. The offline test does not need Claude login, API credentials, or paid model calls.

This checks the documented macOS write boundary: the agent should not change the trusted verification contract, trusted Hook settings, or parent-owned audit record. It does **not** prove isolation against credential reads, network exfiltration, local unsandboxed services, a malicious trusted command, or host compromise. Apple's `sandbox-exec` is deprecated.

## Optional: reproduce the public baseline (smoke test only)

Use a fresh temporary folder and the fixed **older** revision below. Do not run this inside an existing project checkout. These commands are useful for early compatibility checks, not the current v0.2 release gate.

```sh
set -eu
ROOT="$(mktemp -d /tmp/agentgate-thirdparty.XXXXXX)"
git clone --quiet https://github.com/Krako-Labs/kora-agentgate.git "$ROOT/source"
git -C "$ROOT/source" checkout --quiet --detach 49b100d7e110753affc05ac3d5ea0fe608097566
node --version
sw_vers -productVersion
cd "$ROOT/source"
node protected-runner.mjs --self-test
npm test
npm run test:isolation
```

**Expected:** the self-test returns `result: "PASS"` and `passing-contract`, `forged-workspace-evidence-rejected`, and `trusted-policy-and-audit-write-denied` all pass. Unit tests should have zero failures; Linux-only /proc tests may be skipped on macOS. The isolation script should show blocked policy and Hook writes while preserving normal workspace writes.

## Fresh packaged installation test

Using the same temporary folder:

```sh
cd "$ROOT/source"
npm pack --pack-destination "$ROOT" --silent > "$ROOT/tarball-name"
mkdir -p "$ROOT/consumer"
npm install --prefix "$ROOT/consumer" --offline --ignore-scripts --no-audit --no-fund "$ROOT/$(cat "$ROOT/tarball-name")"
"$ROOT/consumer/node_modules/.bin/agentgate-protected" --self-test
```

The installed copy must also report `result: "PASS"`. This checks the locally built package and offline install, not a real-model Claude Code end-to-end session.

## Test the exact v0.2 candidate (only after authorized publication)

**Do not run this as a release-gate test yet:** there is no published candidate SHA. The maintainer must first obtain publication authorization and provide the full **40-character immutable commit SHA** containing all v0.2 changes. The reviewer must use a separate Mac. Never substitute the current public PR head, local dirty tree, an unpinned branch name, or a package version string for that SHA.

After a candidate is authorized and published, use a **new** disposable folder (not the baseline checkout). Supply the approved SHA yourself from the maintainer's published announcement:

```sh
set -eu
CANDIDATE_SHA=REPLACE_WITH_AUTHORIZED_40_CHARACTER_SHA
BASELINE_SHA=49b100d7e110753affc05ac3d5ea0fe608097566
# A baseline checkout can never satisfy the v0.2 independent review gate.
printf '%s\n' "$CANDIDATE_SHA" | grep -Eq '^[0-9a-f]{40}$'
test "$CANDIDATE_SHA" != "$BASELINE_SHA"
ROOT="$(mktemp -d /tmp/agentgate-v02-candidate.XXXXXX)"
git clone --quiet https://github.com/Krako-Labs/kora-agentgate.git "$ROOT/source"
git -C "$ROOT/source" checkout --quiet --detach "$CANDIDATE_SHA"
test "$(git -C "$ROOT/source" rev-parse HEAD)" = "$CANDIDATE_SHA"
printf 'Verified candidate SHA: %s\n' "$(git -C "$ROOT/source" rev-parse HEAD)"
node --version
sw_vers -productVersion
cd "$ROOT/source"
node protected-runner.mjs --self-test > "$ROOT/source-selftest.json"
npm test
npm run test:isolation
npm run --silent test:consumer > "$ROOT/consumer-smoke.json" # offline install, version and package fingerprint
node --input-type=commonjs - "$ROOT/consumer-smoke.json" "$CANDIDATE_SHA" <<'NODE'
const {readFileSync} = require('node:fs');
const [reportFile, expectedSha] = process.argv.slice(2);
const r = JSON.parse(readFileSync(reportFile, 'utf8'));
// Check critical scenarios by stable names. Do not pin the total to an outdated
// count: the consumer suite grows as new installed-package regressions are added.
const required = [
  'fresh-offline-install', 'installed-package-identity', 'installed-entrypoints-match-source',
  'help---help', 'help-verify---help', 'help-verify--h',
  'VERIFIED', 'FAILED', 'UNKNOWN', 'Claude-Stop-Hook-block',
  'malformed-check-replaces-stale-success-and-blocks-hook',
  'real-project-pass-fail-repair', 'real-project-hook-blocks-failed-tests',
  'reused-evidence-matches-current-failure', 'old-verified-evidence-never-claims-fresh-success',
  'stale-evidence-Claude-Stop-Hook-block', 'mixed-help-fail-closed',
  'macOS-protected-offline-selftest',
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
if (r.result !== 'PASS' || r.platform !== 'darwin' ||
    r.evidenceClass !== 'synthetic-offline-consumer' ||
    r.sufficientForRelease !== false || r.externalMacOSValidation !== false ||
    r.sourceCommit !== expectedSha || r.sourceTreeDirty !== false ||
    r.sourceCommitIdentifiesCurrentTree !== true || r.sourceBytesMatchHead !== true ||
    r.sourceModesMatchHead !== true || r.installedEntrypointsMatchSource !== true ||
    !Array.isArray(r.checks) || r.passed !== r.checks.length || r.passed < required.length ||
    new Set(r.checks).size !== r.checks.length || !required.every(name => r.checks.includes(name)) ||
    r.failed !== 0 || !/^[a-f0-9]{64}$/.test(r.packageSha256)) {
  throw new Error('Installed-consumer scenarios or provenance do not match the published clean candidate');
}
console.log('Clean candidate source and installed package provenance: PASS');
NODE
npm pack --ignore-scripts --pack-destination "$ROOT" --silent > "$ROOT/tarball-name"
mkdir -p "$ROOT/consumer"
printf '{"private":true}\n' > "$ROOT/consumer/package.json"
npm install --prefix "$ROOT/consumer" --offline --ignore-scripts --no-audit --no-fund --no-save "$ROOT/$(cat "$ROOT/tarball-name")"
"$ROOT/consumer/node_modules/.bin/agentgate-protected" --self-test > "$ROOT/installed-selftest.json"
node --input-type=commonjs - "$ROOT/source-selftest.json" "$ROOT/installed-selftest.json" <<'NODE'
const {readFileSync} = require('node:fs');
const names = ['passing-contract', 'forged-workspace-evidence-rejected', 'trusted-policy-and-audit-write-denied'];
for (const file of process.argv.slice(2)) {
  const r = JSON.parse(readFileSync(file, 'utf8'));
  if (r.result !== 'PASS' || r.evidenceClass !== 'synthetic-offline-smoke' ||
      r.workspaceQuiescenceEstablished !== false || r.sufficientForRelease !== false ||
      r.checks?.length !== names.length || !names.every((n, i) => r.checks[i].name === n && r.checks[i].ok === true)) {
    throw new Error('Candidate offline smoke evidence failed its documented acceptance check');
  }
}
console.log('Candidate offline smoke evidence: 2/2 checked (NOT a release approval)');
NODE
```

The last verified local consumer run contained **32 named checks** (macOS). The gate requires the current named acceptance scenarios, including trusted launcher installation outside the workspace, rejection of unsafe contracts and direct or symlinked workspace audit directories, detection of weakened project tests, and malformed-check handling that replaces a stale success and returns a parseable Hook block. It accepts future additional checks without pinning the exact count. It still rejects missing scenarios, duplicate names, dirty source, or a mismatched SHA. This test checks reported results and provenance; it is not a cryptographic attestation or independent security approval.

**Check the result, not only the exit code.** Both protected self-tests must report their three named checks as passing, with `sufficientForRelease:false` and `workspaceQuiescenceEstablished:false` for the local v0.2 behavior described here. Those negative fields are expected: three passing synthetic checks **do not** establish containment. Any missing field, unexpected outcome, or changed behavior must be reported, not silently treated as PASS. Record the exact SHA, OS/Node versions, command results and redacted errors. Retain artifacts locally. Never upload private audit logs or environment variables.

Then exercise the **installed** `agentgate` CLI with disposable contracts for `VERIFIED` (exit 0), `FAILED` (exit 1), `UNKNOWN` (exit 2) and failed Claude Stop Hook (JSON `decision:"block"`, exit 0). Verify that a mistyped audit flag and a missing `--evidence` value exit 2 without treating an old VERIFIED file as current. An evidence destination identical to the contract, including a symlink alias to that contract, must also be rejected before writing. The Hook must block the invalid option and symlink-alias cases. Also confirm that `{"checks":[null]}` replaces an earlier `VERIFIED` audit with a current `UNKNOWN` audit, and that the Hook returns a parseable JSON `block`. Confirm that written evidence matches each live report's `id` and status; an old `VERIFIED` JSON file is not proof of the current run. `npm test` covers these cases, but this separate packaged-install trial confirms that users can run the shipped CLI.

### Reproduce the known process-containment gaps

From the **approved candidate checkout** on the separate Mac, run this focused test with only disposable fixtures:

```sh
node --test --test-name-pattern='KNOWN LIMITATION: detached' test/protected-runner.test.mjs
```

The expected current result is **2 passing tests**. **PASS here means that each test reproduced an unsafe late write after the parent accepted an audit**; it is **not a security PASS**. One test detaches a model descendant. The other detaches a postflight descendant in the default mode. Both use temporary workspaces and mock agents, not a real Claude account. The optional read-only postflight mode can deny the postflight writer, but does not contain detached model writers.

### Reproduce the mutable check implementation risk

From the **approved candidate** on a distinct disposable Mac, run:

```sh
node --test --test-name-pattern='KNOWN LIMITATION: model can weaken workspace check implementation' test/protected-runner.test.mjs
```

The current regression expects **1 passing characterization test**. It first demonstrates that a mock model weakens a workspace-local check and the trusted parent accepts the weaker check. It then confirms an independent assertion outside the workspace rejects the same modification. The initial false acceptance remains an **unresolved check-integrity risk**, not a successful security test. The audit must report `declaredCheckImplementationsPinned:false`; `--postflight-read-only` cannot undo the model's earlier change. Record it as `REPRODUCED BLOCKER`, `NOT REPRODUCED`, or `NOT RUN`.

Record each test's outcome separately as `REPRODUCED BLOCKER`, `NOT REPRODUCED`, or `NOT RUN` and keep the exact output locally. If a test stops reproducing, investigate the changed conditions and audit evidence instead of treating it as automatic proof of safety. Do not substitute a baseline-only checkout, a same-machine result, or the synthetic `--self-test` for independent candidate validation.

Even a flawless independent smoke run is **not** sufficient to approve the current sandbox security claim. An audit with `accepted:true` does not mean all writers stopped. The release remains blocked unless containment is demonstrated or the approved product scope explicitly drops the containment claim and the narrower design receives its own independent review.

## Report template

Open a [GitHub issue](https://github.com/Krako-Labs/kora-agentgate/issues) using this structure. **Do not send secrets, raw prompts, private paths, whole environment dumps, or proprietary content.**

```text
AgentGate v0.2 independent macOS validation
Reviewer: (GitHub handle or anonymous)
Machine: Apple Silicon / Intel
macOS version:
Node version:
Revision tested: <exact 40-character SHA from git rev-parse HEAD>
Candidate SHA source: <approved published announcement URL, or BASELINE_ONLY>
Evidence tier: BASELINE_ONLY / CURRENT_V02_CANDIDATE (only with published approved SHA and a separate Mac)
Machine distinct from maintainer MSM2-1: YES / NO
Fresh clone: PASS / FAIL
Offline self-test (3 checks): PASS / FAIL
Unit tests: X passed / X failed / X skipped
macOS isolation: PASS / FAIL
Fresh package install + self-test: PASS / FAIL
Installed CLI VERIFIED / FAILED / UNKNOWN and Hook: PASS / FAIL / NOT RUN
Trusted preflight rejects workspace-local audit path: PASS / FAIL / NOT RUN
Trusted preflight rejects symlinked audit path into workspace: PASS / FAIL / NOT RUN
Report ID matched stored evidence in each case: YES / NO / NOT RUN
Detached-model-descendant late write: REPRODUCED BLOCKER / NOT REPRODUCED / NOT RUN
Detached-postflight-descendant late write (default mode): REPRODUCED BLOCKER / NOT REPRODUCED / NOT RUN
Mutable workspace-local check implementation accepted after model rewrite: REPRODUCED BLOCKER / NOT REPRODUCED / NOT RUN
Unexpected error (redacted):
Reproduction steps (redacted):
Did any check incorrectly report VERIFIED? YES / NO / UNKNOWN
```

## Package scope and release decision

This checklist is for the **combined protected-launcher candidate**, which is currently NO-GO. A local validator-only CLI might be a useful smaller public product, but the current v0.2 tarball **still includes** `agentgate-protected`. Do not rename or silently treat that package as a core-only release. A future core-only release would require an explicit package boundary, fresh exact-artifact tests and a separately reviewed acceptance protocol. This checklist cannot approve it by implication.

## Release acceptance

An independent developer must perform and report these checks on a machine distinct from the maintainer's development host, using the **exact published revision that includes the full v0.2 candidate changes**. The public baseline pinned above is insufficient, regardless of its PASS result. A successful local run on MSM2-1 is also insufficient. No such candidate revision is published yet. Repeating a local test or running CI cannot alone satisfy this external acceptance gate. Keep v0.2 unreleased while the candidate is unpublished, external evidence is missing, or failures are unexplained.

This checklist does not authorize publishing, tagging, merging, or bypassing third-party testing.
