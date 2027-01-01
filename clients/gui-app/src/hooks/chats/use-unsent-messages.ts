import type { ChatDraftRestoreClaim } from "@traycer-clients/shared/landing-send-operations";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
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
import type { ShownPayer } from "@/lib/traycer-accounts/shown-payer";
import {
  namedTraycerAccount,
  settingsOnChatAccount,
} from "@/lib/traycer-accounts/traycer-accounts";
import {
  chatSendSettled,
  type ChatSessionState,
  type ChatSessionStoreHandle,
  type PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import {
  unsentFolders,
  useUnsentMessageStore,
  type UnsentMessage,
} from "@/stores/chats/unsent-message-store";
import {
  readComposerDraftSnapshot,
  restoreBrowserComposerDraft,
  type ComposerDraftRestore,
  restoreComposerDraft,
  trackRecoveredPrompt,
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
  /** Why nothing is sent while the account the box shows does not pay yet. */
  readonly accountChangeRefusal: () => string | null;
  readonly payer: ShownPayer;
  /** Sends a prepared retry, asking first where it would switch folders. */
  readonly send: (
    message: UnsentMessage,
    content: SendableContent,
    dispatch: () => boolean,
  ) => boolean | Promise<boolean>;
}

const NO_UNSENT_MESSAGES: readonly UnsentMessage[] = [];

const ACCOUNT_CHANGED = "The account changed. Try again.";

/** A message's settings on the account that pays for its chat as it stands. */
function settingsPaidNow(
  { settings }: UnsentMessage,
  state: ChatSessionState,
  payer: ShownPayer,
): ChatRunSettings {
  const chat = state.chat?.settings ?? null;
  if (settings.harnessId !== "traycer" || namedTraycerAccount(chat) !== null)
    return settingsOnChatAccount(settings, chat);
  const pays = payer.onShownAccount({
    ...settings,
    profileId: null,
  })?.profileId;
  return typeof pays !== "string" || pays === settings.profileId
    ? settings
    : { ...settings, profileId: pays };
}

/** One still waiting for its answer goes out again as it was. */
function goesOutAgain(state: ChatSessionState, messageId: string): boolean {
  return Object.values(state.pendingActions).some(
    (action) => action.action === "send" && action.messageId === messageId,
  );
}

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
  const { draftTarget, isQueueEditOpen, supplyFiles, send } = input;
  const { accountChangeRefusal, payer } = input;
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());
  const pressed = useRef(new Set<string>());
  // Preparing takes time, and the message goes out as the chat stands then.
  const latest = useRef({ send, payer });
  useLayoutEffect(() => {
    latest.current = { send, payer };
  }, [payer, send]);

  useLayoutEffect(() => {
    if (canAct && messages.length) handle.sendChecks?.checkRows(messages);
  });

  const recover = useCallback<ChatSessionState["recoverUnsentMessage"]>(
    (messageId, action) => {
      const finish = handle.sendChecks?.beginPress(messageId);
      const result = handle.store
        .getState()
        .recoverUnsentMessage(messageId, action);
      if (finish) void result.then(finish, () => finish(false));
      return result;
    },
    [handle.sendChecks, handle.store],
  );

  const retry = useCallback(
    (message: UnsentMessage): void => {
      const { messageId } = message;
      if (pressed.current.has(messageId)) return;
      const settingsNow = (): ChatRunSettings =>
        settingsPaidNow(message, handle.store.getState(), latest.current.payer);
      const { profileId: paying } = settingsNow();
      // It is charged to the account shown at the press, or not sent.
      const accountRefusal = (settings: ChatRunSettings): string | null => {
        if (goesOutAgain(handle.store.getState(), messageId)) return null;
        return (
          accountChangeRefusal() ??
          latest.current.payer.accountRefusal(settings) ??
          (settings.profileId === paying ? null : ACCOUNT_CHANGED)
        );
      };
      const wait = accountRefusal(settingsNow());
      if (wait !== null) {
        toast(wait);
        return;
      }
      pressed.current.add(messageId);
      setRetrying(new Set(pressed.current));
      void recover(messageId, {
        kind: "retry",
        prepare: async (dispatch, offer) => {
          const files = suppliedOrTold(
            await supplyFiles(offer.content),
            "message",
          );
          if (files === null) return false;
          const inlined = await reinlineRefusedSendContent({
            content: offer.content,
            hostId,
          });
          const content = sendableContent(inlined.content, files);
          const refused: { reason: string | null } = { reason: null };
          const sent =
            content !== null &&
            latest.current.send(offer, content, () => {
              const settings = settingsNow();
              refused.reason = accountRefusal(settings);
              return refused.reason === null && dispatch(content, settings);
            });
          if (sent === false) {
            toast(refused.reason ?? "Message not sent. Try again.");
            return false;
          }
          // Asked about its folders first, it went out only now, or not.
          const went = await sent;
          if (!went && refused.reason !== null) toast(refused.reason);
          return went;
        },
      })
        .then(async (sent) => {
          if (sent && !message.spoken)
            await chatSendSettled(handle.store, messageId, "retry");
        })
        .catch(() => {
          toast(
            "Couldn't retry this message. Check the chat before trying again.",
          );
        })
        .finally(() => {
          pressed.current.delete(messageId);
          setRetrying(new Set(pressed.current));
        });
    },
    [accountChangeRefusal, handle.store, hostId, recover, supplyFiles],
  );

  const prepareRestore = useCallback(
    (message: UnsentMessage) => {
      const { messageId } = message;
      const address = draftTarget.resolve();
      if (address === null) return null;
      if (isQueueEditOpen()) {
        toast("Finish editing the queued message first.");
        return null;
      }
      return (claim: ChatDraftRestoreClaim | null, current: () => boolean) => {
        const wasEmpty = !contentIsSubmittable(
          readComposerDraftSnapshot(address).content,
        );
        const finish = (restored: ComposerDraftRestore) => {
          if (restored !== "restored") return restored !== "refused";
          // A draft already there keeps the model it was being written for.
          if (wasEmpty) {
            const { chat, setCurrentComposerSettings } =
              handle.store.getState();
            setCurrentComposerSettings(
              settingsOnChatAccount(message.settings, chat?.settings ?? null),
            );
          }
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
          return true;
        };
        if (claim && !desktopLandingSends())
          return restoreBrowserComposerDraft(
            address,
            (content) => mergedIntoDraft(message.restoreContent, content),
            claim,
            { current, unsent: message },
          ).then(finish);
        const restored = restoreComposerDraft(
          address,
          () => {
            const drafts = useComposerDraftStore.getState();
            const before = readComposerDraftSnapshot(address);
            drafts.replaceDraft(
              address,
              mergedIntoDraft(message.restoreContent, before.content),
              null,
            );
            drafts.restoreBrowserAnnotations(
              address,
              message.browserAnnotations,
            );
            if (message.unconfirmedActionId !== undefined)
              trackRecoveredPrompt(address, before, {
                messageId,
                actionId: message.unconfirmedActionId,
              });
          },
          claim,
        );
        return finish(restored);
      };
    },
    [chatId, draftTarget, epicId, handle.store, hostId, isQueueEditOpen],
  );

  const withdraw = useCallback(
    (messageId: string, kind: "edit" | "remove") => {
      if (pressed.current.has(messageId)) return;
      void recover(
        messageId,
        kind === "edit" ? { kind, prepareRestore } : { kind },
      ).catch(() => toast("Couldn't change this message. Try again."));
    },
    [recover, prepareRestore],
  );

  return useMemo(() => {
    if (messages.length === 0) return null;
    return new Map(
      messages.map((message): [string, UnsentSend] => [
        message.messageId,
        {
          deliveryUnknown: message.reason === null && !message.spoken,
          reason: message.reason,
          retry: canAct && !message.editing ? () => retry(message) : null,
          retrying: retrying.has(message.messageId),
          edit: () => withdraw(message.messageId, "edit"),
          remove: () => withdraw(message.messageId, "remove"),
        },
      ]),
    );
  }, [canAct, messages, retry, retrying, withdraw]);
}
