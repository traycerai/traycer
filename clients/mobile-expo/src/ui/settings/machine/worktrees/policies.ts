import type { ConfigWorktreesResponse } from "@traycer/protocol/host/config/schemas";
import type { WorktreeAutoCleanupPolicyState } from "@traycer/protocol/host/worktree-auto-cleanup-schemas";
import { rpc, type Remote } from "../../controls";
import { Cell } from "../cell";
import { samplePolicy } from "./sample";

/** One computer's rules about worktrees, shared by the pages that show them. */
interface Policies {
  readonly cleanup: Cell<WorktreeAutoCleanupPolicyState>;
  readonly agents: Cell<ConfigWorktreesResponse>;
}

const sample: Policies = {
  cleanup: new Cell<WorktreeAutoCleanupPolicyState>(
    () => Promise.resolve(samplePolicy),
    null,
  ),
  agents: new Cell<ConfigWorktreesResponse>(
    () => Promise.resolve({ agentCreate: "allow", recoverMissing: true }),
    null,
  ),
};

const held = new WeakMap<Remote, Policies>();

export function policiesOf(remote: Remote | null): Policies {
  if (remote === null) return sample;
  const known = held.get(remote);
  if (known !== undefined) return known;
  const opened: Policies = {
    cleanup: new Cell<WorktreeAutoCleanupPolicyState>(
      () => rpc(remote, "worktree.getAutoCleanupPolicy", {}),
      null,
    ),
    agents: new Cell<ConfigWorktreesResponse>(
      () => rpc(remote, "config.worktrees.get", {}),
      null,
    ),
  };
  held.set(remote, opened);
  return opened;
}

export type CleanupChange = Partial<
  Pick<WorktreeAutoCleanupPolicyState, "enabled" | "inactivityDays" | "scope">
>;

/**
 * Saves over the policy the person was looking at. `changed` means someone
 * else saved first: the newer policy is read and nothing is written.
 */
export async function saveCleanup(
  remote: Remote | null,
  seen: WorktreeAutoCleanupPolicyState,
  change: CleanupChange,
): Promise<"saved" | "changed" | "failed"> {
  const { cleanup } = policiesOf(remote);
  const next = {
    enabled: seen.enabled,
    inactivityDays: seen.inactivityDays,
    scope: seen.scope,
    ...change,
  };
  if (remote === null) {
    cleanup.set(() => ({ ...seen, ...next }));
    return "saved";
  }
  try {
    const saved = await rpc(remote, "worktree.setAutoCleanupPolicy", {
      ...next,
      expectedRevision: seen.revision,
    });
    cleanup.set(() => saved);
    return "saved";
  } catch (error) {
    await cleanup.reread();
    return error instanceof Error &&
      "code" in error &&
      error.code === "AUTO_CLEANUP_POLICY_REVISION_CONFLICT"
      ? "changed"
      : "failed";
  }
}

export async function saveAgents(
  remote: Remote | null,
  change: Partial<ConfigWorktreesResponse>,
): Promise<boolean> {
  const { agents } = policiesOf(remote);
  if (remote === null) {
    const now = await agents.value();
    agents.set(() => ({ ...now, ...change }));
    return true;
  }
  try {
    const saved = await rpc(remote, "config.worktrees.set", {
      agentCreate: change.agentCreate ?? null,
      recoverMissing: change.recoverMissing ?? null,
    });
    agents.set(() => saved);
    return true;
  } catch {
    await agents.reread();
    return false;
  }
}

/** Whether a computer answers `method`, at `minor` or later. */
export function answers(
  remote: Remote | null,
  method: Parameters<Remote["unaryVersion"]>[0],
  minor: number,
): boolean {
  if (remote === null) return true;
  const version = remote.unaryVersion(method);
  return version !== null && (version.major > 1 || version.minor >= minor);
}
