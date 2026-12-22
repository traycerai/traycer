import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  WorktreeBindingWorkspaceMode,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import { CHAT_FORK_NEEDS_UPDATE_WORD } from "@/components/chat/chat-fork-target";
import { ActiveHostWorkspaceControls } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { mentionRootsFromWorktreeIntent } from "@/hooks/composer/use-workspace-mention-roots";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import { useOlderTraycerHostIds } from "@/lib/bots-in-tasks/older-computer";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { effectiveWorktreeIntent } from "@/lib/worktree/effective-worktree-intent";
import { buildForkWorkspaceSeed } from "@/lib/worktree/fork-workspace-seed";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import {
  moveChatDraftToHost,
  saveChatDraftFolders,
  type ChatDraft,
  type ChatDraftFolders,
} from "@/stores/task-bots/chat-draft-store";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

/** What the picker holds until the task's folders on this computer are read. */
const UNREAD_FOLDERS: ChatDraftFolders = {
  workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
  intent: null,
};

export interface DraftBotWorkspace {
  /** Whether what Send would use is known: the task's folders, or a choice. */
  readonly ready: boolean;
  readonly intent: WorktreeIntent | null;
  readonly workspaceMode: WorktreeBindingWorkspaceMode;
  readonly roots: ReadonlyArray<string>;
  /** Saves the folders as they stand, for a save that failed. */
  readonly saveFolders: () => Promise<void>;
  readonly controls: ReactNode;
}

/**
 * The computer and folders a new bot's first Send creates it with. It starts
 * on the task's computer, in the folders the task has there, and both are the
 * person's to change until that Send.
 */
export function useDraftBotWorkspace(input: {
  readonly draft: ChatDraft;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** The task's folders on the draft's computer, `null` until they are read. */
  readonly taskFolders: WorktreeIntent | null;
  readonly sending: boolean;
  readonly onHostChosen: () => void;
  readonly saveFailed: () => void;
}): DraftBotWorkspace {
  const { draft, client, taskFolders, sending, saveFailed, onHostChosen } =
    input;
  const { epicId, hostId, id } = draft;
  const stagingKey = useMemo<WorktreeStagingKey>(
    () => ({
      surface: "owner",
      ownerKind: "chat",
      ownerId: id,
      epicId,
      hostId,
    }),
    [epicId, hostId, id],
  );
  const slot = worktreeStagingKeyString(stagingKey);
  const picked = useSeededWorkspaceSnapshotStore(
    (state) => state.snapshotByKey[slot],
  );
  const staged = useWorktreeIntentStagingStore(
    (state) => state.intentByKey[slot] ?? null,
  );
  // The picker starts over whenever its seed changes, so each computer's seed
  // is taken once: the saved choice, else the task's folders when they arrive,
  // unless the person has already picked some.
  const [seeds, setSeeds] = useState<
    Readonly<Record<string, ChatDraftFolders | undefined>>
  >(() => ({ ...draft.foldersByHost }));
  const seed = seeds[hostId] ?? UNREAD_FOLDERS;
  const workspace = picked ?? seed.workspace;
  const chosen = workspace !== UNREAD_FOLDERS.workspace;
  if (seeds[hostId] === undefined && taskFolders !== null && !chosen) {
    setSeeds({
      ...seeds,
      [hostId]: buildForkWorkspaceSeed({
        binding: null,
        stagedIntent: taskFolders,
        hostId,
      }),
    });
  }
  const intent = useMemo(
    () =>
      effectiveWorktreeIntent({
        workspace,
        seedIntent: seed.intent,
        stagedIntent: staged,
      }),
    [seed.intent, staged, workspace],
  );

  const roots = useMemo(
    () => mentionRootsFromWorktreeIntent(workspace.folders, intent),
    [intent, workspace.folders],
  );
  // The picker's copy is for this mount and this computer. Left behind, the
  // next mount would take it for a choice the person had just made.
  useEffect(
    () => () => useSeededWorkspaceSnapshotStore.getState().clear(stagingKey),
    [stagingKey],
  );

  const saved = draft.foldersByHost?.[hostId];
  useEffect(() => {
    if (!chosen) return;
    const next: ChatDraftFolders = { workspace, intent };
    if (jsonValuesEqual(next, saved ?? seed)) return;
    void saveChatDraftFolders(draft, hostId, next).catch(saveFailed);
  }, [chosen, draft, hostId, intent, saveFailed, saved, seed, workspace]);

  const directory = useHostDirectoryList();
  const hostIds = useMemo(
    () => (directory.data ?? []).map((entry) => entry.hostId),
    [directory.data],
  );
  const older = useOlderTraycerHostIds(hostIds);
  const refusalByHostId = useMemo(
    () =>
      new Map(
        [...older].map((olderId) => [olderId, CHAT_FORK_NEEDS_UPDATE_WORD]),
      ),
    [older],
  );
  const selectHost = (next: string): void => {
    // The seed for coming back here is the choice as it stands.
    if (chosen) setSeeds({ ...seeds, [hostId]: { workspace, intent } });
    onHostChosen();
    void moveChatDraftToHost(draft, next).catch(saveFailed);
  };

  return {
    ready: chosen,
    intent,
    workspaceMode: deriveWorkspaceMode(workspace.folders.length, intent),
    roots,
    saveFolders: () =>
      chosen
        ? saveChatDraftFolders(draft, hostId, { workspace, intent })
        : Promise.resolve(),
    controls: (
      <ActiveHostWorkspaceControls
        disabled={sending || draft.submission !== null}
        layout="inline"
        sandboxStaging={null}
        hostScope={{
          kind: "selected",
          hostId,
          hostClient: client,
          onSelect: selectHost,
          refusalByHostId,
          unselectableExceptHostId: null,
          onlyHostIds: null,
        }}
        stagingKey={stagingKey}
        workspaceSeed={seed.workspace}
        seedIntent={seed.intent}
        seedIntentOverride={null}
      />
    ),
  };
}
