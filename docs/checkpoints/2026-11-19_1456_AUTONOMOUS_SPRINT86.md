# AgentGate — Sprint 86: reviewed development-branch push candidate

**Host/time:** MSM2-1, 2026-11-19 14:56:28 KST.

**Reviewed source commit:** `ab1186ad3e9fa99818f9bb9e54ef750423a73843` on branch `review/agentgate-v02-qc-20261119`.

## Baseline and scope

Read the host AGENTS.md and KRAKO_CONTEXT.md, repository README, latest Sprint85 checkpoint, Git branch and status, and writer indicators. No active AgentGate writer lock was found. An unrelated, stale read-only Codex review from Sprint78 was left untouched. Previous local work was preserved.

Only AgentGate code, docs, and tests were staged: 28 files, no evidence logs and none of the 86 older local checkpoint reports. The existing public PR #5 branch at baseline 49b100d was preserved; review branch is separate. The user authorized Commit & Push after staged QC on 2026-11-19.

## Implementation / code diff

The commit consolidates existing Sprint0–85 local changes: fail-closed CLI and Hook, trusted evidence/run IDs, timeout and output stream handling, limited macOS isolation testing, Core-only npm packaging, source identity/integrity, installer security and external reviewer instructions. No new production change was introduced during the pre-push review.

Reviewed staging had zero whitespace errors, no obvious secret markers, and no unstaged tracked changes. The first commit includes 28 files; historical local checkpoints remain in the maintainer working tree.

## Executed macOS native QC

All commands executed on canonical macOS. After the code commit, a disposable fresh Git clone at the exact reviewed commit was created under a path with spaces and Unicode, verified sourceTreeDirty:false / sourceCommitIdentifiesCurrentTree:true / sourceBytesMatchHead:true / sourceModesMatchHead:true, then deleted after the tests.

| Exact command in fresh checkout | Outcome |
| --- | --- |
| npm test | 95 PASS, 0 FAIL, 1 Linux-only SKIP; exit 0 |
| npm run --silent test:core | 13/13 PASS; exit 0 |
| npm run --silent test:core-release-shape | 13/13 PASS; exit 0, disposable non-private release-shaped package only |
| npm run --silent test:consumer | 32/32 PASS; exit 0, installed combined-package flow |
| npm run --silent test:isolation | 7/7 scoped macOS assertions true; exit 0 |
| npm run --silent test:preview | PASS synthetic-only; workspaceQuiescenceEstablished:false and sufficientForRelease:false |
| node --check agentgate.mjs; node --check protected-runner.mjs; git diff --check | PASS precommit |
| secret-marker/path scan, staged git diff --check | PASS; no matched credential patterns |

Logs are stored only under ignored evidence/agentgate-prepush-20261119_143647 and evidence/agentgate-postcommit-* on the maintainer Mac. This is NOT external independent review.

## Installed gStack review

Installed gStack review was actually invoked twice. First timeout: gStack metadata directory denied. Second attempt used its own writable session state and **completed the native adversarial Agent dispatch** using the required "Think like an attacker and a chaos engineer" prompt, produced Pre-Landing Review, and reported no new P0/P1 defects. The reviewer explicitly allowed commit/push to an **experimental review branch** (confidence 8/10 for branch-only push, not release).

Full gStack result: **INCOMPLETE**, never PASS. Claude Code external adversarial/structured lanes failed with ENOTFOUND; read-only .git sandbox prevented a temporary index fingerprint and fresh base fetch. No review result was invented; the separate native Codex adversarial Agent attempted tests but its restricted sandbox denied operations that pass in native host QC. No source edits from review.

## Release gate and remaining risks

**Public v0.2 NO-GO.** Core-only release artifact has not been officially published or tested by an external independent macOS reviewer. The reviewed combined-package manifest still includes experimental agentgate-protected; the Core-only release-shaped artifact is disposable. Do not merge, tag, release, npm publish, or claim a security certification.

Protected Launcher still has critical known limitations: detached model/postflight descendants can outlive audit acceptance, agent-writable workspace check scripts can be weakened, full parent SIGKILL and quiescence are not covered, and broad reads/network or unsandboxed services remain outside enforcement. Core VERIFIED proves only the declared check commands exited successfully at the observed time; audit files are not signed or same-user tamperproof.

## Next actions

Push this reviewed development branch without force; verify the remote SHA equals local HEAD, then observe the CI matrix. Keep main and the older public PR #5 branch untouched. Prepare separately authorized immutable Core-only packaging and real external macOS reviewer evidence before any public release.

**Task AgentGate Sprint 86 Implemented locally — native QA PASS, gStack native adversarial completed / overall INCOMPLETE, public RELEASE NO-GO.**
