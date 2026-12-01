// Agent profile lock for ego lite.
//
// The ego-browser wrapper (ego-browser-guard.sh) prepends one import of this
// module to every `ego-browser nodejs` script an agent runs. install() wraps
// the native profile and task-space methods on globalThis.ego so an agent can
// only ever create, select or claim task spaces in an allowed profile. The
// work profile is refused, and profile management is blocked.
//
// Fail closed: a missing or broken policy falls back to "every profile whose
// name does not look like work", and a profile is never allowed when its name
// matches the blocked pattern, even if its id is on the allowlist.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const GUARD_MARK = Symbol.for("egoAgentGuard.installed");
export const LOCKED_CODE = "EGO_PROFILE_LOCKED";
export const DEFAULT_BLOCKED_PATTERN =
  "work|arbeit|business|company|corporate|firma|employer|office";

export function defaultPolicyPath() {
  return join(homedir(), ".config", "ego-agent-guard", "policy.json");
}

/**
 * Read the policy file. Returns {} when it is missing; throws on a broken
 * file so a typo never silently widens access.
 */
export function readPolicy(path = defaultPolicyPath()) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw error;
  }
  const policy = JSON.parse(text);
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    throw new Error(`ego agent guard: ${path} must hold a JSON object`);
  }
  return policy;
}

export class ProfileLockedError extends Error {
  constructor(message) {
    super(
      `${message}\n` +
        "Agents may only use the private or agent ego lite profile; the work " +
        "profile is locked for agents. Do not retry with another profile id or " +
        "the unwrapped ego-browser binary. Ask Oli if the task really needs it.",
    );
    this.name = "ProfileLockedError";
    this.code = LOCKED_CODE;
    this.error_code = LOCKED_CODE;
  }
}

/**
 * Decide which of the browser's profiles agents may use.
 * @param {Array<{id:string,name:string,isDefault?:boolean}>} profiles
 * @param {object} policy
 * @returns {{allowed: Array, defaultProfile: object|undefined, isAllowedId: (id:string)=>boolean}}
 */
export function resolvePolicy(profiles, policy = {}) {
  const blocked = new RegExp(
    policy.blockedNamePattern || DEFAULT_BLOCKED_PATTERN,
    "i",
  );
  const notBlocked = profiles.filter(
    (profile) => !blocked.test(String(profile.name ?? "")),
  );
  let allowed = notBlocked;
  if (Array.isArray(policy.allowed)) {
    // Both id and name must match, so a re-numbered profile directory (for
    // example after a reset) never turns the work profile into an allowed id.
    allowed = notBlocked.filter((profile) =>
      policy.allowed.some(
        (entry) =>
          entry &&
          entry.id === profile.id &&
          (entry.name === undefined || entry.name === profile.name),
      ),
    );
  }
  const defaultProfile =
    allowed.find((profile) => profile.id === policy.default) ||
    allowed.find((profile) => profile.isDefault) ||
    allowed[0];
  const ids = new Set(allowed.map((profile) => profile.id));
  return {
    allowed,
    defaultProfile,
    isAllowedId: (id) => typeof id === "string" && ids.has(id),
  };
}

function profileList(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.profiles)) return result.profiles;
  throw new ProfileLockedError(
    "ego agent guard: listProfiles returned an unexpected shape",
  );
}

function spaceList(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.taskSpaces)) return result.taskSpaces;
  if (Array.isArray(result?.spaces)) return result.spaces;
  return undefined;
}

function withSpaces(result, spaces) {
  if (Array.isArray(result)) return spaces;
  if (Array.isArray(result?.taskSpaces))
    return { ...result, taskSpaces: spaces };
  if (Array.isArray(result?.spaces)) return { ...result, spaces };
  return result;
}

/**
 * Install the lock on target.ego. Safe to call twice.
 * @param {object} target usually globalThis
 * @param {{policy?: object, policyPath?: string}} [options]
 */
export async function install(target = globalThis, options = {}) {
  const ego = target?.ego;
  if (!ego || typeof ego !== "object") {
    throw new ProfileLockedError(
      "ego agent guard: globalThis.ego is missing, refusing to run unguarded",
    );
  }
  if (ego[GUARD_MARK]) return ego[GUARD_MARK];

  const policy = options.policy ?? readPolicy(options.policyPath);
  const native = {};
  for (const name of [
    "listProfiles",
    "listTaskSpaces",
    "createTaskSpace",
    "useTaskSpace",
    "claimTaskSpace",
    "deleteSpaces",
  ]) {
    if (typeof ego[name] === "function") native[name] = ego[name].bind(ego);
  }

  async function currentPolicy() {
    if (!native.listProfiles) {
      throw new ProfileLockedError(
        "ego agent guard: this ego lite build cannot list profiles",
      );
    }
    return resolvePolicy(profileList(await native.listProfiles()), policy);
  }

  async function assertSpaceAllowed(spaceId, op) {
    if (!native.listTaskSpaces) return;
    const spaces = spaceList(await native.listTaskSpaces()) || [];
    const space = spaces.find(
      (item) => item?.id === spaceId || item?.taskId === spaceId,
    );
    if (!space || space.profileId === undefined) return;
    const { isAllowedId } = await currentPolicy();
    if (!isAllowedId(space.profileId)) {
      throw new ProfileLockedError(
        `${op}: task space ${JSON.stringify(spaceId)} lives in the locked ` +
          `profile ${JSON.stringify(space.profileName ?? space.profileId)}.`,
      );
    }
  }

  const guarded = {
    async listProfiles(...args) {
      const result = await native.listProfiles(...args);
      const { allowed, defaultProfile } = resolvePolicy(
        profileList(result),
        policy,
      );
      const profiles = allowed.map((profile) => ({
        ...profile,
        isDefault: profile.id === defaultProfile?.id,
      }));
      return Array.isArray(result) ? profiles : { ...result, profiles };
    },
    async listTaskSpaces(...args) {
      const result = await native.listTaskSpaces(...args);
      const spaces = spaceList(result);
      if (!spaces) return result;
      const { isAllowedId } = await currentPolicy();
      return withSpaces(
        result,
        spaces.filter(
          (space) =>
            space?.profileId === undefined || isAllowedId(space.profileId),
        ),
      );
    },
    async createTaskSpace(name, profileId, ...rest) {
      const { defaultProfile, isAllowedId } = await currentPolicy();
      if (profileId === undefined) {
        if (!defaultProfile) {
          throw new ProfileLockedError(
            "createTaskSpace: no allowed ego lite profile exists",
          );
        }
        profileId = defaultProfile.id;
      } else if (!isAllowedId(profileId)) {
        throw new ProfileLockedError(
          `createTaskSpace: profile ${JSON.stringify(profileId)} is locked for agents.`,
        );
      }
      const created = await native.createTaskSpace(name, profileId, ...rest);
      if (created?.profileId !== undefined && !isAllowedId(created.profileId)) {
        throw new ProfileLockedError(
          `createTaskSpace: ego lite created the space in the locked profile ` +
            `${JSON.stringify(created.profileName ?? created.profileId)}; stop and tell Oli.`,
        );
      }
      return created;
    },
    async useTaskSpace(spaceId, ...rest) {
      await assertSpaceAllowed(spaceId, "useTaskSpace");
      return native.useTaskSpace(spaceId, ...rest);
    },
    async claimTaskSpace(spaceId, ...rest) {
      await assertSpaceAllowed(spaceId, "claimTaskSpace");
      return native.claimTaskSpace(spaceId, ...rest);
    },
    async deleteSpaces(...args) {
      for (const id of args.flat(2)) {
        if (typeof id === "number" || typeof id === "string") {
          await assertSpaceAllowed(id, "deleteSpaces");
        }
      }
      return native.deleteSpaces(...args);
    },
    async createProfile() {
      throw new ProfileLockedError(
        "createProfile: agents may not manage ego lite profiles.",
      );
    },
    async deleteProfile() {
      throw new ProfileLockedError(
        "deleteProfile: agents may not manage ego lite profiles.",
      );
    },
  };

  for (const [name, fn] of Object.entries(guarded)) {
    if (typeof ego[name] !== "function") continue;
    Object.defineProperty(ego, name, {
      value: fn,
      writable: false,
      configurable: false,
      enumerable: true,
    });
  }

  const state = Object.freeze({ policy });
  Object.defineProperty(ego, GUARD_MARK, { value: state });
  // Pin the guarded object so a script cannot swap globalThis.ego back.
  const descriptor = Object.getOwnPropertyDescriptor(target, "ego");
  if (!descriptor || descriptor.configurable) {
    Object.defineProperty(target, "ego", {
      value: ego,
      writable: false,
      configurable: false,
      enumerable: descriptor?.enumerable ?? true,
    });
  }
  return state;
}
