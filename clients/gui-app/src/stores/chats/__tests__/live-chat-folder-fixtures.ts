import type {
  WorktreeBindingEntry,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import type { LiveChatFolder } from "@/stores/chats/last-live-chat";

/** A bound folder of a live chat, on its own local checkout on `main`. */
export function liveChatFolder(workspacePath: string): LiveChatFolder {
  const entry: WorktreeBindingEntry = {
    workspacePath,
    mode: "local",
    repoIdentifier: null,
    worktreePath: null,
    branch: "main",
    isPrimary: true,
    isImported: false,
    setupState: "not_required",
    setupTerminalSessionId: null,
    setupExitCode: null,
    setupFailedAt: null,
    createdAt: 0,
    ownedSubmodules: [],
  };
  const summary: WorktreeWorkspaceSummaryV15 = {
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
  return { entry, summary, missing: false };
}
