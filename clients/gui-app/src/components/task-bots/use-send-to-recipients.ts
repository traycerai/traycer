import { useMemo } from "react";
import {
  preferredRecipient,
  taskRecipients,
  type Recipient,
} from "@/components/task-bots/recipients";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useKnownChatTileOwnersRevision } from "@/lib/chats/known-chat-tile-owner";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import {
  useOpenTileContentIds,
  useTaskTiles,
} from "@/stores/epics/canvas/store";

/** {@link taskRecipients} of the open task, as its chats and open tabs change. */
export function useTaskRecipients(
  sourceHostId: string | null,
): ReadonlyArray<Recipient> {
  const sessionHostId = useEpicSessionHostId();
  const epicId = useEpicStore((state) => state.epicId);
  const chats = useEpicStore((state) => state.chats);
  const chatMigration = useEpicStore((state) => state.chatMigration);
  const tiles = useTaskTiles(epicId);
  const tabOwners = useKnownChatTileOwnersRevision();
  return useMemo(() => {
    // A chat that opens as a copy beside another tab has no message box.
    void tiles;
    void tabOwners;
    return taskRecipients(
      { epicId, chats, chatMigration },
      sessionHostId,
      sourceHostId,
    );
  }, [
    chatMigration,
    chats,
    epicId,
    sessionHostId,
    sourceHostId,
    tabOwners,
    tiles,
  ]);
}

/** The recipient whose message box the person used last in the task. */
export function useLastUsedChatId(epicId: string): string | null {
  return useLastFocusedChatStore(
    (state) => state.chatIdByEpicId[epicId] ?? null,
  );
}

export interface SendToRecipients {
  readonly recipients: ReadonlyArray<Recipient>;
  /** Whom the Send to button names; `null` when none can receive. */
  readonly sendTo: Recipient | null;
}

/**
 * The recipients of something selected in a view of the open task, and whom
 * its Send to button names: the recipient whose message box the person used
 * last, else the first open in the view, where the person is working, else
 * the first bot.
 */
export function useSendToRecipients(scope: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly sourceHostId: string | null;
}): SendToRecipients {
  const recipients = useTaskRecipients(scope.sourceHostId);
  const lastUsedChatId = useLastUsedChatId(scope.epicId);
  const openChatIds = useOpenTileContentIds(scope.viewTabId);
  return useMemo(
    () => ({
      recipients,
      sendTo: preferredRecipient(recipients, [
        lastUsedChatId,
        ...recipients
          .filter((recipient) => openChatIds.has(recipient.chatId))
          .map((recipient) => recipient.chatId),
      ]),
    }),
    [lastUsedChatId, openChatIds, recipients],
  );
}
