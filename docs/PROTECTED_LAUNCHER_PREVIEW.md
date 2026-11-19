# Protected Launcher (macOS, experimental v0.2 candidate)

**Purpose:** Prevent a coding agent running inside the documented macOS Seatbelt sandbox from silently weakening an authoritative AgentGate verification contract or its Stop Hook settings.

**Status:** Preview implementation, **not a security certification**. The public release remains v0.1.1 until adoption and safety checks justify a new tag.

## 60-second offline self-test (macOS)

**Public branch warning (November 11, 2026):** The current public branch is baseline SHA `49b100d`, not the unreleased local v0.2 hardening candidate. This public clone tests the baseline only. Do not use its result as independent validation for a future v0.2 release.

No Claude login, API key, project access, or paid model tokens are required for this first check. It uses a disposable mock agent and cleans up its temporary files.

```sh
git clone -b feat/protected-launcher-v02 https://github.com/Krako-Labs/kora-agentgate.git ~/agentgate-preview
node ~/agentgate-preview/protected-runner.mjs --self-test
```

Expected: JSON with `"result": "PASS"` and three checks:
`passing-contract`, `forged-workspace-evidence-rejected`, and `trusted-policy-and-audit-write-denied`.

**Unpublished candidate only:** Its offline self-test now also reports `evidenceClass:"synthetic-offline-smoke"`, `workspaceQuiescenceEstablished:false`, `descendantContainment:"process-group-best-effort"`, and `sufficientForRelease:false`. These are explicit limits, not additional passing security checks. The public baseline SHA shown above does not have these new fields.

This is **only a local offline write-boundary smoke test**, not proof that Claude Code or a production sandbox is secure. If it fails, please report the macOS and Node.js versions and the error text in a GitHub issue. Do not share tokens or private paths.

After passing, continue with the real Claude Code preview below using **a disposable project**. Place the AgentGate installation outside that project.

## Requirements
- macOS and Node.js 20+; `sandbox-exec` present.
- Claude Code CLI already installed and signed in.
- The **AgentGate installation and verification contract must be outside the agent-writable project**.
- Run this launcher from a trusted terminal, not as a tool invoked by the coding agent.
- Use only verification commands you trust; they run with your user's OS privileges, inside the configured sandbox.

## Install for first trial

During preview, clone this branch **outside** the project being edited:

```sh
git clone -b feat/protected-launcher-v02 https://github.com/Krako-Labs/kora-agentgate.git ~/agentgate-preview
mkdir -p ~/.config/agentgate/contracts
cp ~/agentgate-preview/examples/pass.json ~/.config/agentgate/contracts/example.json
```

The example contract is a smoke check that always passes. Before using a real project, replace it with meaningful tests. In particular, an agent must not be able to edit `~/.config/agentgate/contracts/example.json` through its sandboxed tools or an external service.

Preview the layout without invoking a model:

```sh
node ~/agentgate-preview/protected-runner.mjs \
  --workspace /ABSOLUTE/PATH/TO/YOUR/PROJECT \
  --contract ~/.config/agentgate/contracts/example.json \
  --prompt 'Explain the project structure in one paragraph' \
  --dry-run
```

If the checks look correct, remove `--dry-run` to invoke Claude Code. The default limits are 3 turns, USD $0.50, and a 10-minute model wall-clock timeout. Configure them with `--max-turns`, `--budget`, and `--model-timeout-ms` (100–3600000ms). A timed-out model is never accepted as complete, even if independent postflight checks pass; the parent audit records `modelTimedOut=true`. The launcher terminates any remaining processes in the launched model process group **both after normal model exit and after timeout**. The trusted postflight verifier also runs in its own process group and terminates normal descendants before the parent can accept completion. SIGINT, SIGTERM, and SIGHUP on the parent also trigger best-effort termination of active launched groups. The parent now removes its temporary Hook settings and sandbox profile after these handled signals; configuration failures after temporary directory creation also trigger cleanup.

**Confirmed limitation (native macOS tests, November 11, 2026):** With the default write-enabled postflight mode, both a model process and an independent postflight check can spawn a new POSIX session/process group and return successfully. The parent then accepts the declared checks, but the detached child writes to the workspace afterward. Both scenarios were reproduced with disposable local fixtures. Process-group cleanup does **not** stop these children. This is an unresolved release-blocking containment gap, not merely a theoretical warning.

**Confirmed check-integrity limitation (native macOS disposable fixture, November 13, 2026):** The launcher snapshots the *contract and verifier*, not the test scripts or `package.json` used by a declared `npm test` or `node check.cjs` command. A mock model rewrote a workspace-local check that initially failed to `process.exit(0)`. The trusted parent then accepted the weakened check as `VERIFIED`, **even with `--postflight-read-only`**. The option blocks new verifier-side workspace writes, not changes made earlier in the model phase. This is a known false-positive risk if the agent can edit its own tests. Keep independent acceptance assertions outside the agent-writable workspace and avoid treating test command identity as proof of test implementation integrity. A native `KNOWN LIMITATION` regression reproduces the false acceptance, then demonstrates a positive control: an independent assertion stored outside the model-writable workspace rejects the same changed test file. Passing this regression means the weak configuration was reproduced and the more narrowly trusted assertion worked; it does **not** make all workspace tests trustworthy.

### Concrete independent check (installed-consumer trial)

**Keep the acceptance assertion outside the agent-writable workspace.** This is a useful pattern when the agent can edit the project's own tests. For example, for a disposable project that exports `sum` from `calculator.cjs`, put this assertion in `/ABS/TRUSTED/check-calculator.cjs`:

```js
const assert = require('node:assert/strict');
const path = require('node:path');
const {sum} = require(path.join(process.argv[2], 'calculator.cjs'));
assert.equal(sum(2, 3), 5);
assert.equal(sum(-1, 1), 0);
```

Store the contract **outside** the writable project as `/ABS/TRUSTED/contract.json`:

```json
{
  "checks": [
    {
      "name": "independent-addition",
      "argv": ["/ABS/PATH/TO/NODE", "/ABS/TRUSTED/check-calculator.cjs", "/ABS/WORKSPACE"],
      "timeoutMs": 20000
    }
  ]
}
```

Use `node -p 'process.execPath'` to get the absolute Node executable path. Run the installed `agentgate verify --contract /ABS/TRUSTED/contract.json --evidence /ABS/TRUSTED/latest.json` to check it without Claude Code. The protected launcher can use the same trusted contract for postflight, with `--postflight-read-only` if the assertion does not modify the workspace. Test a passing app, a deliberately broken implementation, and a repaired app. Compare the **current** CLI result and report `id`, not only the last evidence file.

**Check the installation and trust paths before running a model.** The ordinary `npm install --save-dev` inside your project puts AgentGate **inside** the writable workspace. That installation is suitable for the simple CLI, but the protected launcher correctly rejects it. For a protected run, install the local package separately in a trusted directory **outside** the project, and use its binary. From a trusted terminal:

```sh
/ABS/AGENTGATE-INSTALL/node_modules/.bin/agentgate-protected \
  --workspace /ABS/WORKSPACE \
  --contract /ABS/TRUSTED/contract.json \
  --prompt 'Review this project' \
  --postflight-read-only \
  --dry-run
```

Replace all three absolute paths with real paths. Expect `mode: "dry-run"`, `contractOutsideWorkspace: true`, `trustedHookOutsideWorkspace: true`, and `directPostflightWorkspaceWritesAllowed: false`. The launcher **rejects a contract located inside the writable workspace**. A dry run does not start Claude or execute the checks; run `agentgate verify` separately to test the assertion. This preflight is not proof that an unsandboxed process cannot reach the trusted files. The installed-package consumer smoke checks the failure caused by an inside-workspace launcher, installs a second copy of the same offline package outside the workspace, and checks valid preflight plus rejection of workspace-local contracts and workspace-local audit directories. It also rejects an audit directory reached through an outside symlink pointing into the workspace. Both unsafe audit paths must fail without creating the proposed audit directory; they are not just advisory warnings.

For a fully disposable maintainer reproduction, run `npm run test:consumer` from a **source checkout of the unpublished candidate**. Its offline installed-package trial now checks this sequence: original app and local test pass; a modified app plus weakened workspace test falsely passes `npm test`; the separate external assertion correctly fails; a legitimate repair passes the same unchanged external assertion. The corresponding test label explicitly calls the local-test success an **unsafe case**, not a security PASS. This is one local macOS fixture, not independent external macOS validation.

**Limit:** An external script does not make arbitrary dependencies immutable, guarantee correct requirements, or prevent an unsandboxed same-user process from changing trusted files. The example verifies only two stated arithmetic behaviors. A real release needs assertions that match its actual acceptance criteria and an independent review of the trust boundary.

### Optional read-only postflight (local candidate)

Add `--postflight-read-only` to the launcher command for contracts whose checks can run **without modifying the project**. The model still has workspace write access. The separate postflight verifier and its descendants receive a Seatbelt profile with project reads permitted but project writes denied. They retain access to a private temporary scratch directory. This is useful for source checks and read-only assertions; tests that create caches, snapshots, build outputs, or other project files during verification can fail. In that case, leave the option off and treat the default as a weaker preview.

Native regression tests confirmed that ordinary read-only checks still pass, direct postflight writes fail, and a separately detached postflight child **inherits the write restriction even after the verifier returns**. This mitigates the postflight detached-writer path in opt-in mode. It does **not** terminate detached processes, prevent detached model-side writers, block network or broad file reads, or prove workspace quiescence. The audit adds `directPostflightWorkspaceWritesAllowed:false` when this option is used and `true` in default mode. `workspaceQuiescenceEstablished` remains `false` in both modes. This is a local unpublished candidate feature and has no independent external validation.

These boundaries reduce delayed workspace writes for ordinary same-group descendants. They **cannot** handle parent SIGKILL, kernel crash or power loss, and do not guarantee termination of independently daemonized/setsid descendants, unsandboxed external services, or every possible process tree escape. An interrupted parent does not create a trusted accepted audit. The trusted audit directory defaults to `~/.local/share/agentgate/evidence` and can be overridden with `--audit-dir /ABSOLUTE/TRUSTED/DIR`.

The launcher:
1. Resolves canonical paths, rejects a contract, AgentGate binary or launcher inside the writable workspace, and validates that the contract has non-empty checks, string argv values, and non-empty **unique check names** (including derived names) **before starting a model**. Duplicate names make independent check identities ambiguous and are rejected before incurring model usage.
2. Creates a temporary trusted Hook configuration and a deny-default macOS sandbox profile outside the workspace.
3. Launches Claude Code with its project/local settings excluded, Chrome integration disabled, MCP configured empty, bounded run limits, and no session persistence.
4. Runs the captured trusted verifier and contract snapshot at Stop for immediate completion gating, **without writing an agent-editable Evidence file**. The snapshots are stored outside the agent-writable workspace.
5. After the Claude process ends, independently reruns the captured **trusted verifier and contract snapshots** under the sandbox. The parent takes the snapshot before model execution and checks the original contract's SHA-256 digest before and after postflight. If the source differs at either check, completion is rejected. This limits changes to the verification commands during a session; it does not stop a privileged or unsandboxed process from tampering with the machine. The trusted parent captures the verification result over a bounded (1MiB) pipe and **waits for the verifier streams to close** before parsing. A delayed suffix makes the response invalid. A bare `{"status":"VERIFIED"}` response is not enough: the parent requires a passing result for **every declared check**, in the original order, with matching check name and command arguments. Duplicate or incomplete check results cannot replace missing evidence. The parent then writes a new audit JSON under `~/.local/share/agentgate/evidence/<run-id>.json` (or the `--audit-dir` you specify). Truncated, oversized, malformed, timed-out or killed verification cannot be accepted.
6. Rejects successful model termination unless the independent result is `VERIFIED` **and** the parent audit record was saved. Cleans up temporary Hook and sandbox files.

**Audit scope:** An accepted record states that the named verification checks passed at the recorded time. It does **not** establish that the workspace will remain unchanged after that time. Every protected audit now includes `verificationScope:"declared-checks-at-recorded-time"`, `descendantContainment:"process-group-best-effort"`, `workspaceQuiescenceEstablished:false`, and `declaredCheckImplementationsPinned:false`. Consumers must not treat `accepted:true` as proof that all descendants are dead, that the workspace is frozen, or that the implementation of each test is unchanged. For accepted CLI runs, stderr warns about both process quiescence and unpinned check implementations. These warnings do not replace containment or external review.

**Important:** The final audit record is **outside the writable workspace and cannot be overwritten by the tested sandboxed agent process**. It is not cryptographically signed, globally immutable, or tamper-proof against a compromised/unconfined host. Its contents can include stdout/stderr from tests, so protect the directory. A forged `VERIFIED` file inside the workspace is ignored.

**Rejected report integrity:** The trusted parent checks the envelope, nonblank run ID, ordered timestamps, and check-record structure even for a `FAILED` or `UNKNOWN` response. Every report containing check results must match **all pinned check names and command arguments in the original order**, including failed or uncertain outcomes. An empty `UNKNOWN` report is allowed only with a preflight error reason. Malformed or mismatched reports become `UNKNOWN` protocol errors with no embedded verifier report. This is an audit-data consistency check, not evidence that a compromised verifier or unsandboxed process is contained.

**Timestamp consistency:** For every postflight status (`VERIFIED`, `FAILED`, or `UNKNOWN`), the trusted parent requires valid, ordered ISO timestamps within 5 seconds of the parent-observed postflight interval. Disposable regression tests reject both accepted and rejected reports claiming checks years in the past or future. The tolerance is for minor wall-clock adjustments. This check is **not a signed timestamp, evidence of authenticity, or proof that background writers stopped**.

**Timing diagnostics:** Each parent-owned audit includes `timings.modelDurationMs`, `timings.postflightDurationMs`, and `timings.totalDurationMs` as observed wall-clock measurements. These help identify whether repeat verification becomes expensive in real projects. They are not token-cost estimates.

**Cost and side-effect tradeoff:** the same verification contract is run by the Stop Hook and again by the trusted parent after the session. These checks **must be safe to repeat**. The extra run can add latency and cost, especially for large suites. The parent verification is needed here because the sandboxed Hook cannot write to the protected directory. We will consider eliminating the duplicate run only if user feedback shows it is a bottleneck.

## Verified behavior

The parent-controlled launcher completed a real Claude Code `READY` session with a protected, parent-written `VERIFIED` audit record and independently captured check results on MSM2-1 (2026-10-19). A real negative run ended with `FAILED` and no accepted completion. The existing adversarial E2E suite separately demonstrated that the parent-supplied Hook blocks a failed contract, rejects direct writes to trusted contracts and Hook settings, and rejects a symlink write to the authoritative policy.

Run `npm test` and `npm run test:isolation` to validate CLI and macOS filesystem-write boundaries. The tests are **not** a comprehensive sandbox escape audit.

## Known risks and scope

- Broad file read and network permissions are enabled to support the macOS and Claude runtimes. These may permit **credential reading, network exfiltration or connections to local privileged services**. Do **not** place secrets or a high-trust remote-control API within reach of an untrusted agent.
- An agent that starts an unsandboxed instance or gains access to an external unsandboxed service can bypass this boundary. The process-group cleanup also does not terminate processes that escape into a separate process group. Only the trusted external Launcher invocation is in scope.
- Inherited user-level Claude settings are still loaded; the launcher excludes project/local setting sources and disables MCP/Chrome integration. Review your user settings before use.
- Any `--claude` binary, inherited environment variable, or verification command may introduce additional risk. Common credential and runtime-injection environment variables are stripped before launching the agent, but this is not comprehensive credential isolation. Authentication and permitted tool behavior vary across installations.
- The launcher uses macOS `sandbox-exec`, which is not a portable sandbox mechanism and is deprecated by Apple. It is only the **current reproducible development experiment**, not a long-term isolation architecture.
- `--dry-run` checks paths/configuration but does not validate the real model API call or guarantees about isolation.
- No agent-generated additions to baseline policy are supported yet; it is deliberately a fixed authoritative contract.

## Feedback needed

For a credential-free, pinned-revision third-party test, see [Independent macOS Tester Checklist](V02_INDEPENDENT_TESTER_CHECKLIST.md). External validation is required before a public v0.2 release.

Please try this on a disposable repository and report: macOS/Node/Claude versions, whether the launcher started, whether the expected Stop Hook fired, any permission-denied errors, and the outcome of deliberately failing the declared checks. Do not paste tokens or private project contents into issues.

GitHub: https://github.com/Krako-Labs/kora-agentgate/issues

## Installed-package validation — 2026-10-19

A fresh local npm tarball installed successfully outside the agent workspace. Both CLI binaries worked, including a real Claude Code run that returned READY and wrote VERIFIED evidence. With a project-local .claude/settings.json containing a synthetic Stop Hook, the launcher still ran the authoritative external Hook; the synthetic project Hook did not execute. This is a positive smoke test, not a comprehensive security audit.

## Evidence freshness and file-writing tool check

The earlier workspace Evidence freshness check has been replaced by parent-owned postflight audit records. The trusted Launcher now reruns the declared checks inside the sandbox, captures their results, and writes one record per session outside the agent workspace. A forged workspace `VERIFIED` file cannot override a failing postflight. An exit-zero mock model with a passing contract is accepted by the parent postflight even if it omits a Stop Hook, because the parent independently established the declared checks; a failing contract or a model exit error is rejected. A real isolated model invocation created the expected HELLO file and the independent evidence still recorded `VERIFIED`.

## Evidence Integrity validation — 2026-10-19

External feedback by MONSMITH identified that the older `.agentgate/evidence` directory was agent-writable.

The current branch now performs independent, sandbox-constrained **postflight verification** and writes the audit JSON from the parent process to a directory outside the agent's writable scope. The test suite checks:
- A forged `VERIFIED` report inside the workspace does not make a failing authoritative contract pass.
- A sandboxed process cannot overwrite a parent-owned audit record.
- A successful model response with a passing contract produces an independently verified record.
- A failed model response cannot become a successful completion even if the postflight checks pass.
- The audit directory cannot reside inside the agent-writable workspace.

**Limit:** parent-controlled verification is still scoped to the commands in the approved contract. Network escape, unsandboxed services, malicious test commands, and privileged host compromise require separate controls. These records are write-isolated within the documented sandbox, not cryptographically tamper-evident.
