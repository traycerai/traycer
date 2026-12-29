/** The conversation the outside-fold suites draw, through the real row models. */
import { renderHook } from "@testing-library/react";
import type { OpenChatQueuedPromptItem } from "@traycer/protocol/host/agent/gui/subscribe";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  ExternalMessageEvent,
  ExternalMessageNote,
  ExternalMessagePlace,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import {
  courierThreadMarks,
  type CourierThreadMarks,
} from "@/components/courier/courier-thread-marks";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import type { OutsideTurnEvents } from "@/components/courier/outside-events";
import { projectActivityTranscript } from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import {
  transcriptListRows,
  transcriptRowsForView,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

export type UserRow = Extract<Message, { role: "user" }>;
export type AssistantRow = Extract<Message, { role: "assistant" }>;
export type ContentBlock = AssistantRow["blocks"][number];
export type ToolCallBlock = Extract<ContentBlock, { type: "tool_call" }>;
type PostStamp = NonNullable<ToolCallBlock["connectorPost"]>;

export const DAY_ONE = new Date(2026, 11, 11, 9, 30).getTime();
export const DAY_TWO = new Date(2026, 11, 12, 9, 30).getTime();

export const DISPLAY: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveUserSenderId: () => null,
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

/** A project in GitLab, by the merge request or issue the message is in. */
export function gitlabPlace(thread: string): ExternalMessagePlace {
  return { ...ENG, id: "42", name: "acme/web", kind: "project", thread };
}

export interface Outside {
  readonly id: string;
  readonly at: number;
  readonly name: string;
  readonly provider: string;
  readonly place: ExternalMessagePlace;
  readonly ended: boolean;
  readonly note: ExternalMessageNote | null;
}

export function priya(id: string, at: number): Outside {
  return {
    id,
    at,
    name: "Priya Shah",
    provider: "slack",
    place: ENG,
    ended: true,
    note: null,
  };
}

const SETTINGS = {
  ultracode: false,
  harnessId: "claude" as const,
  model: "claude-sonnet",
  permissionMode: "supervised" as const,
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular" as const,
  profileId: null,
};

export function outsideDelivery(
  id: string,
  deliveryId: string,
  provider: string,
) {
  const source = outsideRow({
    ...priya(id, DAY_ONE),
    provider,
    ended: false,
    place: { ...ENG, name: "#release" },
  });
  if (source.message.kind !== "external")
    throw new Error("expected an external service message");
  return { ...source.message, deliveryId };
}

export function queuedOutside(
  id: string,
  deliveryId: string,
  provider: string,
  at: number,
): OpenChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${id}`,
    messageId: id,
    message: outsideDelivery(id, deliveryId, provider),
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "paused",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: at,
    updatedAt: at,
  };
}

export function outsideRow(input: Outside): UserRow {
  const message: Extract<UserRow["message"], { kind: "external" }> = {
    kind: "external",
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: input.id }] },
      ],
    },
    sender: { displayName: input.name, provider: input.provider },
    replyable: true,
    late: false,
    place: { ...input.place, message: input.id },
    ...(input.note === null ? {} : { note: input.note }),
  };
  return {
    role: "user",
    messageId: input.id,
    sender: { type: "user", userId: "owner-1" },
    message: input.ended ? { ...message, ended: true } : message,
    timestamp: input.at,
    sessionAnchor: null,
  };
}

/** An issue a trigger brought: from a service, in no place, and never ended. */
export function eventRow(
  id: string,
  at: number,
  named: Pick<ExternalMessageEvent, "title" | "reference">,
): UserRow {
  const row = outsideRow({ ...priya(id, at), ended: false });
  return {
    ...row,
    message: {
      kind: "external",
      content: row.message.content,
      sender: { displayName: null, provider: "sentry" },
      replyable: false,
      late: false,
      event: { ...named, url: null, facts: [], triggers: [], batch: null },
    },
  };
}

export function issueRow(id: string, at: number, reference: string): UserRow {
  return eventRow(id, at, { title: "TypeError in checkout", reference });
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

export function agentRow(id: string, at: number): UserRow {
  return {
    role: "user",
    messageId: id,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "parent-agent",
      displayName: "Parent agent",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    message: {
      kind: "agent",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: id }] }],
      },
      fromAgentId: "parent-agent",
      senderTitle: "Parent agent",
      senderHarnessId: "claude",
      reply: { expectsReply: false },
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
  readonly waitingPersonSends?: ReadonlyArray<OpenChatQueuedPromptItem>;
}

/** What the reader chose and sees, and how the issues were last drawn. */
export interface Reading {
  readonly open: ReadonlyArray<string>;
}

export const EVERYTHING = (): boolean => true;

export const IDLE: Run = { events: [], activeTurn: null };

/** A chat's first draw, with nothing closed. */
export function draw(
  messages: ReadonlyArray<Message>,
  open: ReadonlyArray<string>,
  withRows: (
    rows: ReadonlyArray<TranscriptListRow>,
  ) => ReadonlyArray<TranscriptListRow>,
): Drawn {
  return drawRun(messages, IDLE, open, withRows);
}

/** The draw after `previous`, of `messages` with everything on the screen. */
export function redraw(
  _previous: Drawn,
  messages: ReadonlyArray<Message>,
): Drawn {
  return drawAs(
    messages,
    IDLE,
    {
      open: [],
    },
    asListed,
  );
}

export interface Drawn extends FoldedOutsideRows {
  /** Every loaded row, those the bot's conversation leaves out too. */
  readonly rendered: ReadonlyArray<ChatMessage>;
  /** The list before any fold. */
  readonly listed: ReadonlyArray<TranscriptListRow>;
}

export function renderedInput(
  messages: ReadonlyArray<Message>,
  run: Run,
): RenderedMessagesInput {
  return {
    messages,
    events: run.events,
    rowContext: {},
    waitingPersonSends: run.waitingPersonSends ?? [],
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

/** {@link draw}, of turns the computer tells of. */
export function drawRun(
  messages: ReadonlyArray<Message>,
  run: Run,
  open: ReadonlyArray<string>,
  withRows: (
    rows: ReadonlyArray<TranscriptListRow>,
  ) => ReadonlyArray<TranscriptListRow>,
): Drawn {
  return drawAs(
    messages,
    run,
    {
      open,
    },
    withRows,
  );
}

/** The list a bot's conversation draws, as `ChatMessages` derives it. */
export function drawAs(
  messages: ReadonlyArray<Message>,
  run: Run,
  reading: Reading,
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
        rendered: projectActivityTranscript({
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
  return drawWithTurnEvents(
    rendered,
    listed,
    outsideTurnEvents(rendered),
    reading.open,
  );
}

export function drawWithTurnEvents(
  rendered: ReadonlyArray<ChatMessage>,
  listed: ReadonlyArray<TranscriptListRow>,
  turnEvents: OutsideTurnEvents,
  opened: ReadonlyArray<string>,
): Drawn {
  return {
    rendered,
    listed,
    ...foldOutsideActivity({
      rows: listed,
      turnEvents,
      skeleton: [],
      opened: new Set(opened),
    }),
  };
}

export function drawWorker(
  messages: ReadonlyArray<Message>,
  opened: ReadonlyArray<string>,
): Drawn {
  const rendered = renderRows(messages, IDLE);
  const listed = transcriptRowsForView(
    transcriptListRows({
      window: null,
      rendered,
      projected: rendered,
      splitLongTurns: true,
      oldHistory: null,
    }),
    null,
  );
  return drawWithTurnEvents(
    rendered,
    listed,
    outsideTurnEvents(rendered),
    opened,
  );
}

export function asListed(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyArray<TranscriptListRow> {
  return rows;
}

/** Where the New line goes and what it counts, everything after `after` being unseen. */
export function marksSince(
  rows: ReadonlyArray<TranscriptListRow>,
  after: number,
): CourierThreadMarks {
  return courierThreadMarks(rows, {
    now: DAY_TWO,
    unseen: { after, upTo: DAY_TWO },
    greetedAt: null,
    teamChat: true,
    group: false,
    authors: null,
    viewerUserId: null,
    ownerUserId: null,
  });
}

export function unreadSince(
  rows: ReadonlyArray<TranscriptListRow>,
  after: number,
): { readonly from: string | null; readonly count: number } {
  const marks = marksSince(rows, after);
  return { from: marks.unreadFrom, count: marks.unreadCount };
}

/** The rows the list is handed for `messages`, as `useRenderedMessages` makes them. */
export function renderRows(messages: ReadonlyArray<Message>, run: Run) {
  const input = renderedInput(messages, run);
  return renderHook(() => useRenderedMessages(input, DISPLAY)).result.current;
}
