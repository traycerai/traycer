import {
  accessRefusesSend,
  type ChatSessionState,
  effectiveChatAccessVerdict,
} from "@/stores/chats/chat-session-store";
import {
  type ChatReadOnlyReason,
  closedInputFromAccessVerdict,
} from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import { composerHasBlockingApprovals } from "@/components/epic-canvas/renderers/chat-approval-visibility";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import type { Chat } from "../../../client";

/** The notice that stands where the message field would be. */
export interface ClosedField {
  readonly text: string;
  /** What can be done about it. `view-only` is no one's to change here. */
  readonly action: "retry" | "message-bot" | "older" | "view-only" | null;
}

const KINDS: Record<NonNullable<Chat["kind"]>, ChatTitleKind> = {
  bot: "bot",
  thread: "thread",
  worker: "agent",
};

export function titleKind(chat: Pick<Chat, "kind">): ChatTitleKind {
  return chat.kind === undefined ? "chat" : KINDS[chat.kind];
}

function reasonText(reason: ChatReadOnlyReason, noun: string): string {
  if (typeof reason === "object")
    return `This ${noun} is on a computer that runs an older Traycer. Update Traycer there to use it from here.`;
  switch (reason) {
    case "unchecked":
    case "unchecked-elsewhere":
      return `We couldn’t finish checking this ${noun}. It’s read-only for now.`;
    case "updating":
      return `This ${noun} is read-only until its update finishes.`;
    case "set-aside":
      return `This ${noun} couldn’t be updated to the new version. Nothing in it was deleted.`;
    case "conflict":
      return `This ${noun} is read-only because this computer and your account disagree on what kind of chat it is.`;
    case "access-unconfirmed":
      return `We couldn’t confirm write access to this ${noun}. Try again in a moment.`;
    case "access-unavailable":
      return `We couldn’t load access details for this ${noun}. It’s read-only for now.`;
    case "task-moving":
      return "This task is moving to another computer. You can message its bots when it is done.";
  }
}

const RETRIES: ReadonlySet<ChatReadOnlyReason> = new Set([
  "unchecked",
  "access-unconfirmed",
  "access-unavailable",
]);

function closedField(
  state: ChatSessionState,
  hostId: string,
  kind: ChatTitleKind,
): ClosedField | null {
  const noun = chatNoun(kind);
  if (state.fatalClose !== null)
    return {
      text: state.fatalClose.reason || `This ${noun} is unavailable.`,
      action: "retry",
    };
  if (!state.snapshotLoaded) return null;
  const verdict = effectiveChatAccessVerdict(state);
  const { closed, agent, reason } = closedInputFromAccessVerdict(verdict, {
    hostId,
    onLaneHost: true,
  });
  if (agent || (kind === "agent" && !closed))
    return {
      text: "Workers take their work from their bot. Message the bot instead.",
      action: "message-bot",
    };
  if (closed && reason !== null)
    return {
      text: reasonText(reason, noun),
      action:
        typeof reason === "object"
          ? "older"
          : RETRIES.has(reason)
            ? "retry"
            : null,
    };
  return state.subscriberMayAct === false ||
    (state.personWrite?.refusal ?? null) !== null ||
    accessRefusesSend(verdict)
    ? {
        text: `You have view-only access to this ${noun}.`,
        action: "view-only",
      }
    : null;
}

/**
 * {@link closedField} as one string, so a streamed word draws nothing again.
 * Empty while the field is open.
 */
export function closedFieldKey(
  state: ChatSessionState,
  hostId: string,
  kind: ChatTitleKind,
): string {
  const closed = closedField(state, hostId, kind);
  return closed === null ? "" : JSON.stringify(closed);
}

export function closedFieldOf(key: string): ClosedField | null {
  return key === "" ? null : JSON.parse(key);
}

/** Why an open field cannot send now, or null. */
export function sendRefusal(state: ChatSessionState): string | null {
  if (!state.snapshotLoaded) return "Wait for the chat to load.";
  if (state.connectionStatus !== "open")
    return "Reconnecting to the host — sending is paused";
  if (effectiveChatAccessVerdict(state).kind === "pending")
    return "Checking access. Try again in a moment.";
  return composerHasBlockingApprovals(
    state.pendingApprovals,
    state.pendingFileEditApprovals.length,
  )
    ? "Answer the approval above first."
    : null;
}

/** Whether this person may act in the chat now. */
export function mayAct(state: ChatSessionState): boolean {
  return (
    state.snapshotLoaded &&
    state.connectionStatus === "open" &&
    state.fatalClose === null &&
    state.subscriberMayAct !== false &&
    (state.personWrite?.refusal ?? null) === null &&
    !accessRefusesSend(effectiveChatAccessVerdict(state))
  );
}
