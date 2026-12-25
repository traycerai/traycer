import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import type { OldHistoryCut } from "@/lib/chat/old-history-cut";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ItemOptions, ListItem } from "../items";
import type { Unseen } from "../unseen";
import type { ViewInput } from "../view-rows";

export const MINUTE = 60_000;
/** Noon local time, so a few minutes either side stay on one day. */
export const NOON = new Date(2030, 4, 15, 12, 0, 0).getTime();

export function person(index: number, at: number, sender: string): ChatMessage {
  return { ...makeMessageAt(index, "user", at), senderUserId: sender };
}

/** One array for every copy of a turn, so a copy differs only in its parts. */
const NO_ATTACHMENTS: ChatMessage["attachments"] = [];

export function assistant(
  index: number,
  at: number,
  segments: ReadonlyArray<MessageSegment>,
  running: boolean,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", at),
    segments,
    attachments: NO_ATTACHMENTS,
    runState: running ? "running" : null,
    completedAt: running ? null : at + 1_000,
    persistentMessageId: `record-${index}`,
  };
}

export function prose(
  id: string,
  markdown: string,
  streaming: boolean,
): MessageSegment {
  return { id, kind: "text", markdown, isStreaming: streaming };
}

export function step(id: string): MessageSegment {
  return {
    id,
    kind: "command",
    command: "echo made-up",
    cwd: null,
    exitCode: 0,
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    startedAt: NOON,
    backgroundTask: null,
    parentId: null,
  };
}

export function thought(id: string, markdown: string): MessageSegment {
  return {
    id,
    kind: "reasoning",
    markdown,
    isStreaming: true,
    durationMs: null,
  };
}

export function runningStep(id: string): MessageSegment {
  return {
    id,
    kind: "command",
    command: "echo made-up",
    cwd: null,
    exitCode: null,
    isStreaming: true,
    endState: null,
    stopped: false,
    progress: null,
    startedAt: NOON,
    backgroundTask: null,
    parentId: null,
  };
}

/** A completed send to the person: what Focused draws as a bubble. */
export function sent(id: string, message: string, at: number): MessageSegment {
  return {
    id,
    kind: "tool",
    toolName: "traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: null,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: null,
    startedAt: at,
    durationMs: 1,
    parentId: null,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
  };
}

export function hydrated(model: ChatMessage): TranscriptListRow {
  return {
    kind: "hydrated",
    key: model.id,
    ordinal: null,
    model,
    part: null,
  };
}

export function options(
  focused: boolean,
  cut: OldHistoryCut | null,
): ItemOptions {
  return {
    focused,
    cut,
    timed: false,
    hideReasoning: false,
    backgroundToolBlockIds: new Set(),
    queuePauseReasonSupported: null,
  };
}

const NO_APPROVALS: ReadonlySet<string> = new Set();
const NO_PEERS: ViewInput["exchangePeers"] = new Map();

export function viewInput(
  rendered: ReadonlyArray<ChatMessage>,
  focused: boolean,
  fold: ViewInput["fold"],
): ViewInput {
  return {
    rendered,
    window: null,
    focused,
    fold,
    judgingApprovalIds: NO_APPROVALS,
    exchangePeers: NO_PEERS,
  };
}

export const unseenBetween = (after: number, upTo: number): Unseen => ({
  after,
  upTo,
});

export function kinds(items: ReadonlyArray<ListItem>): ReadonlyArray<string> {
  return items.map(({ kind }) => kind).filter((kind) => kind !== "setup");
}
