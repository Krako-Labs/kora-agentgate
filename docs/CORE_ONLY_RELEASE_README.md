# AgentGate Core

**A coding agent says DONE. Run your own checks before you accept the claim.**

AgentGate Core is a Node.js command-line tool. It runs the commands you declare and saves their results as JSON. It can also block a Claude Code Stop hook when a check fails or cannot run. It needs no API key or running service.

**Distribution:** This README is for a future **approved Core-only package**, not evidence that such a package is available. Use an artifact only when the maintainer has announced its exact download location and SHA-256. Do not install the older combined v0.2 preview branch as a substitute.

## Contents

- [Install the approved package](#install-the-approved-package) — verify the file before adding it to your project
- [Verify your project](#verify-your-project) — define a real check and save its result
- [Use a Claude Code Stop hook](#use-a-claude-code-stop-hook) — block completion when checks do not pass
- [Read the result](#read-the-result) — understand VERIFIED, FAILED, and UNKNOWN
- [Know the limits](#know-the-limits) — avoid treating a passing test as a security guarantee

<br />

## Install the approved package

**Requirements:** Node.js 20+ and a project with `package.json`. Run `npm init -y` first if the project is new.

Get the exact Core-only `.tgz` file and published SHA-256 from the maintainer's approved announcement. Check the file's SHA-256 before installation:

```sh
ARTIFACT_PATH=/absolute/path/to/approved-agentgate-core.tgz
EXPECTED_SHA256=REPLACE_WITH_OFFICIALLY_PUBLISHED_64_CHARACTER_SHA256

if printf '%s\n' "$EXPECTED_SHA256" | grep -Eq '^[0-9a-f]{64}$' \
    && test -f "$ARTIFACT_PATH" \
    && test "$(shasum -a 256 "$ARTIFACT_PATH" | awk '{print $1}')" = "$EXPECTED_SHA256"; then
  npm install --save-dev --ignore-scripts "$ARTIFACT_PATH" &&
    ./node_modules/.bin/agentgate --help
else
  printf '%s\n' 'AgentGate: missing or mismatched official SHA-256; installation blocked.' >&2
  false
fi
```

Replace both placeholders with the official artifact path and its published SHA-256. This command **does not install** if the checksum is missing, malformed, or different. It also disables npm package lifecycle scripts during installation. The Core-only CLI does not need install scripts. This reduces automatic code execution during installation; it does not make a compromised package safe to run. The path and checksum above are examples, not an available download.

The Core-only package provides the `agentgate` executable. It does **not** include `agentgate-protected`, a sandbox, or the maintainer's source test scripts.

<br />

## Verify your project

First, run `npm test` directly and confirm that it really tests your project. Then create `.agentgate.json` in the project root:

```json
{
  "checks": [
    { "name": "project-tests", "argv": ["npm", "test"], "timeoutMs": 30000 }
  ]
}
```

Run AgentGate from that project directory:

```sh
./node_modules/.bin/agentgate verify --contract .agentgate.json --evidence evidence/latest.json
```

Choose checks whose results matter. AgentGate executes the commands you give it with your current user permissions. Do not run untrusted contracts. Command output can be stored in the evidence file, so keep it private if it contains sensitive data.

<br />

## Use a Claude Code Stop hook

The optional `--claude-hook` flag returns JSON for a Claude Code Stop hook. Add a **project-specific absolute path** to the installed CLI in your Claude Code hook settings. Do not copy paths from another machine.

```sh
./node_modules/.bin/agentgate verify --contract .agentgate.json --evidence evidence/latest.json --claude-hook
```

Passing checks return `{}`. A failed or uncertain run returns a JSON `decision:"block"`. AgentGate does not repair failing tests or guarantee that a blocked agent will fix the problem. Keep your test contract independent of untrusted agent edits whenever possible.

<br />

## Read the result

| Status | Meaning | Normal CLI exit code |
| --- | --- | --- |
| `VERIFIED` | Every declared command completed successfully | `0` |
| `FAILED` | At least one declared check failed, with no uncertain results | `1` |
| `UNKNOWN` | A check or evidence write could not complete reliably | `2` |

When a check times out, is interrupted, or cannot start, accept `UNKNOWN` rather than a stale `VERIFIED`. A previous evidence file may remain if a new write fails. Compare the current CLI JSON and exit code with the saved evidence's run `id` and status. **A successful command is not proof that the underlying test is strong or unchanged.**

<br />

## Know the limits

AgentGate Core is **not a security sandbox**. It does not provide process containment, network isolation, independent test-code integrity, or authenticated audit records. An agent with write access can weaken a project-local test. Detached processes may continue to modify files after a command exits. Running checks with your normal permissions is not isolation.

The Core-only CLI and experimental macOS Protected Launcher have separate scopes and release requirements. A local passing test or checksum match does not replace an independent macOS review, and a published artifact still needs an explicit release decision.

[Project source and public release status](https://github.com/Krako-Labs/kora-agentgate)
