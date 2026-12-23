import type { QueryClient } from "@tanstack/react-query";
import type { WorktreeWorkspaceSummaryV15 } from "@traycer/protocol/host/worktree-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";

/** A resolved git folder on `main`, with a commit to fork a worktree from. */
export function gitFolderSummary(
  workspacePath: string,
): WorktreeWorkspaceSummaryV15 {
  return {
    workspacePath,
    isGitRepo: true,
    repoIdentifier: { owner: "acme", repo: "app" },
    mainBranch: "main",
    worktrees: [
      {
        worktreePath: workspacePath,
        branch: "main",
        head: null,
        isMain: true,
        isLocked: false,
      },
    ],
    scripts: null,
    repoBranchPrefix: { status: "absent" },
    resolvedAt: 1,
    presence: "present",
  };
}

/** A resolved folder that is not a git repository. */
export function plainFolderSummary(
  workspacePath: string,
): WorktreeWorkspaceSummaryV15 {
  return {
    ...gitFolderSummary(workspacePath),
    isGitRepo: false,
    repoIdentifier: null,
    mainBranch: null,
    worktrees: [],
  };
}

/**
 * `hostId`'s `worktree.listByWorkspacePaths` answer for a workspace holding
 * the summaries' folders, in that order.
 */
export function answerFolderSummaries(
  queryClient: QueryClient,
  hostId: string,
  summaries: ReadonlyArray<WorktreeWorkspaceSummaryV15>,
): void {
  queryClient.setQueryData(
    hostQueryKeys.method<HostRpcRegistry, "worktree.listByWorkspacePaths">(
      hostId,
      "worktree.listByWorkspacePaths",
      {
        workspacePaths: summaries.map((summary) => summary.workspacePath),
        scriptRefs: [],
        forceRefresh: false,
      },
    ),
    { workspaces: summaries },
  );
}
