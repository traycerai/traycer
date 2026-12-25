import {
  classifyWorktreeTier,
  provenRemovable,
} from "@traycer-clients/shared/worktree/classify-worktree";
import {
  branchLabel,
  isChecking,
  plural,
  type Entry,
  type WorktreeRow,
} from "./model";

export interface Consent {
  readonly title: string;
  readonly message: string;
  readonly action: string;
}

/** What deleting one worktree costs. */
export function consentFor({ entry, clearance }: WorktreeRow): Consent {
  const branch = branchLabel(entry);
  const { uncommittedCount: dirty, worktreePath: path, branchStatus } = entry;
  const unverified = clearance === "unknown" || entry.gitUnreadable;
  if (dirty > 0) {
    const changes = plural(dirty, "uncommitted change");
    return {
      title: `Discard ${changes}?`,
      message: `${branch} has ${changes} that will be permanently lost. ${
        unverified
          ? "Its branch and activity status also could not be verified, so Traycer cannot confirm the rest of this worktree is safe to remove either. "
          : ""
      }Traycer runs the repo's teardown script, then force-removes ${path}.`,
      action: "Delete and discard",
    };
  }
  if (unverified)
    return {
      title: "Delete worktree with unknown status?",
      message: `${branch}'s branch and activity status could not be verified, so Traycer cannot confirm this worktree is safe to remove or free of unpushed work. Traycer runs the repo's teardown script, then removes ${path}.`,
      action: "Delete anyway",
    };
  const unlanded =
    branchStatus !== null &&
    !branchStatus.mergedIntoDefault &&
    !provenRemovable(entry);
  if (unlanded && branchStatus.ahead === null)
    return {
      title: "Delete worktree with unpushed local commits?",
      message: `${branch} has local-only commits not on the default branch and was never pushed. Removing the worktree keeps the branch ref, so the commits survive on the branch — but this computer is their only copy. Traycer runs the repo's teardown script, then removes ${path}.`,
      action: "Delete worktree",
    };
  if (unlanded && branchStatus.ahead !== null && branchStatus.ahead > 0)
    return {
      title: `Delete worktree with ${plural(branchStatus.ahead, "unpushed commit")}?`,
      message: `${branch} has ${plural(branchStatus.ahead, "commit")} not on the default branch. Removing the worktree keeps the branch ref, but that work exists only here. Traycer runs the repo's teardown script, then removes ${path}.`,
      action: "Delete worktree",
    };
  return {
    title: "Delete worktree?",
    message: `Traycer runs the repo's teardown script, then removes ${branch} (${path}).`,
    action: "Delete worktree",
  };
}

/** Riskier signs win, so work that would be lost is never counted as clean. */
type DeleteClass =
  | "in-use"
  | "merged"
  | "at-base"
  | "clean"
  | "unverified"
  | "unmerged"
  | "detached"
  | "orphaned"
  | "unreadable"
  | "dirty";

const classLabels: Readonly<Record<DeleteClass, string>> = {
  "in-use": "in use",
  merged: "merged",
  "at-base": "at base commit",
  clean: "clean (no local-only commits)",
  unverified: "unreferenced (branch status unverified)",
  unmerged: "unmerged (local-only commits)",
  detached: "detached HEAD",
  orphaned: "orphaned",
  unreadable: "unreadable (git can't read the worktree)",
  dirty: "dirty",
};

const safestFirst: readonly DeleteClass[] = [
  "merged",
  "at-base",
  "clean",
  "unverified",
  "unmerged",
  "detached",
  "orphaned",
  "unreadable",
  "dirty",
  "in-use",
];

const riskiestFirst: readonly DeleteClass[] = [
  "in-use",
  "dirty",
  "unreadable",
  "unmerged",
  "detached",
  "orphaned",
  "unverified",
  "clean",
  "at-base",
  "merged",
];

export function deleteClass(entry: Entry): DeleteClass {
  const tier = classifyWorktreeTier(entry);
  switch (tier) {
    case "in-use":
    case "merged":
    case "orphaned":
      return tier;
    case "at-base-commit":
      return "at-base";
    case "unreferenced":
      return "clean";
    case "review":
      break;
  }
  if (entry.gitUnreadable) return "unreadable";
  if (entry.uncommittedCount > 0) return "dirty";
  if (entry.branch === null) return "detached";
  if (entry.branchStatus === null) return "unverified";
  return entry.branchStatus.ahead === 0 ? "clean" : "unmerged";
}

function countClasses(
  rows: readonly WorktreeRow[],
  order: readonly DeleteClass[],
): string {
  const classes = rows.map((row) => deleteClass(row.entry));
  return order
    .flatMap((kind) => {
      const count = classes.filter((other) => other === kind).length;
      return count === 0 ? [] : [`${count} ${classLabels[kind]}`];
    })
    .join(", ");
}

export interface BulkConsent {
  readonly title: string;
  readonly message: string;
  readonly action: string;
  /** What is lost, or can't be shown to be safe. */
  readonly warnings: readonly string[];
  readonly caveat: string | null;
  readonly left: string | null;
  readonly paths: readonly string[];
}

const keepFirst = "Commit, stash, or push anything you want to keep first.";

export function consentForAll(
  targets: readonly WorktreeRow[],
  visible: readonly WorktreeRow[],
): BulkConsent {
  const chosen = new Set(targets.map((row) => row.path));
  const left = visible.filter((row) => !chosen.has(row.path));
  const dirty = targets.filter((row) => row.entry.uncommittedCount > 0);
  const changes = dirty.reduce(
    (total, row) => total + row.entry.uncommittedCount,
    0,
  );
  const unknown = targets.filter(
    (row) =>
      row.check === "unknown" ||
      row.check === "unavailable" ||
      row.entry.gitUnreadable,
  );
  return {
    title: `Delete ${plural(targets.length, "worktree")}?`,
    message: `Deleting ${countClasses(targets, safestFirst)}. Traycer runs each repo's teardown script, then removes the worktree.`,
    action:
      dirty.length > 0
        ? "Delete and discard"
        : targets.length === 1
          ? "Delete worktree"
          : "Delete worktrees",
    warnings: [
      ...(dirty.length > 0
        ? [
            `Uncommitted changes in ${plural(dirty.length, "worktree")} (${plural(changes, "change")}) will be permanently lost.`,
          ]
        : []),
      ...(unknown.length > 0
        ? [
            `Activity status for ${plural(unknown.length, "worktree")} could not be checked. Traycer cannot confirm those are safe to remove or free of unpushed work. ${keepFirst}`,
          ]
        : []),
    ],
    caveat: targets.some((row) => deleteClass(row.entry) === "unverified")
      ? `For the worktrees with unverified branch status: branch status was unavailable, the branch refs are expected to remain, and unpushed work is not proven. ${keepFirst}`
      : null,
    left:
      left.length === 0
        ? null
        : `${left.length} not selected: ${countClasses(left, riskiestFirst)}`,
    paths: targets.map((row) => row.path),
  };
}

/** Said when rows stop qualifying between being picked and being confirmed. */
export function droppedMessage(dropped: readonly WorktreeRow[]): string {
  const checking = dropped.filter(isChecking);
  const others = dropped.filter((row) => !isChecking(row));
  const reasons = [
    ...(checking.length > 0
      ? [`${checking.length} still checking status`]
      : []),
    ...(others.length > 0 ? [countClasses(others, riskiestFirst)] : []),
  ].join(", ");
  return `${plural(dropped.length, "worktree")} became ineligible and ${dropped.length === 1 ? "was" : "were"} skipped: ${reasons}.`;
}
