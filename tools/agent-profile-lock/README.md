# Agent profile lock

Agents must never use Oli's work profile in ego lite. An agent once registered
an OAuth app under the company GitHub account because the work profile was the
active one. This folder makes that impossible for every agent entry point on a
machine, instead of relying on a docs rule.

## How it works

Both agent entry points run the same binary path, `~/.local/bin/ego-browser`:
the `ego-browser` CLI from the Skill, and Remote Space's Ego backend
(`REMOTE_SPACE_EGO_BROWSER_BINARY`). That path now points at a wrapper:

- `ego-browser-guard.sh` (installed as `~/.local/share/ego-agent-guard/ego-browser`)
  adds one `import` of `guard.mjs` to the start of every `ego-browser nodejs`
  script, on the script's first line so line numbers do not change. It refuses
  `--sdk-path`, `import` (copying browser profiles in, except `import list`) and
  unknown subcommands.
- `guard.mjs` wraps `globalThis.ego` before any agent code runs:
  - `createTaskSpace` without a profile gets the policy default (never the
    profile that happens to be active); a locked profile is refused with
    `EGO_PROFILE_LOCKED` before ego lite is called.
  - `useTaskSpace`, `claimTaskSpace` and `deleteSpaces` refuse spaces in a locked
    profile.
  - `listProfiles` and `listTaskSpaces` hide locked profiles and their spaces.
  - `createProfile` and `deleteProfile` are refused.
  - The wrapped methods and `globalThis.ego` are pinned (non-writable), so a script
    cannot swap the originals back.
- Policy: `~/.config/ego-agent-guard/policy.json` (template:
  `policy.example.json`). A profile is allowed only if its id **and** name are
  listed and its name does not match `blockedNamePattern`. Without a policy
  file, every profile whose name does not look like work is allowed. A broken
  policy file fails closed.
- ego lite rewrites `~/.local/bin/ego-browser` on updates. The launchd job
  `net.os-home.ego-agent-guard` watches `~/.local/bin` and `~/.local/share/ego`
  (plus every 5 minutes) and points the link back at the wrapper.

## Install, check, test

```bash
tools/agent-profile-lock/install.sh            # install or update
~/.local/share/ego-agent-guard/install.sh --status
node --test tools/agent-profile-lock/guard.test.mjs
```

Oli can still run the unwrapped binary by its full path,
`~/.local/share/ego/active_version_dir/Helpers/ego-browser`. Agents must not.

## Limits

The lock covers everything that goes through `ego-browser`. It does not stop
Oli from switching the visible window to the work profile by hand, and it
cannot stop a process that calls the unwrapped binary by its full path; the
Skill and the work-boundary Skill forbid that.
