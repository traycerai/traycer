import { useMemo, type ReactNode } from "react";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { bindingEntryToFolderIntent } from "@/lib/worktree/binding-to-intent";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import type { LiveChatFolder } from "@/stores/chats/last-live-chat";
import {
  branchForSummary,
  workspaceRunBranchLabel,
  type WorkspaceRunItem,
} from "./workspace-run-item";
import { WorkspaceSummaryTrigger } from "./workspace-summary-trigger";

const LAST_KNOWN = "Last known";

/**
 * A chat's computer and folders as this app last had them, to read only. Its
 * rows name no host client, so opening them asks no host. `folders` is `null`
 * for a chat of a task that has none. `hostPicker` stands in the computer's
 * place for whoever may move the chat.
 */
export function LastKnownWorkspace(props: {
  readonly hostId: string;
  readonly folders: ReadonlyArray<LiveChatFolder> | null;
  readonly hostPicker: ReactNode;
}) {
  const { hostId, folders, hostPicker } = props;
  const hostLabel = useHostDirectoryEntry(hostId)?.label ?? null;
  const items = useMemo(() => folders?.map(lastKnownItem) ?? null, [folders]);
  return (
    <div
      data-layout-passive
      data-testid="last-known-workspace"
      className="flex w-full max-w-full min-w-0 flex-nowrap items-center gap-2 overflow-hidden text-ui-sm text-muted-foreground"
    >
      {hostPicker ??
        (hostLabel === null ? null : (
          <span className="min-w-0 max-w-[min(50cqw,50vw)] truncate px-1.5 py-1">
            {hostLabel}
          </span>
        ))}
      {items === null ? null : (
        <div className="min-w-0 flex-[0_1_auto] overflow-hidden">
          <WorkspaceSummaryTrigger
            items={items}
            readOnly
            readOnlyNote={LAST_KNOWN}
            bindingResolved
          />
        </div>
      )}
      <span className="shrink-0 text-ui-xs">{LAST_KNOWN}</span>
    </div>
  );
}

function lastKnownItem(folder: LiveChatFolder): WorkspaceRunItem {
  const { entry, summary } = folder;
  const currentIntent = bindingEntryToFolderIntent(
    entry,
    summary.repoIdentifier,
    entry.isPrimary,
  );
  const mode = entry.mode === "worktree" ? "worktree" : "local";
  return {
    key: entry.workspacePath,
    displayName: workspaceFolderName(entry.workspacePath),
    displayPath: entry.workspacePath,
    unresolved: false,
    metadataPending: false,
    missing: folder.missing,
    isGitRepo: summary.isGitRepo,
    mode,
    branchLabel: workspaceRunBranchLabel({
      mode,
      currentBranch: branchForSummary(summary),
      currentIntent,
      diskWorktrees: summary.worktrees.filter((worktree) => !worktree.isMain),
    }),
    summary,
    currentIntent,
    defaultNewBranchName: "",
    branchPrefixWarning: null,
    repoIdentifier: summary.repoIdentifier,
    isPrimary: entry.isPrimary,
    canChangePrimary: false,
    makePrimaryDisabled: true,
    makePrimaryDisabledReason: null,
    hostClient: null,
    modeDisabled: false,
    modeDisabledReason: null,
    removeDisabled: true,
    removeDisabledReason: null,
    removePending: false,
    onSelectMode: () => undefined,
    onEmit: () => undefined,
    onLocate: null,
    onMakePrimary: () => undefined,
    onRemove: null,
  };
}
