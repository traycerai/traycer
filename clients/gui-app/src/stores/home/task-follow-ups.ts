import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { InitialChatHandoffScope } from "@/stores/epics/initial-chat-handoff-store";
import {
  sendsAsQueueOwner,
  type QueuedWriteSender,
} from "@/lib/auth/queued-write-owner";
import type { PendingTaskView } from "./pending-task";

interface Destination {
  readonly hostId: string;
  readonly userId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly settings: ChatRunSettings;
  readonly accountContext: AccountContext;
}

interface Waiting {
  readonly target: Destination;
  readonly messages: PendingTaskView["queued"];
  firstAccepted: boolean;
}

// The first chat can open in more than one pane. The queue has one owner
// until the chat session accepts each message into its own delivery path.
const waiting = new Map<string, Waiting>();

export function clearTaskFollowUps(): void {
  waiting.clear();
}

export function transferTaskFollowUps(
  view: PendingTaskView,
  target: Destination,
): void {
  if (view.queued.length > 0) {
    waiting.set(target.chatId, {
      target,
      messages: view.queued,
      firstAccepted: false,
    });
  }
}

function hasFirstMessage(
  state: ChatSessionState,
  target: Destination,
): boolean {
  return (
    state.messageDelivery?.messageId === target.messageId ||
    state.messages.some(
      (message) =>
        message.role === "user" && message.messageId === target.messageId,
    )
  );
}

export function sendTaskFollowUps(input: {
  readonly scope: InitialChatHandoffScope;
  readonly chatId: string;
  readonly state: ChatSessionState;
  readonly sender: QueuedWriteSender | null;
  readonly acceptedId: string | null;
}): void {
  const { scope, chatId, state, sender, acceptedId } = input;
  const held = waiting.get(chatId);
  if (held === undefined) return;
  const { target, messages } = held;
  if (
    scope.hostId !== target.hostId ||
    scope.epicId !== target.epicId ||
    scope.userId !== target.userId
  )
    return;
  held.firstAccepted ||=
    acceptedId === target.messageId || hasFirstMessage(state, target);
  if (
    !held.firstAccepted ||
    !state.snapshotLoaded ||
    state.connectionStatus !== "open" ||
    state.access?.canAct !== true ||
    state.failedSendRestoration !== null
  )
    return;
  waiting.delete(chatId);
  for (const [index, message] of messages.entries()) {
    if (!sendsAsQueueOwner(sender, target.userId)) {
      waiting.set(chatId, { ...held, messages: messages.slice(index) });
      return;
    }
    const sent = state.sendSeededUserMessage({
      clientActionId: message.clientActionId,
      messageId: message.messageId,
      content: { type: "doc", content: plainTextParagraphs(message.text) },
      sender: { type: "user", userId: target.userId },
      settings: target.settings,
      accountContext: target.accountContext,
      worktreeIntent: null,
      deliveryPolicy: "after_turn",
    });
    if (sent === null) {
      waiting.set(chatId, { ...held, messages: messages.slice(index) });
      return;
    }
  }
}
