import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";

export function historyWorktree(epicId: string): WorktreeHostEntryV12 {
  return {
    worktreePath: "/worktrees/app/feature-history",
    repoLabel: "acme/app",
    repoIdentifier: { owner: "acme", repo: "app" },
    branch: "feature/history",
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: null,
    owners: [
      {
        epicId,
        ownerKind: "chat",
        ownerId: "chat-1",
        updatedAt: 1,
      },
    ],
    branchStatus: { ahead: 1, behind: 0, mergedIntoDefault: false },
    createdAt: null,
    prState: "open",
    prNumber: 84,
    prUrl: "https://github.com/acme/app/pull/84",
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
  };
}
