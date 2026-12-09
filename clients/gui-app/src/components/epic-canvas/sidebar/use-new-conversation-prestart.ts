import { useMemo, type ReactNode } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { LatestConversationWorkspaceSeed } from "@/hooks/worktree/use-latest-conversation-workspace-seed";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import {
  useNewChatPrestart,
  useNewChatPrestartSlot,
  type NewChatLaunch,
} from "@/lib/epics/new-chat-prestart";
import { effectiveWorktreeIntent } from "@/lib/worktree/effective-worktree-intent";
import { orderFoldersPrimaryFirst } from "@/lib/worktree/resolve-primary-path";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";

/** The early-agent draft key of a task's new-conversation modal. */
export function newConversationPrestartKey(epicId: string): string {
  return `modal:${epicId}`;
}

/** What the modal's Send launches a new chat in `epicId` with. */
export function newConversationLaunch(input: {
  readonly epicId: string;
  readonly settings: ChatRunSettings;
  readonly workspace: LandingDraftWorkspaceSnapshot;
  readonly worktreeIntent: WorktreeIntent | null;
}): NewChatLaunch {
  const { workspace, worktreeIntent } = input;
  return {
    target: { kind: "task_chat", epicId: input.epicId },
    settings: input.settings,
    workspaceMode: deriveWorkspaceMode(
      workspace.folders.length,
      worktreeIntent,
    ),
    worktreeIntent,
    workspaceFolders: orderFoldersPrimaryFirst(
      workspace.folders,
      workspace.primaryPath,
    ),
  };
}

/**
 * The agent the modal's Send would launch, started while its first message
 * is written. A staged sandbox takes the Send elsewhere, so it holds none.
 * While the workspace seed is loading (the task's latest chat just changed)
 * the launch is not taken: the seed reads as absent until it lands.
 */
export function useNewConversationPrestart(input: {
  readonly epicId: string;
  /** The host the modal creates the chat on. */
  readonly hostId: string | null;
  readonly hasSubmittableContent: boolean;
  readonly stagedSurfaceKey: string | null;
  readonly toolbarStore: ComposerToolbarStore;
  readonly workspace: LandingDraftWorkspaceSnapshot;
  /** The seed `workspace` falls back to, and whose intent it carries. */
  readonly workspaceSeed: LatestConversationWorkspaceSeed | null;
  readonly stagedIntent: WorktreeIntent | null;
  readonly workspaceSeedSettled: boolean;
}): { readonly noteEdit: () => void; readonly connection: ReactNode } {
  const { epicId, stagedSurfaceKey, toolbarStore, workspace } = input;
  const { stagedIntent, workspaceSeedSettled } = input;
  const seedIntent = input.workspaceSeed?.intent ?? null;
  const prestart = useNewChatPrestartSlot();
  const staged = useStagedSandboxStore((state) =>
    stagedSurfaceKey === null
      ? null
      : (state.bySurface[stagedSurfaceKey] ?? null),
  );
  const eligible =
    input.hasSubmittableContent &&
    (staged === null || staged.phase === "handoff");
  const active = prestart.edited && eligible;
  const settings = useStore(
    toolbarStore,
    useShallow((state) => (active ? buildChatRunSettings(state) : null)),
  );
  // Only while Send would go ahead: `submitPreparedDraft` refuses an empty
  // model.
  const launch = useMemo(
    () =>
      settings === null || settings.model.length === 0 || !workspaceSeedSettled
        ? null
        : newConversationLaunch({
            epicId,
            settings,
            workspace,
            worktreeIntent: effectiveWorktreeIntent({
              workspace,
              seedIntent,
              stagedIntent,
            }),
          }),
    [
      epicId,
      seedIntent,
      settings,
      stagedIntent,
      workspace,
      workspaceSeedSettled,
    ],
  );
  const connection = useNewChatPrestart(prestart, {
    draftKey: newConversationPrestartKey(epicId),
    hostId: input.hostId,
    eligible,
    launch,
  });
  return { noteEdit: prestart.slot.noteEdit, connection };
}
