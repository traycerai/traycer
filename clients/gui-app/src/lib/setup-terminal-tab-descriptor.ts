import type { WorktreeBindingEntry } from "@traycer/protocol/host/worktree-schemas";

/**
 * Canvas-tab descriptor fields for a worktree SETUP terminal, used by the
 * tab-register driver that auto-opens it.
 */

export function setupTerminalCwd(entry: WorktreeBindingEntry): string {
  if (entry.mode === "worktree" && entry.worktreePath !== null) {
    return entry.worktreePath;
  }
  return entry.workspacePath;
}

export function setupTerminalTitle(entry: WorktreeBindingEntry): string {
  return `Setup: ${labelForWorkspace(entry.workspacePath)} ${entry.branch}`;
}

function labelForWorkspace(workspacePath: string): string {
  const trimmed = workspacePath.replace(/[\\/]+$/u, "");
  const segments = trimmed.split(/[\\/]/u);
  const last = segments.at(-1);
  return last !== undefined && last.length > 0 ? last : workspacePath;
}
