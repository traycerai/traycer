import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { withholdPersonReactionRows } from "@/components/chat/chat-special-segment";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import type { OpeningChat } from "@/components/epic-canvas/renderers/chat-tile-opening";
import { useOpeningSessionState } from "@/components/epic-canvas/renderers/opening-session";
import {
  liveChatPartIndex,
  settledText,
} from "@/components/epic-canvas/renderers/opening-text";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import {
  startedMessageDeliveryId,
  withdrawnMessageDeliveryId,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { segmentsShownInTranscript } from "@/stores/chats/hidden-transcript-notices";
import {
  useRenderedMessages,
  type OpeningRows,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

export interface OpeningReply {
  /** The chat's rows with the reply so far, or `null` with none to draw. */
  readonly rows: ReadonlyArray<ChatMessage> | null;
  /** The chat holds something only the live chat can draw or answer. */
  readonly needsLiveChat: boolean;
}

const NO_IDS: ReadonlySet<string> = new Set();
const NO_SETUP_CARDS: ReadonlyArray<never> = [];
const NO_REPLY: OpeningReply = { rows: null, needsLiveChat: false };
const NO_SESSION_ROWS = {
  messages: [],
  events: [],
  transcriptRowContext: {},
  pendingUserMessages: [],
  pendingTurn: null,
  turnObservedAt: undefined,
  messageDelivery: null,
  liveAssistantMessage: null,
  activeTurn: null,
  rowStatus: "idle",
} as const;

/**
 * The reply as far as an opening can draw it: its text, up to the first part
 * of another kind. Thinking, tool calls and cards read what only the live
 * chat provides. An opening draws one message and its reply, so a chat that
 * holds earlier messages is left to the live chat too.
 */
export function useOpeningReply(input: {
  readonly session: ChatSessionStoreHandle | null;
  readonly chat: OpeningChat;
  readonly opening: OpeningRows | null;
  readonly courierSkin: boolean;
  readonly displayContext: RenderedMessagesDisplayContext;
}): OpeningReply {
  const { session, chat, opening, courierSkin, displayContext } = input;
  const openingId = opening?.message.messageId ?? null;
  const reply = useOpeningSessionState(
    session,
    useShallow((state) => replyFields(state, openingId)),
  );
  const asksForLiveChat = useOpeningSessionState(session, needsAnswer);
  const {
    messages,
    events,
    transcriptRowContext,
    pendingUserMessages,
    pendingTurn,
    turnObservedAt,
    messageDelivery,
    liveAssistantMessage,
    activeTurn,
    rowStatus,
  } = reply ?? NO_SESSION_ROWS;
  const rendered = useRenderedMessages(
    {
      messages,
      events,
      rowContext: transcriptRowContext,
      setupCardWindows: NO_SETUP_CARDS,
      pendingUserMessages,
      pendingTurn,
      turnObservedAt,
      queuedPromptMessageIds: NO_IDS,
      unansweredSendIds: NO_IDS,
      withdrawnMessageId: withdrawnMessageDeliveryId(messageDelivery),
      startedMessageId: startedMessageDeliveryId(messageDelivery),
      opening,
      liveAssistantMessage,
      activeTurn,
      runStatus: rowStatus,
      epicId: chat.epicId,
      ownerId: chat.chatId,
      ownerKind: "chat",
      viewTabId: "",
    },
    displayContext,
  );
  const begun = reply !== null;
  const inOpenTask = useMaybeOpenEpicHandle() !== null;
  const drawn = useMemo(
    () =>
      begun ? plainReply({ rendered, courierSkin, inOpenTask }) : NO_REPLY,
    [begun, courierSkin, inOpenTask, rendered],
  );
  return useMemo(
    () => ({
      rows: drawn.rows,
      needsLiveChat: asksForLiveChat || drawn.needsLiveChat,
    }),
    [asksForLiveChat, drawn],
  );
}

/** What the reply's rows are built from, once there is a reply. */
function replyFields(state: ChatSessionState | null, openingId: string | null) {
  if (state === null || openingId === null || !state.snapshotLoaded)
    return null;
  const { messages, liveAssistantMessage } = state;
  const begun =
    liveAssistantMessage !== null ||
    messages.some((message) => message.role === "assistant");
  if (!begun || (messages.length > 0 && messages[0].messageId !== openingId))
    return null;
  return {
    messages,
    events: state.events,
    transcriptRowContext: state.transcriptRowContext,
    pendingUserMessages: state.pendingUserMessages,
    pendingTurn: state.pendingTurn ?? null,
    turnObservedAt: state.turnObservedAt,
    messageDelivery: state.messageDelivery,
    liveAssistantMessage,
    activeTurn: state.activeTurn,
    rowStatus:
      resolvedTurnStatus(
        { ...state, queueTurnContinuity: false },
        composerTurnStatus(state.runStatus),
      ) ?? "idle",
  } as const;
}

/**
 * Whether the chat asks the person something, was closed for good, or has
 * taken the first message back, whose text the live chat returns to the box.
 */
function needsAnswer(state: ChatSessionState | null): boolean {
  return (
    state !== null &&
    (state.fatalClose !== null ||
      withdrawnMessageDeliveryId(state.messageDelivery) !== null ||
      state.pendingApprovals.length > 0 ||
      state.pendingFileEditApprovals.length > 0 ||
      state.pendingInterviews.length > 0)
  );
}

/**
 * The rows up to the first part of a reply that is not text, or that only the
 * live chat draws as it stays (`openingText`).
 */
function plainReply(input: {
  readonly rendered: ReadonlyArray<ChatMessage>;
  readonly courierSkin: boolean;
  readonly inOpenTask: boolean;
}): OpeningReply {
  const { rendered, courierSkin, inOpenTask } = input;
  const rows = withholdPersonReactionRows(
    courierSkin
      ? projectCourierTranscript({
          messages: rendered,
          judgingApprovalIds: NO_IDS,
          exchangePeers: NO_EXCHANGE_PEERS,
        })
      : rendered,
  );
  const drawn: ChatMessage[] = [];
  let begun = false;
  let drawsReply = false;
  let needsLiveChat = false;
  for (const row of rows) {
    if (row.role === "user") {
      drawn.push(row);
      continue;
    }
    if (row.role === "system") needsLiveChat = true;
    if (needsLiveChat) continue;
    const segments = segmentsShownInTranscript(row.segments, null);
    const { shown, whole } = openingParts({
      segments,
      courierSkin,
      inOpenTask,
    });
    begun ||= segments.some(hasWords);
    needsLiveChat = !whole;
    if (!shown.some(hasWords)) continue;
    drawsReply = true;
    const asItIs =
      whole && shown.every((segment, index) => segment === segments[index]);
    drawn.push(asItIs ? row : { ...row, segments: shown });
  }
  return {
    rows: drawsReply ? drawn : null,
    needsLiveChat: needsLiveChat || (!begun && rendered.some(holdsReply)),
  };
}

type TextPart = Extract<MessageSegment, { readonly kind: "text" }>;

/** A reply's parts as far as an opening draws them, and whether that is all. */
function openingParts(input: {
  readonly segments: ReadonlyArray<MessageSegment>;
  readonly courierSkin: boolean;
  readonly inOpenTask: boolean;
}): { readonly shown: MessageSegment[]; readonly whole: boolean } {
  const shown: MessageSegment[] = [];
  for (const segment of input.segments) {
    if (!isPlainText(segment)) return { shown, whole: false };
    const { markdown, whole } = openingText(segment, input.inOpenTask);
    // A bot's message is one bubble, which would grow as the rest arrives.
    if (whole || !input.courierSkin)
      shown.push(
        markdown === segment.markdown ? segment : { ...segment, markdown },
      );
    if (!whole) return { shown, whole };
  }
  return { shown, whole: true };
}

/** What of a text an opening draws as the live chat does, and if that is all. */
function openingText(
  segment: TextPart,
  inOpenTask: boolean,
): { readonly markdown: string; readonly whole: boolean } {
  const markdown = segment.isStreaming
    ? settledText(segment.markdown)
    : segment.markdown;
  const end = liveChatPartIndex(markdown, inOpenTask);
  return end === -1
    ? { markdown, whole: true }
    : { markdown: settledText(markdown.slice(0, end)), whole: false };
}

/**
 * Whether a row holds any of the reply, drawn or not. A bot's Focused view
 * draws nothing of what the bot thinks or writes for itself, and each piece of
 * it restarts a live chat that is being built in slices.
 */
function holdsReply(row: ChatMessage): boolean {
  return (
    row.role === "assistant" &&
    segmentsShownInTranscript(row.segments, null).some(
      (segment) => !isPlainText(segment) || hasWords(segment),
    )
  );
}

function isPlainText(segment: MessageSegment): segment is TextPart {
  return (
    segment.kind === "text" &&
    segment.browserSession === undefined &&
    segment.externalReply === undefined
  );
}

function hasWords(segment: MessageSegment): boolean {
  return segment.kind === "text" && segment.markdown.trim() !== "";
}
