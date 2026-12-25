import { useCallback, useMemo, useRef } from "react";
import type { UnsentSend } from "@/components/chat/waiting-send-context";
import { mergedIntoDraft } from "@/hooks/chats/use-chat-message-delivery-restore-driver";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  suppliedOrTold,
  type MessageFilesOutcome,
} from "@/lib/composer/message-files";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
  PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import {
  dropUnsentMessages,
  readUnsentMessage,
  useUnsentMessageStore,
  type UnsentMessage,
} from "@/stores/chats/unsent-message-store";
import {
  readComposerDraftSnapshot,
  restoreComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  partitionSweptIntent,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

interface UnsentMessagesInput {
  readonly state: Pick<
    ChatSessionState,
    "pendingActions" | "pendingUserMessages" | "hashOnlyRecoveries"
  >;
  readonly userId: string | null;
  readonly epicId: string;
  readonly chatId: string;
}

interface UnsentSendsInput {
  readonly messages: readonly UnsentMessage[];
  readonly handle: ChatSessionStoreHandle;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  /** Whether this chat can send now. */
  readonly canAct: boolean;
  readonly draftTarget: ChatRestoreDraftTarget;
  readonly isQueueEditOpen: () => boolean;
  readonly supplyFiles: (
    content: UnsentMessage["content"],
  ) => Promise<MessageFilesOutcome>;
}

const NO_UNSENT_MESSAGES: readonly UnsentMessage[] = [];

export function unsentMessageRow(message: UnsentMessage): PendingUserMessage {
  return {
    clientActionId: message.messageId,
    messageId: message.messageId,
    content: message.content,
    attachments: [
      ...buildAttachmentsFromJSONContent(message.content),
      ...message.browserAnnotations,
    ],
    sender: message.sender,
    settings: message.settings,
    timestamp: message.sentAt,
    restore: null,
    accountContext: message.accountContext,
    deliveryPolicy: message.deliveryPolicy,
    restoreWorktreeIntent: message.worktreeIntent,
    hostAcknowledged: false,
  };
}

/**
 * This chat's messages that did not go through, oldest first. One being sent
 * again is left out: its pending send draws it.
 */
export function useUnsentMessages(
  input: UnsentMessagesInput,
): readonly UnsentMessage[] {
  const { userId, epicId, chatId } = input;
  const { pendingActions, pendingUserMessages, hashOnlyRecoveries } =
    input.state;
  const messages = useUnsentMessageStore((store) => store.messages);
  return useMemo(() => {
    const kept = Object.values(messages).filter(
      (message) =>
        message.chatId === chatId &&
        message.epicId === epicId &&
        message.userId === userId,
    );
    if (kept.length === 0) return NO_UNSENT_MESSAGES;
    const sending = new Set([
      ...Object.values(pendingActions).map(({ messageId }) => messageId),
      ...pendingUserMessages.map(({ messageId }) => messageId),
      ...Object.values(hashOnlyRecoveries).map(({ messageId }) => messageId),
    ]);
    return kept
      .filter(({ messageId }) => !sending.has(messageId))
      .toSorted((a, b) => a.sentAt - b.sentAt);
  }, [
    chatId,
    epicId,
    hashOnlyRecoveries,
    messages,
    pendingActions,
    pendingUserMessages,
    userId,
  ]);
}

/** What each unsent message offers, by message id. */
export function useUnsentSends(
  input: UnsentSendsInput,
): ReadonlyMap<string, UnsentSend> | null {
  const { messages, handle, hostId, epicId, chatId, canAct } = input;
  const { draftTarget, isQueueEditOpen, supplyFiles } = input;
  const preparing = useRef(new Set<string>());

  const retry = useCallback(
    async (message: UnsentMessage): Promise<void> => {
      const { messageId } = message;
      if (preparing.current.has(messageId)) return;
      preparing.current.add(messageId);
      try {
        const files = suppliedOrTold(
          await supplyFiles(message.content),
          "message",
        );
        if (files !== null)
          handle.store.getState().retryUnsentMessage(messageId, files);
      } finally {
        preparing.current.delete(messageId);
      }
    },
    [handle.store, supplyFiles],
  );

  const edit = useCallback(
    (messageId: string): void => {
      const message = readUnsentMessage(messageId);
      const address = draftTarget.resolve();
      if (message === null || address === null || isQueueEditOpen()) return;
      const wasEmpty = !contentIsSubmittable(
        readComposerDraftSnapshot(address).content,
      );
      const restored = restoreComposerDraft(
        address,
        () => {
          const drafts = useComposerDraftStore.getState();
          drafts.replaceDraft(
            address,
            mergedIntoDraft(
              message.restoreContent,
              readComposerDraftSnapshot(address).content,
            ),
            null,
          );
          drafts.restoreBrowserAnnotations(address, message.browserAnnotations);
        },
        null,
      );
      if (restored !== "restored") return;
      // A draft already there keeps the model it was being written for.
      if (wasEmpty)
        handle.store.getState().setCurrentComposerSettings(message.settings);
      if (message.worktreeIntent !== null) {
        const key: WorktreeStagingKey = {
          surface: "owner",
          hostId,
          epicId,
          ownerKind: "chat",
          ownerId: chatId,
        };
        const { survivors } = partitionSweptIntent(key, message.worktreeIntent);
        if (survivors !== null)
          useWorktreeIntentStagingStore
            .getState()
            .adoptReturnedWorktreeIntent(key, survivors, messageId);
      }
      dropUnsentMessages([messageId]);
    },
    [chatId, draftTarget, epicId, handle.store, hostId, isQueueEditOpen],
  );

  return useMemo(() => {
    if (messages.length === 0) return null;
    return new Map(
      messages.map((message): [string, UnsentSend] => [
        message.messageId,
        {
          reason: message.reason,
          retry: canAct ? () => void retry(message) : null,
          edit: () => edit(message.messageId),
          remove: () => dropUnsentMessages([message.messageId]),
        },
      ]),
    );
  }, [canAct, edit, messages, retry]);
}
