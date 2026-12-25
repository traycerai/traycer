import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import type { SweepRow } from "../candidates";

export const TASKS: ReadonlySet<string> = new Set(["task"]);

/** A clean worktree whose pull request merged. */
export function entry(
  worktreePath: string,
  overrides: Partial<SweepRow["entry"]>,
): SweepRow["entry"] {
  return {
    worktreePath,
    repoLabel: "app",
    repoIdentifier: null,
    branch: "work",
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: null,
    owners: [
      { epicId: "task", ownerKind: "chat", ownerId: "chat", updatedAt: 1 },
    ],
    branchStatus: null,
    createdAt: null,
    prState: "merged",
    prNumber: 1,
    prUrl: null,
    mergedHeadShaMatches: true,
    submodules: [],
    atBaseCommit: false,
    resolvedAt: 1,
    ...overrides,
  };
}

export const holder: WorktreeBusyHolder = {
  ownerRef: { epicId: "task", ownerKind: "chat", ownerId: "chat" },
  holdKind: "chat-turn",
  activity: "working",
  label: "Bot",
};
