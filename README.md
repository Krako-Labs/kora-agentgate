# AgentGate

**A coding agent saying DONE isn't proof. Run the checks before accepting the claim.**

AgentGate is a small Node.js CLI. It runs the test commands you declare and records their exit codes as JSON evidence. An optional Claude Code Stop hook can block a completion claim when checks fail.

## Contents

- [Try it in one minute](#try-it-in-one-minute) — see a pass and a failure without a model or API key
- [Reproduce a stale-evidence failure](#reproduce-a-stale-evidence-failure) — run one real fail-closed example
- [Verify your own project](#verify-your-own-project) — define the checks that matter
- [Use the Claude Code Stop hook](#use-the-claude-code-stop-hook) — block unsupported DONE claims
- [What VERIFIED means](#what-verified-means) — understand the evidence and limits
- [v0.2 release decision](#v02-release-decision) — what is safe to ship and what remains blocked
- [Protected launcher preview](#experimental-macos-protected-launcher-development-preview) — separate experimental macOS feature

## Try it in one minute

**Requirements:** Node.js 20+ and a terminal. Claude Code is not required.

```sh
git clone https://github.com/Krako-Labs/kora-agentgate.git
cd kora-agentgate
node agentgate.mjs verify --contract examples/pass.json --evidence evidence/pass.json
node agentgate.mjs verify --contract examples/fail.json --evidence evidence/fail.json
```

The first command prints `"status": "VERIFIED"` and exits with code 0. The second prints `"status": "FAILED"` and exits with code 1; **that failure is expected**. Both create JSON evidence in the `evidence/` directory.

AgentGate saves evidence to a temporary file, then moves it into place. This prevents a partial write from replacing the previous result. If the evidence destination is a symlink, AgentGate replaces the link rather than overwriting its target. Each recorded run has a unique `id` and start/end timestamps, including a preflight `UNKNOWN` caused by a missing or invalid contract. If saving fails, AgentGate returns `UNKNOWN`, not `VERIFIED`; an older evidence file might still exist. For CLI runs with `--evidence`, the console JSON includes `evidenceWriteSucceeded: true` only when the writer exits successfully, or `false` with a stale-evidence warning when it fails. This field is a local write result, **not** a durable-storage, signature, or sandbox guarantee. The Claude Stop Hook blocks completion and warns that prior evidence may be stale when saving fails. **Use the current CLI exit code or Hook decision and match the current report ID. Do not treat a previous `VERIFIED` evidence file as proof of a new run.** This is not a workspace security boundary.

The evidence writer requires a nonblank run ID, valid check records, and a status consistent with the recorded check outcomes. A FAILED report needs a failed check; UNKNOWN needs an uncertain check or a preflight error. An inconsistent report cannot replace earlier evidence. A run ID helps correlate local results but is not proof of authenticity or protection against same-user forgery.

For the **unpublished local candidate**, the three normal CLI exit codes are **0 VERIFIED**, **1 FAILED**, and **2 UNKNOWN**. A missing executable, malformed contract, non-regular contract file (such as a named pipe), timeout, signal-terminated check, or failed evidence write returns UNKNOWN rather than VERIFIED or an ordinary test failure. CLI option errors (including a missing `--evidence` path) exit 2 and never report VERIFIED; in Stop Hook mode they return a JSON `block` decision instead. A contract/evidence path collision (including an existing path alias) is rejected before checks run, so a typo cannot replace the trusted contract with an audit file. This is a preflight safeguard, not protection against concurrent filesystem changes. Run `node agentgate.mjs --help` or `node agentgate.mjs verify --help` for CLI usage (available in the local development candidate; not yet published).

## Reproduce a stale-evidence failure

**New development-branch demo (not a published v0.2 release).** A previous successful test can leave a `VERIFIED` JSON file. What happens when the next check also passes, but AgentGate cannot save new evidence?

From a checkout of the [review branch](https://github.com/Krako-Labs/kora-agentgate/tree/review/agentgate-v02-qc-20261119), run on macOS or Linux as a **non-root user**:

```sh
node examples/stale-evidence-demo.mjs
```

The demo uses only disposable files in the OS temporary directory; it intentionally makes that directory's evidence subfolder read-only, then restores permissions and removes its files. No Claude Code account, model, API key, or external service is required.

Expected: the first run returns `VERIFIED` (exit 0). When the new evidence write is blocked, a declared check still exits 0 but the CLI returns `UNKNOWN` (exit 2) and `evidenceWriteSucceeded:false`. The older file remains `VERIFIED` **but is stale**. In Stop Hook mode, the fresh decision is `block`. This checks fail-closed handling, **not** test integrity, signed evidence, workspace isolation or completion of all requirements. The branch is experimental; it is not an official Core-only distribution.

## Verify your own project

**Run the install from the intended project directory.** It needs a `package.json`. For an empty new folder, run `npm init -y` first. Without a local package manifest, npm can walk up to a parent project and install there instead; the expected `node_modules/.bin/agentgate` will then be missing from your folder.

**Choose the correct build.** The GitHub install without a branch name gets the public `main` branch, **v0.1.1**. It is not the unpublished local v0.2 candidate. The public preview branch has a different CLI and an older v0.2 implementation. These sources were checked with fresh npm installs on November 13, 2026:

| Install source | What you actually get | Important limitation |
| --- | --- | --- |
| `npm install --save-dev github:Krako-Labs/kora-agentgate` | Public `main`, v0.1.1 | Core `agentgate` CLI only; no `agentgate-protected` binary |
| `npm install --save-dev github:Krako-Labs/kora-agentgate#feat/protected-launcher-v02` | Public preview branch, v0.2.0-beta.0 at `49b100d` | **Older baseline**, missing the current unpublished security fixes |
| Local maintainer checkout and `npm pack` | Unpublished working-tree v0.2 candidate | Not available from GitHub; not independently validated or approved for release |

The two v0.2 builds can show the **same package version** while containing different code. Neither public install currently supports the improved `agentgate --help` (it exits 2). Use the `verify` command below to try the public CLI. Do not use the public preview branch as proof of testing the latest v0.2 changes.

**Known public v0.1.1 failure (reproduced on macOS, November 13, 2026):** A malformed contract containing `{"checks":[null]}` causes an uncaught error (exit 1), not a JSON `UNKNOWN` report. The same input in Claude Stop Hook mode exits 1 **without a JSON block decision**. An older `VERIFIED` evidence file can remain unchanged. **Never treat a previous evidence file as a fresh success.** Correct the contract and rerun verification; require a current, parseable result before accepting completion. The unpublished local candidate handles this case as `UNKNOWN` and returns a Hook `block` decision, but it has not passed the v0.2 release gate.

Install the public core CLI using the first command above. Then add `.agentgate.json` at your project root:

```json
{
  "checks": [
    {
      "name": "tests",
      "argv": ["npm", "test"],
      "timeoutMs": 30000
    }
  ]
}
```

**Package test scripts:** `npm test`, `npm run test:consumer`, `npm run test:isolation`, and `npm run test:preview` are maintainer checks for a full **source checkout**. The installed npm package intentionally excludes their source fixtures and does not promise those scripts will run from `node_modules`. Use the installed `agentgate` or `agentgate-protected` binary to test the package itself. The public GitHub version is not the unpublished local v0.2 candidate.

Run:

```sh
./node_modules/.bin/agentgate verify --contract .agentgate.json --evidence evidence/latest.json
```

Replace `npm test` with commands that actually verify your work. Give each check a distinct name. Keep secrets and private output out of evidence files.

**First-time setup:** Run `npm test` by itself before adding AgentGate. It must be a real test for your project, not a placeholder that always exits 0. The **unpublished local candidate** also shows a copyable `.agentgate.json` contract and a verify command with `agentgate --help`; this improved help is not available in the older published baseline.

## Use the Claude Code Stop hook

Claude Code is optional. To add a Stop hook, update your project's `.claude/settings.json`:

```json
{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node /ABSOLUTE/PATH/agentgate.mjs verify --contract .agentgate.json --evidence evidence/latest.json --claude-hook"}]}]}}
```

When checks pass, the hook prints `{}`. Otherwise it prints `{"decision":"block",...}`. The hook exits 0 so Claude Code can read the JSON decision. A blocked Hook gives the failing check name (or check number) and exit status, timeout, or execution error. It does **not** copy command output into the Hook reason; inspect the local evidence file for details. When several checks fail, the Hook shows up to three failed checks and the number of additional failures. If any check could not run, the overall status is `UNKNOWN` even when other checks returned failing exit codes. The saved evidence contains each result. Limit retries: a check that cannot pass can repeatedly block completion. AgentGate does **not** fix failing tests.

## What VERIFIED means

**VERIFIED means the declared commands exited successfully when AgentGate ran them.** It does not prove that every requirement was met, that the commands were trustworthy, or that other background processes stopped.

- **Use only trusted contracts.** Commands run with your user's permissions. Do not run checks copied from untrusted sources.
- **A pinned contract is not a pinned test.** In the experimental protected launcher, a model can change a workspace-local test script or `package.json` before postflight. Its original command may then pass a weaker test. The parent pins the verifier and command arguments, **not** the implementation or all dependencies of each check. Independent acceptance assertions should live outside the agent-writable workspace. The protected audit explicitly records `declaredCheckImplementationsPinned:false` and `workspaceQuiescenceEstablished:false`. See the [outside-workspace assertion example](docs/PROTECTED_LAUNCHER_PREVIEW.md#concrete-independent-check-installed-consumer-trial) for an offline pass → unsafe pass → detected failure → repair trial.
- Checks run in order. Timeouts apply per check, not to the entire contract.
- On timeout, AgentGate first sends `SIGTERM` to the directly launched check. If it does not exit, it sends `SIGKILL` after a short grace period. This is **best-effort cleanup of the direct child**, not containment of detached processes or a guarantee that all child-side effects stopped. The result remains `UNKNOWN`.
- A check finishes only when its process **and captured stdout/stderr streams close**. A child that inherits an output pipe can delay the result. If that pipe remains open past the check timeout, AgentGate returns **UNKNOWN** rather than claiming VERIFIED. This protects evidence completeness; it does **not** terminate detached child processes or prove that the workspace is quiet.
- **A killed caller is not a completed verification.** The internal evidence writer checks whether its original CLI process is still its parent before replacing the audit. A disposable macOS test proves that a complete payload does not commit when the caller dies *before* the paused writer resumes. **This is best effort, not a transaction:** the caller could die just after the check or after the rename but before receiving confirmation. An evidence file is not authenticated proof that the CLI returned success; use the live result and matching run `id`.
- Evidence may contain command output. Treat it as project data, not as a public log.
- Evidence keeps up to the last 16,000 UTF-16 code units of stdout and stderr per check, without cutting a Unicode character in half. Each check reports `stdoutTruncated` and `stderrTruncated` as `true` when earlier output was dropped. **VERIFIED only means that the declared command passed; it does not mean the stored output is complete.**
- The core CLI and Stop hook have local tests; production behavior across agents remains unvalidated.
- Maintainers and reviewers can run `npm run test:consumer` in this **unpublished candidate**. It builds a local package, installs it offline in a disposable path with spaces and Unicode, and checks installed CLI outcomes, matching evidence IDs, malformed-contract `UNKNOWN` and Hook blocking after an earlier VERIFIED result, a fresh project-defined `npm test` pass → fail → repair cycle, replacing a previous VERIFIED with a new FAILED, failing closed when a stale evidence file cannot be replaced, the Stop Hook, and macOS synthetic self-test. The output includes the local package SHA-256 fingerprint, the Git `sourceCommit`, and `sourceTreeDirty`. It compares tracked source bytes **and executable file modes** with the Git commit (including changes hidden from Git status) and verifies the installed package identity and both installed CLI entrypoints against the source bytes. **When `sourceTreeDirty:true`, the Git commit is only a baseline, not the identity of the unpublished candidate.** The fingerprint is **not** a signature, external validation or a release approval.
- AgentGate has no telemetry, background service, automatic fixes, or publishing.

## v0.2 release decision

**NO-GO as of November 13, 2026.** The local candidate is not a published, immutable revision. Public GitHub installs do not contain the latest fixes. There is no independent external macOS acceptance report.

Two different products must not share the same security claim:

| Scope | What the evidence supports | Decision |
| --- | --- | --- |
| **Core validator** (`agentgate verify` and optional Stop Hook) | Local macOS tests and disposable npm installs show that declared commands run and produce pass, fail, or unknown evidence. This **does not** prove test integrity or secure isolation. | **Preferred narrow release scope**, but NOT READY. Build a separate candidate **without the experimental protected launcher**, test its exact package, obtain independent macOS review, and request publication approval. The current v0.2 package still includes both binaries. |
| **Protected launcher** (`agentgate-protected`) | Local macOS tests confirm some scoped write restrictions. They also reproduce detached writers changing the workspace after acceptance and agents weakening workspace-local checks. | **Security-preview NO-GO.** Do not claim containment or a trusted completion security boundary. Resolving or explicitly redesigning these guarantees requires separate adversarial review and independent tests. |

A passing test count cannot override a known false `VERIFIED` or missing reviewer evidence. The existing [independent macOS checklist](docs/V02_INDEPENDENT_TESTER_CHECKLIST.md) applies to the **combined protected candidate**. It is **not** a shortcut for approving a future core-only package: that narrower artifact needs its own published SHA, tested package manifest, acceptance checks, and independent reviewer results.

The [separate Core-only independent reviewer checklist](docs/CORE_ONLY_INDEPENDENT_TESTER_CHECKLIST.md) requires an approved immutable commit, the exact independently checked tarball, a published SHA-256, an external macOS reviewer and real installed-consumer test evidence. It is **not executable as a release gate today** because the candidate does not exist publicly. The current combined Protected Launcher checklist cannot be reused.

**Local core-only packaging test:** `npm run test:core` creates a temporary `private:true` package with only the `agentgate` executable, installs the tarball offline into a disposable project, confirms that protected runtime files are absent, and tests pass/fail/unknown/Hook blocking. The packaged README is [Core-only Preview](docs/CORE_ONLY_PREVIEW.md). It also verifies a real consumer project test through pass → fail → repair, fresh evidence IDs, and a failing Stop Hook decision. It deletes the temporary package after the test. **This is not a published or independently reviewed release candidate.** Its SHA-256 output identifies only that ephemeral tarball; there is no immutable public commit that contains the current source. The existing combined package and its release gate are unchanged.

**Future Core-only package documentation:** The intended [Core-only release README](docs/CORE_ONLY_RELEASE_README.md) is separate from the private smoke-test README. The independent reviewer checklist requires a future approved public artifact to contain the release README byte-for-byte, not the local `private:true` preview instructions. Maintainers can run `npm run test:core-release-shape` to build, install, test, and delete a disposable `private:false` package with the release README. This checks package shape only. It does not create an approved candidate or prove immutable source, external review, or release authorization. Do not distribute the temporary archive.

**Next decision:** Keep local security research separate from the public CLI. Stop adding nonessential features until the narrow package boundary, external tester and actual first-user feedback are available. Neither track may be committed, tagged, pushed, or published without approval.

## License
MIT. This project is independent of other software using the name AgentGate.

## Experimental macOS protected launcher (development preview)

**Release status:** The public preview branch currently points to baseline SHA `49b100d` (checked November 11, 2026). The newer local v0.2 security fixes have **not been published**. Cloning the public branch runs only the baseline test and does not validate the unreleased candidate.

**Try the published baseline macOS write-boundary smoke test without Claude login or an API key:**

```sh
git clone -b feat/protected-launcher-v02 https://github.com/Krako-Labs/kora-agentgate.git ~/agentgate-preview
node ~/agentgate-preview/protected-runner.mjs --self-test
```

This offline test uses a disposable mock agent; it is not a security audit or a real-model integration test. The unpublished candidate reports `sufficientForRelease:false` and `workspaceQuiescenceEstablished:false` even when its three smoke checks pass. The public baseline does not yet include those machine-readable fields.


**Known release blocker (verified November 11, 2026):** Native macOS adversarial tests reproduced separately detached model and postflight children writing to the workspace **after** a parent audit was accepted. An accepted audit means only that the declared checks passed when observed; it is not proof that all agent/check processes stopped. New audit records explicitly include `workspaceQuiescenceEstablished:false` and `descendantContainment:"process-group-best-effort"`. **Do not treat this candidate as secure isolation or a production release.**

The v0.2 candidate includes a **trusted external launcher** that runs Claude Code in a scoped macOS write sandbox with the verification contract and Hook settings outside the agent-writable project. Local safety tests also verify that ordinary background children of the model and postflight checker are stopped before an accepted audit. The **unpublished** `--postflight-read-only` option gives verification checks and their descendants a separate profile that cannot write the workspace. It requires checks that do not write project files. Its native tests blocked direct and detached postflight writers, but it cannot stop detached **model** writers. This is **not** a general-purpose security sandbox. It does not block all reads, network exfiltration, local service escapes, or unsandboxed alternative launch paths.

See [Protected Launcher Preview](docs/PROTECTED_LAUNCHER_PREVIEW.md) for prerequisites, commands, limitations, and the feedback request. The preview's trusted parent performs a separate postflight verification and writes audit JSON outside the agent-writable workspace; checks run again and should be repeatable. The latest public tagged release remains v0.1.1.
