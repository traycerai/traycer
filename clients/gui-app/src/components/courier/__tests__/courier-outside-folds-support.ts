/** The conversation the outside-fold suites draw, through the real row models. */
import { renderHook } from "@testing-library/react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  ExternalMessageNote,
  ExternalMessagePlace,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  foldOutsideExchanges,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import {
  transcriptListRows,
  transcriptRowsForView,
  type OutsideFoldHead,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

export type UserRow = Extract<Message, { role: "user" }>;
export type AssistantRow = Extract<Message, { role: "assistant" }>;
export type ContentBlock = AssistantRow["blocks"][number];
export type ToolCallBlock = Extract<ContentBlock, { type: "tool_call" }>;
type PostStamp = NonNullable<ToolCallBlock["connectorPost"]>;

export const DAY_ONE = new Date(2026, 11, 11, 9, 30).getTime();
export const DAY_TWO = new Date(2026, 11, 12, 9, 30).getTime();

const DISPLAY: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Reviewer",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

export const ENG: ExternalMessagePlace = {
  id: "C-eng",
  name: "#eng",
  kind: "public",
  shared: false,
  thread: null,
  threadTitle: null,
  message: "vendor-1",
  asked: true,
  url: null,
  botsInARow: null,
};

export const ALERTS: ExternalMessagePlace = {
  ...ENG,
  id: "C-alerts",
  name: "#sentry-alerts",
};

export interface Outside {
  readonly id: string;
  readonly at: number;
  readonly name: string;
  readonly place: ExternalMessagePlace;
  readonly ended: boolean;
  readonly note: ExternalMessageNote | null;
}

export function priya(id: string, at: number): Outside {
  return {
    id,
    at,
    name: "Priya Shah",
    place: ENG,
    ended: true,
    note: null,
  };
}

export function outsideRow(input: Outside): UserRow {
  return {
    role: "user",
    messageId: input.id,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "external",
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: input.id }] },
        ],
      },
      sender: { displayName: input.name, provider: "slack" },
      replyable: true,
      late: false,
      place: input.place,
      ...(input.note === null ? {} : { note: input.note }),
      ...(input.ended ? { ended: true as const } : {}),
    },
    timestamp: input.at,
    sessionAnchor: null,
  };
}

export function ownerRow(id: string, at: number): UserRow {
  return {
    role: "user",
    messageId: id,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: id }] }],
      },
      browserAnnotations: [],
    },
    timestamp: at,
    sessionAnchor: null,
  };
}

export function turn(
  turnId: string,
  at: number,
  blocks: ReadonlyArray<ContentBlock>,
): AssistantRow {
  return {
    role: "assistant",
    messageId: turnId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "bot-1",
      displayName: "Reviewer",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [...blocks],
    startedAt: at,
    timestamp: at,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

export function call(blockId: string, at: number): ToolCallBlock {
  return {
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp: at,
    toolName: "tool",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    request: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    startedAt: at,
    endedAt: at,
    stopped: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    sandbox: null,
  };
}

/** A send to the person that names `event`, or no message when it is `null`. */
export function reply(
  blockId: string,
  at: number,
  event: string | null,
): ToolCallBlock {
  return {
    ...call(blockId, at),
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: blockId,
      responseId: null,
      expectReply: false,
    },
    ...(event === null ? {} : { answersEvent: { messageId: event } }),
  };
}

/** The bot's own words, which it sent nowhere, on `event` or naming none. */
export function words(
  blockId: string,
  at: number,
  event: string | null,
): ContentBlock {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp: at,
    text: blockId,
    providerNotice: null,
    ...(event === null ? {} : { answersEvent: { messageId: event } }),
  };
}

export function post(
  blockId: string,
  at: number,
  event: string | null,
  stamp: Pick<PostStamp, "status" | "cause" | "dismissed">,
): ToolCallBlock {
  return {
    ...call(blockId, at),
    toolName: "traycer_post",
    connectorPost: {
      sendId: blockId,
      provider: "slack",
      place: { id: "C-eng", name: "#eng", kind: "public" },
      thread: null,
      reason: null,
      text: blockId,
      files: [],
      url: null,
      ...stamp,
    },
    ...(event === null ? {} : { answersEvent: { messageId: event } }),
  };
}

export function posted(
  blockId: string,
  at: number,
  event: string | null,
): ToolCallBlock {
  return post(blockId, at, event, {
    status: "posted",
    cause: null,
    dismissed: false,
  });
}

/** What the computer says of the turns, beside the messages. */
export interface Run {
  readonly events: RenderedMessagesInput["events"];
  readonly activeTurn: RenderedMessagesInput["activeTurn"];
}

export function draw(
  messages: ReadonlyArray<Message>,
  open: ReadonlyArray<string>,
  withRows: (
    rows: ReadonlyArray<TranscriptListRow>,
  ) => ReadonlyArray<TranscriptListRow>,
): Drawn {
  return drawRun(messages, { events: [], activeTurn: null }, open, withRows);
}

export interface Drawn extends FoldedOutsideRows {
  /** The list before any fold. */
  readonly listed: ReadonlyArray<TranscriptListRow>;
}

/** The list a bot's conversation draws, as `ChatMessages` derives it. */
function renderedInput(
  messages: ReadonlyArray<Message>,
  run: Run,
): RenderedMessagesInput {
  return {
    messages,
    events: run.events,
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: run.activeTurn,
    runStatus: run.activeTurn === null ? "idle" : "running",
    setupCardWindows: [],
    epicId: "epic-outside",
    ownerId: "owner-1",
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
}

export function drawRun(
  messages: ReadonlyArray<Message>,
  run: Run,
  open: ReadonlyArray<string>,
  withRows: (
    rows: ReadonlyArray<TranscriptListRow>,
  ) => ReadonlyArray<TranscriptListRow>,
): Drawn {
  const input = renderedInput(messages, run);
  const { result } = renderHook(() => useRenderedMessages(input, DISPLAY));
  const rendered = result.current;
  const listed = withRows(
    transcriptRowsForView(
      transcriptListRows({
        window: null,
        rendered: projectCourierTranscript({
          exchangePeers: NO_EXCHANGE_PEERS,
          messages: rendered,
          judgingApprovalIds: new Set(),
        }),
        projected: rendered,
        splitLongTurns: true,
        oldHistory: null,
      }),
      null,
    ),
  );
  return {
    listed,
    ...foldOutsideExchanges({
      rows: listed,
      turnEvents: outsideTurnEvents(rendered),
      openEvents: new Set(open),
    }),
  };
}

export function asListed(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyArray<TranscriptListRow> {
  return rows;
}

export function dividerWords(head: OutsideFoldHead): string {
  const words = `${head.label} · ${String(head.count)}`;
  return head.open ? `(${words})` : `[${words}]`;
}

/**
 * One line per item: the row and part it draws, then what a fold draws around
 * it: `[label · count]` closed, `(label · count)` open, and `end`.
 */
export function shape(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyArray<string> {
  return rows.map((row) => {
    if (row.kind !== "hydrated") return row.kind;
    const id =
      row.part === null
        ? row.model.id
        : `${row.model.id}#${String(row.part.index)}`;
    const head = row.outsideFold?.head ?? null;
    const divider = head === null ? "" : ` ${dividerWords(head)}`;
    return `${id}${divider}${row.outsideFold?.end === true ? " end" : ""}`;
  });
}

/** The rows the list is handed for `messages`, as `useRenderedMessages` makes them. */
export function renderRows(messages: ReadonlyArray<Message>, run: Run) {
  const input = renderedInput(messages, run);
  return renderHook(() => useRenderedMessages(input, DISPLAY)).result.current;
}
