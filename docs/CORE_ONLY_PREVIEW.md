# AgentGate Core — local package preview

**A coding agent says DONE. AgentGate runs your declared checks before you accept that claim.**

This is the README bundled with a **locally generated, non-publishable core-only test package**. It is not a published release, security sandbox, or independent audit.

## Contents

- [Install and try](#install-and-try) — use the local package from a disposable project
- [Use on your project](#use-on-your-project) — declare a real test and save its result
- [Interpret results](#interpret-results) — understand pass, fail, and uncertainty
- [Security and release status](#security-and-release-status) — know the limits

## Install and try

Maintainers produce the local preview with `npm run test:core`; that command creates, installs, tests, then deletes a disposable package. Its consumer test also runs a real project-defined `npm test` before and after breaking and repairing a small implementation. It checks fresh `VERIFIED` → `FAILED` → `VERIFIED` evidence, unique run IDs, and a blocking Claude Stop hook on failure. This is one local fixture, not evidence of adoption or protection against altered tests. It does **not** publish or leave an approved distribution artifact. Do not assume `npm install kora-agentgate` contains this local version.

To build from an authorized, immutable future revision, use a reviewed packaging process and record the exact SHA-256 of the *tested* tarball. A version string or Git baseline SHA is not sufficient identity for uncommitted code.

The package includes `agentgate`, Node.js 20+ is required, and no API key is needed.

## Use on your project

Create `.agentgate.json` in your project:

```json
{
  "checks": [
    { "name": "tests", "argv": ["npm", "test"], "timeoutMs": 30000 }
  ]
}
```

Run `npm test` independently first. Then invoke the installed CLI:

```sh
./node_modules/.bin/agentgate verify --contract .agentgate.json --evidence evidence/latest.json
```

For Claude Code Stop hooks, use the same command with `--claude-hook`. A failed or unknown result returns a JSON `block` decision. The hook runs with your normal user permissions; do not execute untrusted contracts.

## Interpret results

`VERIFIED` means **the declared commands exited successfully when checked**. `FAILED` means a declared check failed. `UNKNOWN` means a check or evidence write could not be completed reliably. Never treat an older saved `VERIFIED` file as a new success; confirm its run `id` matches the live result.

## Security and release status

**Local core-only candidate: NOT READY FOR PUBLIC RELEASE.** The test package is deliberately marked `private:true` to prevent publishing this generated preview by mistake. It excludes the experimental `agentgate-protected` CLI and protected runtime. It does not provide process containment, trusted test-code integrity, or workspace isolation. Agent-writable tests can be weakened. Independent acceptance checks should be outside the agent-writable workspace. Broader macOS security testing and separate external reviewer validation are required before publication, and publication requires explicit authorization.

A separate Core-only independent macOS reviewer checklist is drafted in the maintainer source tree but **not yet published or usable as a release gate**. Do not assume it is available on public `main` or bundled with this temporary package. The local test package contains no external-review evidence.

[Source and full limitations](https://github.com/Krako-Labs/kora-agentgate)
