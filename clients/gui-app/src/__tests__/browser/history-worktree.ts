import type { WorktreeHostEntryV16 } from "@traycer/protocol/host/worktree-schemas";

const NOW = Date.now();

/**
 * The one worktree of a task on a History test page. By `index`, in turn:
 * nothing to lose, uncommitted files, commits only here, not checked.
 */
export function historyWorktree(
  task: {
    readonly epicId: string;
    readonly title: string;
    readonly repo: string;
  },
  index: number,
): WorktreeHostEntryV16 {
  const slug = task.title.toLowerCase().replaceAll(" ", "-");
  const branchStatuses = [
    { ahead: 0, behind: 0, mergedIntoDefault: true },
    { ahead: 0, behind: 0, mergedIntoDefault: true },
    { ahead: 3, behind: 1, mergedIntoDefault: false },
    null,
  ];
  return {
    worktreePath: `/Users/sample/.traycer/worktrees/${slug}`,
    repoLabel: `traycerai/${task.repo}`,
    repoIdentifier: { owner: "traycerai", repo: task.repo },
    branch: slug,
    inUse: false,
    uncommittedCount: index % 4 === 1 ? index + 1 : 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: NOW,
    owners: [
      {
        epicId: task.epicId,
        ownerKind: "chat",
        ownerId: `fixture-owner-${index}`,
        updatedAt: NOW,
      },
    ],
    branchStatus: branchStatuses[index % 4],
    createdAt: NOW,
    prState: null,
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
    resolvedAt: NOW,
    presence: "present",
    gitUnreadable: false,
  };
}
