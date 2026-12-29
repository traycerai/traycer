import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  courierSegmentKey,
  courierThreadMarks,
  type CourierThreadMarks,
} from "@/components/courier/courier-thread-marks";
import { courierDayClockLabel } from "@/components/courier/courier-time-label";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { courierThreadSummary } from "@/components/courier/courier-thread-summary";
import { threadPreviewLine, threadPreviewTitle } from "@/lib/bots-in-tasks";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

const DISPLAY: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Bot",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

type UserRow = Extract<Message, { role: "user" }>;
type AssistantRow = Extract<Message, { role: "assistant" }>;
type ContentBlock = AssistantRow["blocks"][number];
type TextBlock = Extract<ContentBlock, { type: "text" }>;
type ToolCallBlock = Extract<ContentBlock, { type: "tool_call" }>;

function externalMessage(input: {
  readonly messageId: string;
  readonly timestamp: number;
  readonly occurredAt: number | undefined;
  readonly late: boolean;
  readonly displayName: string;
}): UserRow {
  return externalRow({
    messageId: input.messageId,
    timestamp: input.timestamp,
    occurredAt: input.occurredAt,
    late: input.late,
    displayName: input.displayName,
    content: CONTENT,
  });
}

function externalFilesMessage(input: {
  readonly messageId: string;
  readonly timestamp: number;
  readonly occurredAt: number;
  readonly displayName: string;
  readonly files: ReadonlyArray<{
    readonly id: string;
    readonly fileName: string;
  }>;
}): UserRow {
  return externalRow({
    messageId: input.messageId,
    timestamp: input.timestamp,
    occurredAt: input.occurredAt,
    late: true,
    displayName: input.displayName,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: input.files.map((file) => ({
            type: "externalUnavailableAttachment",
            attrs: {
              id: file.id,
              fileName: file.fileName,
              mediaType: "application/octet-stream",
              size: null,
              availability: "unavailable",
            },
          })),
        },
      ],
    },
  });
}

function heldFileAttachment(id: string, fileName: string): JsonContent {
  return {
    type: "fileAttachment",
    attrs: {
      id,
      hash: "ab".repeat(32),
      fileName,
      mediaType: "application/pdf",
      size: 12,
    },
  };
}

function unavailableFile(id: string, fileName: string): JsonContent {
  return {
    type: "externalUnavailableAttachment",
    attrs: {
      id,
      fileName,
      mediaType: "application/octet-stream",
      size: null,
      availability: "unavailable",
    },
  };
}

function externalMixedAttachmentMessage(input: {
  readonly messageId: string;
  readonly timestamp: number;
  readonly occurredAt: number;
  readonly displayName: string;
}): UserRow {
  return externalRow({
    messageId: input.messageId,
    timestamp: input.timestamp,
    occurredAt: input.occurredAt,
    late: true,
    displayName: input.displayName,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            unavailableFile("missing-a", "report.pdf"),
            heldFileAttachment("held-file", "kept.pdf"),
            unavailableFile("missing-b", "notes.txt"),
          ],
        },
      ],
    },
  });
}

function externalOrdinaryFilesMessage(input: {
  readonly messageId: string;
  readonly timestamp: number;
  readonly occurredAt: number;
  readonly displayName: string;
}): UserRow {
  return externalRow({
    messageId: input.messageId,
    timestamp: input.timestamp,
    occurredAt: input.occurredAt,
    late: false,
    displayName: input.displayName,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            heldFileAttachment("ordinary-a", "a.pdf"),
            heldFileAttachment("ordinary-b", "b.pdf"),
          ],
        },
      ],
    },
  });
}

function externalHeldFileMessage(input: {
  readonly messageId: string;
  readonly timestamp: number;
  readonly occurredAt: number;
  readonly displayName: string;
}): UserRow {
  return externalRow({
    messageId: input.messageId,
    timestamp: input.timestamp,
    occurredAt: input.occurredAt,
    late: false,
    displayName: input.displayName,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "fileAttachment",
              attrs: {
                id: "held-file",
                hash: "ab".repeat(32),
                fileName: "kept.pdf",
                mediaType: "application/pdf",
                size: 12,
              },
            },
          ],
        },
      ],
    },
  });
}

function externalRow(input: {
  readonly messageId: string;
  readonly timestamp: number;
  readonly occurredAt: number | undefined;
  readonly late: boolean;
  readonly displayName: string;
  readonly content: JsonContent;
}): UserRow {
  return {
    role: "user",
    messageId: input.messageId,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "external",
      content: input.content,
      sender: { displayName: input.displayName, provider: "slack" },
      replyable: true,
      late: input.late,
      ...(input.occurredAt === undefined
        ? {}
        : { occurredAt: input.occurredAt }),
    },
    timestamp: input.timestamp,
    sessionAnchor: null,
  };
}

function renderMessages(
  messages: ReadonlyArray<Message>,
): ReadonlyArray<ChatMessage> {
  const input = renderedMessagesInput(messages);
  const { result } = renderHook(() => useRenderedMessages(input, DISPLAY));
  return result.current;
}

function renderedMessagesInput(
  messages: ReadonlyArray<Message>,
): RenderedMessagesInput {
  return {
    messages,
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: "epic-external",
    ownerId: "owner-1",
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
}

function assistantMessage(blocks: ReadonlyArray<ContentBlock>): AssistantRow {
  return {
    role: "assistant",
    messageId: "assistant-external",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "bot-1",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [...blocks],
    startedAt: 1_000,
    timestamp: 1_000,
    turnId: "turn-external",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function externalReplyTextBlock(input: {
  readonly blockId: string;
  readonly timestamp: number;
  readonly text: string;
  readonly externalReply: ExternalReplyStamp | undefined;
}): TextBlock {
  return {
    type: "text",
    blockId: input.blockId,
    status: "completed",
    timestamp: input.timestamp,
    text: input.text,
    providerNotice: null,
    ...(input.externalReply === undefined
      ? {}
      : { externalReply: input.externalReply }),
  };
}

function externalReplyToolCallBlock(
  externalReply: ExternalReplyStamp,
): ToolCallBlock {
  return {
    type: "tool_call",
    blockId: "external-tool-call",
    status: "completed",
    timestamp: 5_200,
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
    startedAt: 4_900,
    endedAt: 5_200,
    stopped: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    sandbox: null,
    externalReply,
  };
}

describe("rendered external messages", () => {
  it("keeps admission order while exposing vendor time and suppressing late status", () => {
    const first = externalMessage({
      messageId: "external-first",
      timestamp: 2_000,
      occurredAt: 1_800,
      late: false,
      displayName: "Ada",
    });
    const laterArrival = externalMessage({
      messageId: "external-later-arrival",
      timestamp: 3_000,
      occurredAt: 1_600,
      late: true,
      displayName: "Ada",
    });

    const rows = renderMessages([laterArrival, first]);

    expect(
      rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        sentAt: row.sentAt,
        occurredAt: row.externalMessage?.occurredAt,
      })),
    ).toEqual([
      {
        id: first.messageId,
        createdAt: first.timestamp,
        sentAt: undefined,
        occurredAt: 1_800,
      },
      {
        id: laterArrival.messageId,
        createdAt: laterArrival.timestamp,
        sentAt: undefined,
        occurredAt: 1_600,
      },
    ]);
    const laterRow = rows.at(1);
    if (laterRow === undefined) throw new Error("expected the later row");
    expect(laterRow.externalMessage?.late).toBe(true);
    expect(laterRow.statusLabel).toBeNull();
  });

  it("leaves sentAt unset when occurredAt is absent", () => {
    const row = externalMessage({
      messageId: "external-without-vendor-time",
      timestamp: 4_200,
      occurredAt: undefined,
      late: false,
      displayName: "Ada",
    });

    expect(
      renderMessages([row]).map(
        ({ createdAt, sentAt, externalMessage: external }) => ({
          createdAt,
          sentAt,
          occurredAt: external?.occurredAt,
        }),
      ),
    ).toEqual([{ createdAt: 4_200, sentAt: undefined, occurredAt: undefined }]);
  });

  it("keeps stamped text blocks, including empty recovery text, and drops empty unstamped text", () => {
    const recoveryStamp: ExternalReplyStamp = {
      sendId: "recovery-send",
      status: "queued",
    };
    const row = assistantMessage([
      externalReplyTextBlock({
        blockId: "recovery-text",
        timestamp: 5_000,
        text: "Recovered delivery.",
        externalReply: recoveryStamp,
      }),
      externalReplyTextBlock({
        blockId: "empty-recovery-text",
        timestamp: 5_100,
        text: "",
        externalReply: recoveryStamp,
      }),
      externalReplyTextBlock({
        blockId: "empty-ordinary-text",
        timestamp: 5_200,
        text: "",
        externalReply: undefined,
      }),
    ]);

    const assistant = renderMessages([row]).find(
      (message) => message.role === "assistant",
    );
    if (assistant === undefined) throw new Error("expected the assistant row");

    expect(assistant.segments).toMatchObject([
      {
        id: "recovery-text",
        kind: "text",
        markdown: "Recovered delivery.",
        externalReply: recoveryStamp,
        sentAt: 5_000,
        isStreaming: false,
      },
      {
        id: "empty-recovery-text",
        kind: "text",
        markdown: "",
        externalReply: recoveryStamp,
        sentAt: 5_100,
        isStreaming: false,
      },
    ]);
  });

  it("carries a tool-call external reply stamp onto the rendered tool segment", () => {
    const stamp: ExternalReplyStamp = {
      sendId: "tool-send",
      status: "refused",
    };
    const assistant = renderMessages([
      assistantMessage([externalReplyToolCallBlock(stamp)]),
    ]).find((message) => message.role === "assistant");

    expect(assistant?.segments).toMatchObject([
      { id: "external-tool-call", kind: "tool", externalReply: stamp },
    ]);
  });

  it.each<{
    readonly kind: string;
    readonly block: (answered: boolean) => ContentBlock;
  }>([
    {
      kind: "text",
      block: (answered) => ({
        ...externalReplyTextBlock({
          blockId: "settled",
          timestamp: 7_200,
          text: "Nobody got this.",
          externalReply: undefined,
        }),
        ...(answered ? { answersEvent: { messageId: "ask" } } : {}),
      }),
    },
    {
      kind: "interview",
      block: (answered) => ({
        type: "interview",
        blockId: "settled",
        status: "completed",
        timestamp: 7_200,
        toolName: "AskUserQuestion",
        title: null,
        description: null,
        questions: [],
        answers: [],
        error: null,
        metadata: null,
        outcome: "answered",
        draftAnswers: [],
        settlement: null,
        diagnostics: [],
        delivery: null,
        settlementExtensions: {},
        ...(answered ? { answersEvent: { messageId: "ask" } } : {}),
      }),
    },
  ])(
    "hands a settled $kind block the message it answers, stamped later",
    ({ block }) => {
      const { result, rerender } = renderHook(
        ({ message }) =>
          useRenderedMessages(renderedMessagesInput([message]), DISPLAY),
        { initialProps: { message: assistantMessage([block(false)]) } },
      );

      rerender({ message: assistantMessage([block(true)]) });

      expect(
        result.current.find((row) => row.role === "assistant")?.segments,
      ).toMatchObject([{ id: "settled", answersEvent: { messageId: "ask" } }]);
    },
  );

  it("updates only reply status at the same text block timestamp", () => {
    const messageWithStatus = (
      status: ExternalReplyStamp["status"],
    ): AssistantRow =>
      assistantMessage([
        externalReplyTextBlock({
          blockId: "same-recovery-block",
          timestamp: 7_200,
          text: "Delivery result.",
          externalReply: { sendId: "same-send", status },
        }),
      ]);
    const initialProps = { message: messageWithStatus("queued") };
    const { result, rerender } = renderHook(
      ({ message }) =>
        useRenderedMessages(renderedMessagesInput([message]), DISPLAY),
      { initialProps },
    );
    const queued = result.current.find((row) => row.role === "assistant")
      ?.segments[0];
    expect(queued).toMatchObject({
      id: "same-recovery-block",
      externalReply: { sendId: "same-send", status: "queued" },
      sentAt: 7_200,
    });

    rerender({ message: messageWithStatus("refused") });
    const refused = result.current.find((row) => row.role === "assistant")
      ?.segments[0];
    expect(refused).toMatchObject({
      id: "same-recovery-block",
      externalReply: { sendId: "same-send", status: "refused" },
      sentAt: 7_200,
    });
    expect(refused).not.toBe(queued);
  });

  it("keeps Courier day order, bubble time and the seen mark on admission time", () => {
    const todayAt10 = new Date(2026, 11, 12, 10, 0, 0, 0).getTime();
    const admittedAt = new Date(2026, 11, 12, 10, 5, 0, 0).getTime();
    const laterAt = new Date(2026, 11, 12, 10, 6, 0, 0).getTime();
    const yesterdayAt23 = new Date(2026, 11, 11, 23, 0, 0, 0).getTime();
    const tomorrowAt15 = new Date(2026, 11, 13, 15, 0, 0, 0).getTime();
    const earlier = assistantAt("assistant-earlier", todayAt10, [
      externalReplyTextBlock({
        blockId: "earlier-text",
        timestamp: todayAt10,
        text: "Earlier reply.",
        externalReply: { sendId: "earlier-send", status: "posted" },
      }),
    ]);
    const later = assistantAt("assistant-later", laterAt, [
      externalReplyTextBlock({
        blockId: "later-text",
        timestamp: laterAt,
        text: "Later reply.",
        externalReply: { sendId: "later-send", status: "posted" },
      }),
    ]);
    const lateEvent = externalMessage({
      messageId: "external-late",
      timestamp: admittedAt,
      occurredAt: yesterdayAt23,
      late: true,
      displayName: "Ada",
    });
    const futureEvent = externalMessage({
      messageId: "external-future",
      timestamp: admittedAt,
      occurredAt: tomorrowAt15,
      late: false,
      displayName: "Ada",
    });

    const late = marksFor([earlier, lateEvent, later], null);
    expect([...late.marks.dayBefore.values()]).toEqual(["Today"]);
    expect(bubbleLabel(late, "later-text")).toBe(
      courierDayClockLabel(laterAt, laterAt),
    );

    const future = marksFor([earlier, futureEvent, later], {
      after: admittedAt,
      upTo: laterAt,
    });
    expect(bubbleLabel(future, "later-text")).toBe(
      courierDayClockLabel(laterAt, laterAt),
    );
    expect(bubbleLabel(future, "later-text")).not.toBe(
      courierDayClockLabel(tomorrowAt15, laterAt),
    );
    expect(future.marks.unreadFrom).toBe(rowKeyOf(future.rows, "later-text"));
  });

  it("times an external person bubble by the vendor, leaving the day, the floor and the seen mark on admission time", () => {
    const todayAt10 = new Date(2026, 11, 12, 10, 0, 0, 0).getTime();
    const admittedAt = new Date(2026, 11, 12, 10, 5, 0, 0).getTime();
    const laterAt = new Date(2026, 11, 12, 10, 6, 0, 0).getTime();
    const yesterdayAt23 = new Date(2026, 11, 11, 23, 0, 0, 0).getTime();
    const earlier = assistantAt("assistant-earlier", todayAt10, [
      externalReplyTextBlock({
        blockId: "earlier-text",
        timestamp: todayAt10,
        text: "Earlier reply.",
        externalReply: { sendId: "earlier-send", status: "posted" },
      }),
    ]);
    const later = assistantAt("assistant-later", laterAt, [
      externalReplyTextBlock({
        blockId: "later-text",
        timestamp: laterAt,
        text: "Later reply.",
        externalReply: { sendId: "later-send", status: "posted" },
      }),
    ]);
    const lateEvent = externalMessage({
      messageId: "external-late",
      timestamp: admittedAt,
      occurredAt: yesterdayAt23,
      late: true,
      displayName: "Ada",
    });

    const drawn = marksFor([earlier, lateEvent, later], {
      after: admittedAt,
      upTo: laterAt,
    });
    const personRow = drawn.rows.find(
      (entry) => entry.kind === "hydrated" && entry.model.role === "user",
    );
    if (personRow === undefined || personRow.kind !== "hydrated") {
      throw new Error("The external message should draw a person row.");
    }

    expect(drawn.marks.personBubbleTime.get(personRow.model.id)).toEqual({
      at: yesterdayAt23,
      label: courierDayClockLabel(yesterdayAt23, laterAt),
    });
    expect([...drawn.marks.dayBefore.values()]).toEqual(["Today"]);
    expect(bubbleLabel(drawn, "later-text")).toBe(
      courierDayClockLabel(laterAt, laterAt),
    );
    expect(drawn.marks.unreadFrom).toBe(rowKeyOf(drawn.rows, "later-text"));
  });

  it("credits the external sender in the thread summary at admission time", () => {
    const admittedAt = 3_000;
    const named = externalMessage({
      messageId: "external-named",
      timestamp: admittedAt,
      occurredAt: 1_600,
      late: true,
      displayName: "Ada",
    });
    const blank = externalMessage({
      messageId: "external-blank",
      timestamp: admittedAt,
      occurredAt: 1_600,
      late: false,
      displayName: "  ",
    });

    expect(
      courierThreadSummary(renderMessages([named]), new Set(), true).newest,
    ).toEqual({
      author: "external",
      sender: { userId: "", name: "Ada", avatarUrl: null },
      text: "hello",
      at: admittedAt,
    });
    expect(
      courierThreadSummary(renderMessages([blank]), new Set(), true).newest,
    ).toEqual({
      author: "external",
      sender: { userId: "", name: "Slack · Event", avatarUrl: null },
      text: "hello",
      at: admittedAt,
    });
  });

  it("previews an attachment-only external message by filename at admission time", () => {
    const admittedAt = 8_000;
    const filesOnly = externalFilesMessage({
      messageId: "external-files",
      timestamp: admittedAt,
      occurredAt: 1_000,
      displayName: "Ada",
      files: [
        { id: "missing-a", fileName: "report.pdf" },
        { id: "missing-b", fileName: "notes.txt" },
      ],
    });
    const heldFile = externalHeldFileMessage({
      messageId: "external-held-file",
      timestamp: admittedAt,
      occurredAt: 1_000,
      displayName: "Ada",
    });

    const rendered = renderMessages([filesOnly]);
    const user = rendered.find((message) => message.role === "user");
    expect(user?.content).toBe("report.pdf notes.txt");
    expect(user?.sentAt).toBeUndefined();
    expect(user?.createdAt).toBe(admittedAt);
    expect(user?.externalMessage?.occurredAt).toBe(1_000);
    const summary = courierThreadSummary(rendered, new Set(), true).newest;
    expect(summary).toEqual({
      author: "external",
      sender: { userId: "", name: "Ada", avatarUrl: null },
      text: "report.pdf notes.txt",
      at: admittedAt,
    });
    if (summary === null) throw new Error("expected a thread summary");
    expect(threadPreviewTitle(threadPreviewLine(summary.text))).toBe(
      "report.pdf notes.txt",
    );

    const held = renderMessages([heldFile]).find(
      (message) => message.role === "user",
    );
    expect(held?.content).toBe("");
    expect(
      courierThreadSummary(renderMessages([heldFile]), new Set(), true).newest
        ?.text,
    ).toBe("");
  });

  it("separates missing names around a held file in the thread preview", () => {
    const admittedAt = 8_000;
    const mixed = externalMixedAttachmentMessage({
      messageId: "external-mixed-files",
      timestamp: admittedAt,
      occurredAt: 1_000,
      displayName: "Ada",
    });
    const ordinary = externalOrdinaryFilesMessage({
      messageId: "external-ordinary-files",
      timestamp: admittedAt,
      occurredAt: 1_000,
      displayName: "Ada",
    });

    const rendered = renderMessages([mixed]);
    const user = rendered.find((message) => message.role === "user");
    expect(user?.content).toBe("report.pdf notes.txt");
    expect(user?.sentAt).toBeUndefined();
    expect(user?.createdAt).toBe(admittedAt);
    expect(user?.externalMessage?.occurredAt).toBe(1_000);
    const summary = courierThreadSummary(rendered, new Set(), true).newest;
    expect(summary).toEqual({
      author: "external",
      sender: { userId: "", name: "Ada", avatarUrl: null },
      text: "report.pdf notes.txt",
      at: admittedAt,
    });
    if (summary === null) throw new Error("expected a thread summary");
    expect(threadPreviewTitle(threadPreviewLine(summary.text))).toBe(
      "report.pdf notes.txt",
    );

    const plain = renderMessages([ordinary]).find(
      (message) => message.role === "user",
    );
    expect(plain?.content).toBe("");
    expect(
      courierThreadSummary(renderMessages([ordinary]), new Set(), true).newest
        ?.text,
    ).toBe("");
  });
});

function assistantAt(
  messageId: string,
  at: number,
  blocks: ReadonlyArray<ContentBlock>,
): AssistantRow {
  return {
    ...assistantMessage(blocks),
    messageId,
    turnId: messageId,
    timestamp: at,
    startedAt: at,
  };
}

interface DrawnMarks {
  readonly marks: CourierThreadMarks;
  readonly rows: ReadonlyArray<TranscriptListRow>;
}

function marksFor(
  messages: ReadonlyArray<Message>,
  unseen: { readonly after: number; readonly upTo: number } | null,
): DrawnMarks {
  const projected = projectCourierTranscript({
    exchangePeers: NO_EXCHANGE_PEERS,
    messages: renderMessages(messages),
    judgingApprovalIds: new Set(),
  });
  const rows: TranscriptListRow[] = projected.map((model, ordinal) => ({
    kind: "hydrated",
    key: model.id,
    ordinal,
    model,
    part: null,
  }));
  const last = rows.at(-1);
  if (last === undefined || last.kind !== "hydrated") {
    throw new Error("Courier marks need a hydrated row.");
  }
  return {
    rows,
    marks: courierThreadMarks(rows, {
      now: last.model.createdAt,
      unseen,
      greetedAt: null,
      teamChat: false,
      group: false,
      authors: null,
      viewerUserId: null,
      ownerUserId: null,
    }),
  };
}

function rowKeyOf(
  rows: ReadonlyArray<TranscriptListRow>,
  segmentId: string,
): string {
  const row = rows.find(
    (entry) =>
      entry.kind === "hydrated" &&
      entry.model.segments.some((segment) => segment.id === segmentId),
  );
  if (row === undefined || row.kind !== "hydrated") {
    throw new Error(`No rendered row contains ${segmentId}.`);
  }
  return row.key;
}

function bubbleLabel(drawn: DrawnMarks, segmentId: string): string | undefined {
  const row = drawn.rows.find(
    (entry) =>
      entry.kind === "hydrated" &&
      entry.model.segments.some((segment) => segment.id === segmentId),
  );
  if (row === undefined || row.kind !== "hydrated") {
    throw new Error(`No rendered row contains ${segmentId}.`);
  }
  return drawn.marks.botBubbleTime.get(
    courierSegmentKey(row.model.id, segmentId),
  )?.label;
}
