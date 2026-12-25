import { noOverlay, rowOf, type Entry, type WorktreeRow } from "../model";

export function entry(path: string, facts: Partial<Entry>): Entry {
  return {
    worktreePath: path,
    repoLabel: "sample/app",
    repoIdentifier: { owner: "sample", repo: "app" },
    branch: `branch-${path}`,
    uncommittedCount: 0,
    inUse: false,
    gitRemovable: true,
    scripts: null,
    owners: [],
    createdAt: 1_000,
    lastActivityAt: 1_000,
    branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: false },
    prState: "none",
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
    resolvedAt: 1_000,
    gitUnreadable: false,
    ...facts,
  };
}

/** A row whose own check has answered. */
export function checked(path: string, facts: Partial<Entry>): WorktreeRow {
  const base = entry(path, facts);
  return rowOf(base, { entry: base, errored: false, remembered: false });
}

/** A row whose checks ran out without an answer. */
export function unknown(path: string, facts: Partial<Entry>): WorktreeRow {
  return rowOf(entry(path, facts), { ...noOverlay, errored: true });
}
