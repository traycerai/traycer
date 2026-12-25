import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { resolveSubmitDeliveryPolicy } from "@/lib/chats/resolve-steer-submit";
import {
  connectionChatAccessVerdict,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import type { ChatSession } from "../../../client";
import { closedFieldKey, closedFieldOf } from "../../chat/composer/access";

/** How long a woken sandbox may take to open the chat. */
const OPEN_MS = 60_000;

export interface Delivery {
  readonly userId: string;
  readonly hostId: string;
  readonly kind: ChatTitleKind;
  readonly settings: ChatRunSettings;
  /** Both go with every attempt, so the computer takes the message once. */
  readonly messageId: string;
  readonly clientActionId: string;
}

/**
 * Sends a message into a chat as soon as the chat takes one. Null once the
 * computer has it, or why it does not, in words for the person. It rejects
 * only when `signal` aborts.
 */
export function deliver({
  session,
  message,
  content,
  name,
  signal,
  onSending,
}: {
  session: ChatSession;
  message: Delivery;
  content: JsonContent;
  name: string;
  signal: AbortSignal;
  /** The message left. It cannot be taken back from here on. */
  onSending: () => void;
}): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let done = false;
    /** The connection the message last left on. */
    let sentOn: number | null = null;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop();
      signal.removeEventListener("abort", abort);
      settle();
    };
    const end = (reason: string | null) => finish(() => resolve(reason));
    const abort = () => finish(() => reject(signal.reason));
    const timer = setTimeout(
      () => end(`Couldn't connect to ${name}. Try again in a moment.`),
      OPEN_MS,
    );
    const look = (state: ChatSessionState) => {
      if (done) return;
      const answer = answerTo(state, message);
      if (answer === "taken") return end(null);
      if (answer !== null) {
        end(answer.reason);
        // The caller puts the text back, so the chat's own field must not.
        state.ackRetainedRejectedSend(message.clientActionId);
        return;
      }
      const closed = closedReason(state, message);
      if (closed !== null)
        return end(
          sentOn === null
            ? closed
            : "Delivery unconfirmed. Check the chat before sending again.",
        );
      if (!takesMessage(state, message) || sentOn === state.connectionEpoch)
        return;
      const before = sentOn;
      // Sending changes the state, which calls this again.
      sentOn = state.connectionEpoch;
      const sent = state.sendSeededUserMessage({
        messageId: message.messageId,
        clientActionId: message.clientActionId,
        content,
        sender: { type: "user", userId: message.userId },
        settings: message.settings,
        worktreeIntent: readStagedWorktreeIntent({
          surface: "owner",
          hostId: message.hostId,
          epicId: session.epicId,
          ownerKind: "chat",
          ownerId: session.chatId,
        }),
        deliveryPolicy: resolveSubmitDeliveryPolicy({
          source: "enter",
          activeTurnStatus: state.activeTurn?.status ?? null,
          steerEnabled: true,
          steerProtocolSupported: state.steerProtocolSupported,
          steerByDefault: message.kind === "bot" || message.kind === "thread",
        }),
      });
      if (sent === null) {
        sentOn = before;
        return;
      }
      clearTimeout(timer);
      onSending();
    };
    const stop = session.store.subscribe(look);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else look(session.store.getState());
  });
}

function answerTo(
  state: ChatSessionState,
  { messageId, clientActionId }: Delivery,
): "taken" | { readonly reason: string } | null {
  if (
    state.acceptedActions[clientActionId]?.action === "send" ||
    state.messages.some(
      (row) => row.role === "user" && row.messageId === messageId,
    ) ||
    state.messageDelivery?.messageId === messageId
  )
    return "taken";
  const notice = state.errorNotices.find(
    (candidate) => candidate.clientActionId === clientActionId,
  );
  // Leaving `pendingActions` alone never proves a refusal.
  return notice !== undefined ||
    state.failedSendRestoration?.clientActionId === clientActionId ||
    Object.hasOwn(state.lastCopyPrompts, clientActionId)
    ? { reason: notice?.message ?? "Your message wasn't sent." }
    : null;
}

/** Why the chat takes nothing from this person, once it has said so. */
function closedReason(
  state: ChatSessionState,
  { hostId, kind }: Delivery,
): string | null {
  if (state.fatalClose === null && !opened(state)) return null;
  return closedFieldOf(closedFieldKey(state, hostId, kind))?.text ?? null;
}

/** This connection, not an earlier one, has answered. */
function opened(state: ChatSessionState): boolean {
  return (
    state.connectionStatus === "open" &&
    state.snapshotLoaded &&
    connectionChatAccessVerdict(state).kind !== "pending"
  );
}

function takesMessage(
  state: ChatSessionState,
  { clientActionId }: Delivery,
): boolean {
  return (
    opened(state) &&
    connectionChatAccessVerdict(state).kind === "allowed" &&
    !Object.hasOwn(state.pendingActions, clientActionId)
  );
}
