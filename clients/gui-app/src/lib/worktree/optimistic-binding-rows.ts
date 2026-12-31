import type { TaskRepoIdentifier } from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host/worktree-schemas";

/**
 * Minimal binding rows from the picked folders for the optimistic chip. Git
 * details are unknown here and are filled in by the host's
 * `worktree.listBindingsForEpic` response, which supersedes this seed.
 */
export function buildOptimisticWorkspaceBindingRows(
  workspaceFolders: ReadonlyArray<string>,
  workspaceFolderInfoByPath: Readonly<
    Record<string, { readonly repoIdentifier: TaskRepoIdentifier | null }>
  >,
  hostId: string | null,
): WorktreeBindingSelectorRowV12[] {
  if (hostId === null) return [];
  let addedRowCount = 0;
  return workspaceFolders.flatMap((workspacePath) => {
    if (!Object.hasOwn(workspaceFolderInfoByPath, workspacePath)) {
      return [];
    }
    const repoIdentifier =
      workspaceFolderInfoByPath[workspacePath].repoIdentifier;
    const isPrimary = addedRowCount === 0;
    addedRowCount += 1;
    return [
      {
        hostId,
        runningDir: workspacePath,
        workspacePath,
        worktreePath: null,
        mode: "local",
        isGitRepo: repoIdentifier !== null,
        repoIdentifier,
        branch: null,
        isPrimary,
        isImported: false,
        setupState: "not_required",
        disabledReason: null,
        sources: [],
        // The seed's git facts are a client-side guess (cloud association ≠
        // a git probe). A folder we could not associate to a repo is
        // git-unverified, so it renders as "checking" until the host's real
        // listing supersedes this seed; an associated (git) folder is shown
        // as-is.
        isGitResolvePending: repoIdentifier === null,
      },
    ];
  });
}
