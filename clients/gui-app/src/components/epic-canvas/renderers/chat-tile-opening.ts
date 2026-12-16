import { useLayoutEffect, useMemo } from "react";
import { v4 as uuidv4 } from "uuid";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  WorktreeBinding,
  WorktreeBindingSelectorRowV12,
} from "@traycer/protocol/host/worktree-schemas";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import {
  buildAttachmentsFromJSONContent,
  extractPlainTextFromComposerJSONContent,
} from "@/lib/composer/tiptap-json-content";
import { createPublishedChatSessionHandle } from "@/lib/chats/published-chat-session";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { OpeningRows } from "@/stores/chats/rendered-messages";
import {
  selectOpeningHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";

/** The chat a new task's first message was sent to, as its tile names it. */
export interface OpeningChat {
  readonly userId: string | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

/** What the tile draws of a new task's first message while it is on its way. */
export interface ChatTileOpening {
  readonly rows: OpeningRows;
  readonly settings: ChatRunSettings;
}

type OpeningFields = Pick<
  InitialChatHandoff,
  "content" | "browserAnnotations" | "settings" | "createdAt" | "followUps"
> & { readonly messageId: string; readonly userId: string };

function openingFieldsOf(
  handoff: InitialChatHandoff | null,
): OpeningFields | null {
  if (handoff === null || handoff.messageId === null || handoff.userId === null)
    return null;
  return {
    messageId: handoff.messageId,
    userId: handoff.userId,
    content: handoff.content,
    browserAnnotations: handoff.browserAnnotations,
    settings: handoff.settings,
    createdAt: handoff.createdAt,
    followUps: handoff.followUps,
  };
}

/**
 * A new task's first message and the messages queued behind it, from the
 * handoff Send saved, while that handoff is the chat's opening. Field-wise,
 * so the handoff's own status moves re-render nothing here.
 */
export function useChatTileOpening(
  chat: OpeningChat,
  enabled: boolean,
): ChatTileOpening | null {
  const fields = useInitialChatHandoffStore(
    useShallow((state) =>
      enabled ? openingFieldsOf(selectOpeningHandoff(state, chat)) : null,
    ),
  );
  return useMemo(() => {
    if (fields === null) return null;
    const sender = { type: "user", userId: fields.userId } as const;
    return {
      settings: fields.settings,
      rows: {
        message: {
          messageId: fields.messageId,
          content: fields.content,
          attachments: [
            ...buildAttachmentsFromJSONContent(fields.content),
            ...(fields.browserAnnotations ?? []),
          ],
          settings: fields.settings,
          timestamp: fields.createdAt,
          sender,
        },
        // After the first message, in the order they were queued.
        followUps: (fields.followUps ?? []).map((item, index) => ({
          messageId: item.messageId,
          // The document the driver sends it as.
          content: { type: "doc", content: plainTextParagraphs(item.text) },
          attachments: [],
          settings: fields.settings,
          timestamp: fields.createdAt + index + 1,
          sender,
        })),
      },
    };
  }, [fields]);
}

/**
 * Queues a message typed before the chat could take it behind the task's
 * first message, for the handoff's driver to send once the first message is
 * delivered. Text only: a message with an image stays in the box until the
 * chat can take it. `false` leaves the box as it is.
 */
export function queueOpeningFollowUp(
  chat: OpeningChat,
  content: JsonContent,
): boolean {
  if (collectImageAtoms(content).length > 0) return false;
  const text = extractPlainTextFromComposerJSONContent(content).trim();
  if (text.length === 0) return false;
  const store = useInitialChatHandoffStore.getState();
  const handoff = selectOpeningHandoff(store, chat);
  if (handoff === null || handoff.messageId === null) return false;
  return store.attachFollowUps(
    { hostId: chat.hostId, userId: chat.userId, epicId: chat.epicId },
    chat.chatId,
    handoff.messageId,
    [
      ...(handoff.followUps ?? []),
      { text, messageId: uuidv4(), clientActionId: uuidv4() },
    ],
  );
}

/**
 * The folders a new task's first message was sent with, from the rows Send
 * seeds into the task's binding listing, while its chat's own binding has not
 * arrived. `null` when there are none.
 */
export function openingBindingOf(
  rows: ReadonlyArray<WorktreeBindingSelectorRowV12> | undefined,
): WorktreeBinding | null {
  if (rows === undefined || rows.length === 0) return null;
  return {
    entries: rows.map((row) => ({
      workspacePath: row.workspacePath,
      mode: row.mode,
      repoIdentifier: row.repoIdentifier,
      worktreePath: row.worktreePath,
      branch: row.branch,
      isPrimary: row.isPrimary,
      isImported: row.isImported,
      setupState: row.setupState,
      setupTerminalSessionId: null,
      setupExitCode: null,
      setupFailedAt: null,
      createdAt: 0,
    })),
  };
}

/**
 * The session a new task's chat is drawn on until its own is acquired: no
 * stream drives it, it has not loaded, and it answers no access, so the tile
 * draws the same tree from its first frame and the live session takes its
 * place without a remount. A person's retry retries the acquisition.
 */
export function useOpeningSessionStandIn(
  chat: OpeningChat,
  live: ChatSessionStoreHandle | null,
  retryAcquisition: (() => void) | undefined,
): ChatSessionStoreHandle | null {
  const createdAt = useInitialChatHandoffStore(
    (state) => selectOpeningHandoff(state, chat)?.createdAt ?? null,
  );
  const { epicId, chatId, userId, hostId } = chat;
  const standIn = useMemo((): ChatSessionStoreHandle | null => {
    if (createdAt === null || userId === null) return null;
    const handle = createPublishedChatSessionHandle({
      epicId,
      chatId,
      ownerUserId: userId,
      title: "",
      createdAt,
      updatedAt: createdAt,
      conversion: { messages: [], events: [], unreadableCount: 0 },
    });
    handle.store.setState({
      snapshotLoaded: false,
      connectionStatus: "connecting",
      access: null,
      chat: null,
    });
    // Served where the chat's own session will be, so the tile treats it as
    // that session before it loads.
    return { ...handle, servingHostId: hostId };
  }, [chatId, createdAt, epicId, hostId, userId]);
  useLayoutEffect(() => {
    if (standIn === null) return;
    const retry = (): void => {
      retryAcquisition?.();
    };
    standIn.store.setState({ retry, retryFromUser: retry });
  }, [retryAcquisition, standIn]);
  return live ?? standIn;
}
