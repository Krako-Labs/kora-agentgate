# AgentGate — Autonomous Sprint 98: launch follow-up evidence

**Status:** Engineering and native QC complete. This checkpoint precedes development-branch push. Public Core-only v0.2 release remains NO-GO.

## Baseline and scope

Read canonical MSM2-1 host AGENTS.md and KRAKO_CONTEXT.md, repository README, Sprint97 checkpoint, Git branch/status and writer locks. Starting branch review/agentgate-v02-qc-20261119 at 34c9ee9 had nine preexisting modified tracked files and 97 untracked historical checkpoints. No active project writer lock found. All existing work preserved. User authorized review/QC, commit and push of the latest changes and a standalone reproducible proof for a truthful social follow-up. No merge, tag, npm publication or security certification authorized.

## Implementation

- Added examples/stale-evidence-demo.mjs: one-command, no-API-key executable proof for non-root macOS/Linux. Initially a declared check returns VERIFIED with saved receipt. The example makes ONLY its disposable evidence directory read-only. The same passing check now produces UNKNOWN (exit 2, evidenceWriteSucceeded:false), old VERIFIED bytes remain unchanged and must be treated as stale, and Claude Stop Hook mode returns block. It restores permissions and removes all temporary fixtures.
- Added test/stale-evidence-demo.test.mjs and a README Table-of-Contents entry and section linking to the source branch. This is not an official v0.2 release or a proof of test integrity.
- Retained and committed Sprint87–97 prior dirty changes including the Core-only npm/README verification work, FIFO contract prevention, longer evidence basenames and CI permissions/coverage. Source commit 93a8f54fcfe589d433b8adbb8f8a68742808af77, 11 files.
- No changes outside AgentGate.

## gStack review

Installed gstack-review actually invoked through native Codex with the current tracked diff and untracked demonstration files. Time limit 220 seconds exited 124. The restricted reviewer sandbox denied temporary Git index operations and macOS sandbox-exec (EPERM); a completed adversarial Agent dispatch and full Pre-Landing Review were not obtained. No full security-review PASS claimed. Independent manual read-only diff review checked user-visible claims, missing evidence handling, restoration of permissions, same-user evidence limitations and no secret markers; no newly established P0/P1. **Full gStack: ATTEMPTED / NOT COMPLETE.** Plan/optional gStack QA: NOT RUN; bounded plan and project-native verification completed. No /ship or auto-commit /qa used.

## Actual macOS QA on exact committed code

A fresh disposable Git clone at commit 93a8f54fcfe589d433b8adbb8f8a68742808af77 in a path with spaces and Unicode had sourceTreeDirty:false, sourceCommitIdentifiesCurrentTree:true, sourceBytesMatchHead:true and sourceModesMatchHead:true.

| Executed command in fresh checkout | Observed result |
| --- | --- |
| npm test | 98 PASS / 0 FAIL / 1 Linux-only SKIP |
| node examples/stale-evidence-demo.mjs | PASS, fresh UNKNOWN / Stop Hook block, old receipt preserved |
| npm run --silent test:core | 17/17 PASS |
| npm run --silent test:core-release-shape | 22/22 PASS |
| npm run --silent test:consumer | 32/32 PASS |
| npm run --silent test:isolation | 7/7 scoped macOS conditions true |
| npm run --silent test:preview | synthetic PASS; workspaceQuiescenceEstablished:false, sufficientForRelease:false |
| node --check and git diff --check | PASS |

Actual executed logs are git-ignored under evidence/agentgate-sprint98-qc-20261129_203714 and evidence/sprint98-clean-checkout-20261129_204434. Disposable clone and install fixtures were removed. These are local tests, not external acceptance.

## Release/distribution and next action

- Core-only PUBLIC v0.2 NO-GO: requires approved immutable release candidate, official artifact/checksum, external macOS reviewer acceptance and launch approval.
- Protected Launcher SECURITY NO-GO: detached model processes, mutable workspace-local tests, parent SIGKILL, network/broad read and unsandboxed services remain unresolved boundaries.
- Prior October public SNS posts already covered DONE/verification, VERIFIED/FAILED/UNKNOWN and experimental Stop Hook. The updated messaging must show one real fail-closed proof rather than pretend those old features are new.
- Next: push this verified experimental review branch without force, confirm remote SHA and observe GitHub CI. Prepare X/LinkedIn follow-ups with the exact immutable demo-source link and seek copy approval before social publishing.

Task AgentGate Sprint 98 Implemented locally — QA PASS; gStack full INCOMPLETE; PUBLIC RELEASE NO-GO.
