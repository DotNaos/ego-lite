import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { install, resolvePolicy, LOCKED_CODE } from "./guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

const PROFILES = [
  { id: "Profile 2", isDefault: false, name: "Nero" },
  { id: "Profile 1", isDefault: true, name: "Oliver (Personal)" },
  { id: "Profile 3", isDefault: false, name: "Oliver (Work)" },
];
const POLICY = {
  default: "Profile 1",
  allowed: [
    { id: "Profile 1", name: "Oliver (Personal)" },
    { id: "Profile 2", name: "Nero" },
  ],
};

function fakeEgo() {
  const calls = [];
  const spaces = [
    { id: 1, name: "", ownership: "user", profileId: "Profile 1" },
    { id: 5, name: "work mail", ownership: "user", profileId: "Profile 3" },
  ];
  const ego = {
    async listProfiles() {
      return { profiles: PROFILES };
    },
    async listTaskSpaces() {
      return spaces;
    },
    async createTaskSpace(name, profileId) {
      calls.push(["createTaskSpace", name, profileId]);
      return { id: 9, name, ownership: "agent", profileId };
    },
    async useTaskSpace(id) {
      calls.push(["useTaskSpace", id]);
    },
    async claimTaskSpace(id) {
      calls.push(["claimTaskSpace", id]);
    },
    async deleteSpaces(ids) {
      calls.push(["deleteSpaces", ids]);
    },
    async createProfile() {
      calls.push(["createProfile"]);
    },
    async deleteProfile() {
      calls.push(["deleteProfile"]);
    },
  };
  return { target: { ego }, calls };
}

const locked = (error) => error.code === LOCKED_CODE;

test("resolvePolicy never allows a work-named profile, even if listed", () => {
  const { allowed } = resolvePolicy(PROFILES, {
    allowed: [...POLICY.allowed, { id: "Profile 3" }],
  });
  assert.deepEqual(
    allowed.map((p) => p.id),
    ["Profile 2", "Profile 1"],
  );
});

test("resolvePolicy without a policy file falls back to non-work profiles", () => {
  const { allowed, defaultProfile } = resolvePolicy(PROFILES, {});
  assert.deepEqual(
    allowed.map((p) => p.id),
    ["Profile 2", "Profile 1"],
  );
  assert.equal(defaultProfile.id, "Profile 1");
});

test("resolvePolicy requires id and name to match (renumbered profiles)", () => {
  const renumbered = [
    { id: "Profile 1", isDefault: true, name: "Client X" },
    { id: "Profile 2", isDefault: false, name: "Nero" },
  ];
  const { allowed } = resolvePolicy(renumbered, POLICY);
  assert.deepEqual(
    allowed.map((p) => p.id),
    ["Profile 2"],
  );
});

test("createTaskSpace without a profile uses the policy default, not the active one", async () => {
  const { target, calls } = fakeEgo();
  await install(target, { policy: POLICY });
  await target.ego.createTaskSpace("research");
  assert.deepEqual(calls.at(-1), ["createTaskSpace", "research", "Profile 1"]);
});

test("createTaskSpace with the work profile is refused before reaching ego lite", async () => {
  const { target, calls } = fakeEgo();
  await install(target, { policy: POLICY });
  await assert.rejects(
    () => target.ego.createTaskSpace("oauth app", "Profile 3"),
    locked,
  );
  assert.equal(calls.length, 0);
});

test("createTaskSpace with the agent profile is allowed", async () => {
  const { target, calls } = fakeEgo();
  await install(target, { policy: POLICY });
  await target.ego.createTaskSpace("nero task", "Profile 2");
  assert.deepEqual(calls.at(-1), ["createTaskSpace", "nero task", "Profile 2"]);
});

test("selecting, claiming or deleting a work space is refused", async () => {
  const { target, calls } = fakeEgo();
  await install(target, { policy: POLICY });
  await assert.rejects(() => target.ego.useTaskSpace(5), locked);
  await assert.rejects(() => target.ego.claimTaskSpace(5), locked);
  await assert.rejects(() => target.ego.deleteSpaces([5]), locked);
  await target.ego.useTaskSpace(1);
  assert.deepEqual(calls, [["useTaskSpace", 1]]);
});

test("work profile and its spaces are hidden from listings", async () => {
  const { target } = fakeEgo();
  await install(target, { policy: POLICY });
  const { profiles } = await target.ego.listProfiles();
  assert.deepEqual(
    profiles.map((p) => [p.id, p.isDefault]),
    [
      ["Profile 2", false],
      ["Profile 1", true],
    ],
  );
  const spaces = await target.ego.listTaskSpaces();
  assert.deepEqual(
    spaces.map((s) => s.id),
    [1],
  );
});

test("profile management is blocked", async () => {
  const { target, calls } = fakeEgo();
  await install(target, { policy: POLICY });
  await assert.rejects(() => target.ego.createProfile("x"), locked);
  await assert.rejects(() => target.ego.deleteProfile("Profile 3"), locked);
  assert.equal(calls.length, 0);
});

test("a script cannot unwrap the guard", async () => {
  const { target } = fakeEgo();
  await install(target, { policy: POLICY });
  const guarded = target.ego.createTaskSpace;
  assert.throws(() => {
    "use strict";
    Object.defineProperty(target.ego, "createTaskSpace", { value: () => {} });
  }, TypeError);
  assert.throws(() => {
    Object.defineProperty(target, "ego", { value: {} });
  }, TypeError);
  assert.equal(target.ego.createTaskSpace, guarded);
});

test("a broken policy file fails closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ego-guard-"));
  const policyPath = join(dir, "policy.json");
  writeFileSync(policyPath, "{ not json");
  const { target } = fakeEgo();
  await assert.rejects(() => install(target, { policyPath }), SyntaxError);
});

function wrapperFixture() {
  const dir = mkdtempSync(join(tmpdir(), "ego-guard-wrapper-"));
  const real = join(dir, "real-ego-browser");
  // The fake binary prints its argv and stdin so the test can see what the
  // wrapper passed on.
  writeFileSync(
    real,
    '#!/bin/bash\nprintf "ARGS:%s\\n" "$*"\nif [ "$*" = "nodejs" ]; then printf "STDIN:"; cat; fi\n',
  );
  chmodSync(real, 0o755);
  copyFileSync(join(HERE, "guard.mjs"), join(dir, "guard.mjs"));
  const env = {
    ...process.env,
    EGO_AGENT_GUARD_HOME: dir,
    EGO_AGENT_GUARD_REAL: real,
  };
  const run = (args, input = "") =>
    spawnSync("bash", [join(HERE, "ego-browser-guard.sh"), ...args], {
      env,
      input,
      encoding: "utf8",
    });
  return { dir, run };
}

test("wrapper prepends the guard to stdin scripts on the first line", () => {
  const { dir, run } = wrapperFixture();
  const result = run(["nodejs"], "const a = 1;\nconsole.log(a);\n");
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    new RegExp(
      `STDIN:await \\(await import\\("file://${dir}/guard.mjs"\\)\\)\\.install\\(globalThis\\);const a = 1;\\nconsole.log\\(a\\);`,
    ),
  );
});

test("wrapper prepends the guard to -e scripts and keeps global options", () => {
  const { run } = wrapperFixture();
  const result = run(["--ego-server-name=app-a", "nodejs", "-e", "1+1"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /ARGS:--ego-server-name=app-a nodejs -e await \(await import\(.*\)\)\.install\(globalThis\);1\+1/,
  );
});

test("wrapper refuses --sdk-path, profile import and unknown subcommands", () => {
  const { run } = wrapperFixture();
  for (const args of [
    ["--sdk-path=/tmp/x", "nodejs", "-e", "1"],
    ["import", "--browser", "chrome", "--profile", "Default"],
    ["nodejs", "script.js"],
    ["future-thing"],
  ]) {
    const result = run(args);
    assert.equal(result.status, 64, `${args.join(" ")}: ${result.stdout}`);
    assert.match(result.stderr, /work profile is locked/);
    assert.doesNotMatch(result.stdout, /ARGS:/);
  }
  assert.equal(run(["import", "list"]).status, 0);
  assert.equal(run(["--version"]).status, 0);
});

test("wrapper fails closed without the guard module", () => {
  const { dir, run } = wrapperFixture();
  execFileSync("rm", [join(dir, "guard.mjs")]);
  const result = run(["nodejs", "-e", "1"]);
  assert.equal(result.status, 64);
});
