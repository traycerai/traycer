import { useMemo, type ReactNode } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { newConversationLaunch } from "@/components/epic-canvas/sidebar/use-new-conversation-prestart";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  newChatPrestartKeepsChatId,
  takeNewChatPrestart,
  useNewChatPrestart,
  useNewChatPrestartSlot,
  type NewChatLaunch,
  type NewChatLaunchIds,
} from "@/lib/epics/new-chat-prestart";
import { effectiveWorktreeIntent } from "@/lib/worktree/effective-worktree-intent";
import {
  earlyStartSettings,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

/**
 * The agent a New bot's Send would launch, started while its first message is
 * written. The bot keeps the id its tab already shows, and so its mascot,
 * unless its settings or folders changed after the typing began.
 */
export function useChatDraftPrestart(input: {
  readonly draft: ChatDraft;
  /** The computer the draft creates its bot on. */
  readonly hostId: string;
  readonly sent: boolean;
  /** What the message box holds. */
  readonly content: JsonContent;
  /** Whether the settings and folders Send would launch with are known. */
  readonly settled: boolean;
  readonly toolbarStore: ComposerToolbarStore;
  readonly workspace: LandingDraftWorkspaceSnapshot;
  readonly seedIntent: WorktreeIntent | null;
  readonly stagedIntent: WorktreeIntent | null;
}): {
  readonly noteEdit: () => void;
  readonly connection: ReactNode;
  /** Whether a Send would use the draft's own chat id. */
  readonly keepsChatId: () => boolean;
  /** The started agent's ids for a Send, or `null` to use the draft's own. */
  readonly take: () => NewChatLaunchIds | null;
} {
  const { draft, hostId, settled, toolbarStore } = input;
  const { workspace, seedIntent, stagedIntent } = input;
  const { epicId } = draft;
  const eligible =
    draft.thread === null &&
    draft.submission === null &&
    !input.sent &&
    contentIsSubmittable(input.content);
  const prestart = useNewChatPrestartSlot();
  const active = prestart.edited && eligible;
  const settings = useStore(
    toolbarStore,
    useShallow((state) => (active ? earlyStartSettings(state) : null)),
  );
  const launch = useMemo<NewChatLaunch | null>(
    () =>
      settings === null || settings.model.length === 0 || !settled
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
    [epicId, seedIntent, settings, settled, stagedIntent, workspace],
  );
  const connection = useNewChatPrestart(prestart, {
    draftKey: draft.id,
    hostId,
    eligible,
    launch,
    chatId: draft.chatId,
  });
  return {
    noteEdit: prestart.slot.noteEdit,
    connection,
    keepsChatId: () =>
      launch === null || newChatPrestartKeepsChatId(draft.id, hostId, launch),
    take: () =>
      launch === null ? null : takeNewChatPrestart(draft.id, hostId, launch),
  };
}
