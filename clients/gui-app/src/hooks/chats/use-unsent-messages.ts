import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { UnsentSend } from "@/components/chat/waiting-send-context";
import { mergedIntoDraft } from "@/hooks/chats/use-chat-message-delivery-restore-driver";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  sendableContent,
  suppliedOrTold,
  type MessageFilesOutcome,
  type SendableContent,
} from "@/lib/composer/message-files";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { reinlineRefusedSendContent } from "@/lib/drafts/draft-image-retry-content";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { observeDesktopChatDraftSends } from "@/lib/persist/landing-sends-port";
import { runExclusiveRecovery } from "./reconnect-send-order";
import {
  chatSendSettled,
  retireSendReturnedToDraft,
  unconfirmedSendActionIdsOf,
  type ChatSessionState,
  type ChatSessionStoreHandle,
  type PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import {
  dropUnsentMessages,
  readUnsentMessage,
  unsentOfferCurrent,
  unsentFolders,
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
  /** Sends a prepared retry, asking first where it would switch folders. */
  readonly send: (
    message: UnsentMessage,
    content: SendableContent,
  ) => boolean | Promise<boolean>;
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

function localUnconfirmed(
  store: ChatSessionStoreHandle["store"],
  message: UnsentMessage,
) {
  const id = message.unconfirmedActionId;
  const state = store.getState();
  return id !== undefined && unconfirmedSendActionIdsOf(state).has(id)
    ? state.pendingActions[id]
    : null;
}

/** What each unsent message offers, by message id. */
export function useUnsentSends(
  input: UnsentSendsInput,
): ReadonlyMap<string, UnsentSend> | null {
  const { messages, handle, hostId, epicId, chatId, canAct } = input;
  const { draftTarget, isQueueEditOpen, supplyFiles, send } = input;
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());
  const pressed = useRef(new Set<string>());
  // Preparing takes time, and the message goes out as the chat stands then.
  const sendNow = useRef(send);
  useLayoutEffect(() => {
    sendNow.current = send;
  }, [send]);

  const retry = useCallback(
    (message: UnsentMessage): void => {
      const { messageId } = message;
      if (pressed.current.has(messageId)) return;
      pressed.current.add(messageId);
      setRetrying(new Set(pressed.current));
      const lifetime = captureAccountWriteLifetime();
      const prepareAndSend = async (): Promise<void> => {
        const files = suppliedOrTold(
          await supplyFiles(message.content),
          "message",
        );
        if (files === null) return;
        const inlined = await reinlineRefusedSendContent({
          content: message.content,
          hostId,
        });
        const content = sendableContent(inlined.content, files);
        if (!accountWriteLifetimeCurrent(lifetime)) return;
        const sent = content !== null && sendNow.current(message, content);
        if (sent === false) toast("Message not sent. Try again.");
        // Waits on the folder question; the person who dismisses it knows.
        if ((await sent) && !message.spoken)
          await chatSendSettled(handle.store, messageId, "retry");
      };
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        pressed.current.delete(messageId);
        setRetrying(new Set(pressed.current));
      };
      const pending = localUnconfirmed(handle.store, message);
      // A timed-out retry is still owned by this store. Its controls can
      // reappear here while the saved copy stays locked in other windows.
      const attempt =
        message.spoken || pending?.resent
          ? prepareAndSend()
          : runExclusiveRecovery(messageId, async () => {
              if (
                pending === null
                  ? !unsentOfferCurrent(message)
                  : localUnconfirmed(handle.store, message) !== pending
              )
                return;
              await prepareAndSend();
              finish();
              await chatSendSettled(handle.store, messageId, "custody");
            });
      void attempt
        .catch(() => {
          toast(
            "Couldn't retry this message. Check the chat before trying again.",
          );
        })
        .finally(finish);
    },
    [handle.store, hostId, supplyFiles],
  );

  const remove = useCallback(
    (message: UnsentMessage): void => {
      const { messageId, userId } = message;
      if (localUnconfirmed(handle.store, message) !== null) {
        retireSendReturnedToDraft(handle.store, messageId);
        if (userId !== null)
          observeDesktopChatDraftSends(
            { accountId: userId, hostId, epicId, chatId },
            [messageId],
          );
      } else dropUnsentMessages([messageId]);
    },
    [handle.store, hostId, epicId, chatId],
  );

  const edit = useCallback(
    (message: UnsentMessage): void => {
      const { messageId } = message;
      const address = draftTarget.resolve();
      if (address === null) return;
      if (isQueueEditOpen()) {
        toast("Finish editing the queued message first.");
        return;
      }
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
      const folders = unsentFolders(message, hostId);
      if (folders !== null) {
        const key: WorktreeStagingKey = {
          surface: "owner",
          hostId,
          epicId,
          ownerKind: "chat",
          ownerId: chatId,
        };
        const { survivors } = partitionSweptIntent(key, folders);
        if (survivors !== null)
          useWorktreeIntentStagingStore
            .getState()
            .adoptReturnedWorktreeIntent(key, survivors, messageId);
      }
      remove(message);
    },
    [
      chatId,
      draftTarget,
      epicId,
      handle.store,
      hostId,
      isQueueEditOpen,
      remove,
    ],
  );

  const withdraw = useCallback(
    (message: UnsentMessage, action: (held: UnsentMessage) => void) => {
      if (pressed.current.has(message.messageId)) return;
      if (message.spoken) {
        const current = readUnsentMessage(message.messageId);
        if (current !== null) action(current);
        return;
      }
      if (localUnconfirmed(handle.store, message) !== null) {
        action(message);
        return;
      }
      void runExclusiveRecovery(message.messageId, () => {
        if (unsentOfferCurrent(message)) action(message);
      }).catch(() => toast("Couldn't change this message. Try again."));
    },
    [handle.store],
  );

  return useMemo(() => {
    if (messages.length === 0) return null;
    return new Map(
      messages.map((message): [string, UnsentSend] => [
        message.messageId,
        {
          deliveryUnknown: message.reason === null && !message.spoken,
          reason: message.reason,
          retry: canAct ? () => retry(message) : null,
          retrying: retrying.has(message.messageId),
          edit: () => withdraw(message, edit),
          remove: () => withdraw(message, remove),
        },
      ]),
    );
  }, [canAct, edit, messages, remove, retry, retrying, withdraw]);
}
