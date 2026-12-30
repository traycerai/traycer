import type { TaskDeleteWorktreeCandidate } from "@/hooks/epic/use-task-delete-worktree-candidates-query";

/** What removing a worktree could lose, as far as the computer could tell. */
export type DeleteWorktreeGroupKind =
  | "clean"
  | "uncommitted"
  | "local-commits"
  | "unchecked";

export interface DeleteWorktreeGroup {
  readonly kind: DeleteWorktreeGroupKind;
  readonly label: string;
  readonly candidates: readonly TaskDeleteWorktreeCandidate[];
}

/** Up to this many worktrees are listed one by one; more are grouped. */
const MAX_LISTED_WORKTREES = 8;

const GROUP_LABELS: Readonly<Record<DeleteWorktreeGroupKind, string>> = {
  clean: "with no uncommitted changes",
  uncommitted: "with uncommitted changes",
  "local-commits": "with commits that exist only here",
  unchecked: "that couldn't be checked",
};

const GROUP_ORDER: readonly DeleteWorktreeGroupKind[] = [
  "clean",
  "uncommitted",
  "local-commits",
  "unchecked",
];

function groupKind(
  candidate: TaskDeleteWorktreeCandidate,
): DeleteWorktreeGroupKind {
  if (candidate.uncommittedCount > 0) return "uncommitted";
  // Proven before the branch position is read: a branch merged by squash still
  // counts commits its default branch never saw under those ids.
  if (candidate.provenRemovable) return "clean";
  const status = candidate.branchStatus;
  if (status === null) return "unchecked";
  if (status.mergedIntoDefault || status.ahead === 0) return "clean";
  return status.ahead === null ? "unchecked" : "local-commits";
}

/** Null when there are few enough to list one by one. */
export function groupDeleteWorktrees(
  candidates: readonly TaskDeleteWorktreeCandidate[],
): readonly DeleteWorktreeGroup[] | null {
  if (candidates.length <= MAX_LISTED_WORKTREES) return null;
  const byKind = new Map<
    DeleteWorktreeGroupKind,
    TaskDeleteWorktreeCandidate[]
  >();
  for (const candidate of candidates) {
    const kind = groupKind(candidate);
    const group = byKind.get(kind);
    if (group === undefined) byKind.set(kind, [candidate]);
    else group.push(candidate);
  }
  return GROUP_ORDER.flatMap((kind) => {
    const group = byKind.get(kind);
    return group === undefined
      ? []
      : [
          {
            kind,
            label: `${group.length} ${GROUP_LABELS[kind]}`,
            candidates: group,
          },
        ];
  });
}
