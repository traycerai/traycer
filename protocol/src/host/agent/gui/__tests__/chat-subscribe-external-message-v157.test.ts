import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import {
  chatSubscribeV142,
  chatSubscribeV143,
  chatSubscribeV152,
  chatSubscribeV153,
  chatSubscribeV154,
  chatSubscribeV155,
  chatSubscribeV156,
  chatSubscribeV157,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "../chat-frame-compat";

const EXTERNAL_AWARE: SchemaVersion = {
  major: 1,
  minor: CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
};
const PRE_EXTERNAL_REPLY: SchemaVersion = chatSubscribeV156.schemaVersion;
const DOWNGRADED_VERSIONS = [
  {
    label: "1.42",
    negotiated: { major: 1, minor: 42 } as const,
    contract: chatSubscribeV142,
  },
  {
    label: "1.43",
    negotiated: { major: 1, minor: 43 } as const,
    contract: chatSubscribeV143,
  },
  {
    label: "1.52",
    negotiated: { major: 1, minor: 52 } as const,
    contract: chatSubscribeV152,
  },
  {
    label: "1.53",
    negotiated: { major: 1, minor: 53 } as const,
    contract: chatSubscribeV153,
  },
  {
    label: "1.54",
    negotiated: { major: 1, minor: 54 } as const,
    contract: chatSubscribeV154,
  },
  {
    label: "1.55",
    negotiated: chatSubscribeV155.schemaVersion,
    contract: chatSubscribeV155,
  },
  {
    label: "1.56",
    negotiated: chatSubscribeV156.schemaVersion,
    contract: chatSubscribeV156,
  },
] as const;

const recordSchema = z.record(z.string(), z.unknown());

function asRecord(value: unknown, label: string): Record<string, unknown> {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) throw new Error(`expected object for ${label}`);
  return parsed.data;
}

function asArray(value: unknown, label: string): ReadonlyArray<unknown> {
  if (!Array.isArray(value)) throw new Error(`expected array for ${label}`);
  return value;
}

const BODY = [
  {
    type: "paragraph",
    content: [{ type: "text", text: "please take a look" }],
  },
];

function externalPayload(
  displayName: string | null,
  late: boolean,
  replyable: boolean,
): Record<string, unknown> {
  return {
    kind: "external",
    content: { type: "doc", content: BODY },
    sender: { displayName, provider: "Slack" },
    replyable,
    late,
  };
}

const UNAVAILABLE_ATTACHMENT = {
  id: "missing-attachment-1",
  fileName: "report.csv",
  mediaType: "text/csv",
  size: 256,
  availability: "unavailable" as const,
};

function externalPayloadWithUnavailableAttachment(): Record<string, unknown> {
  return {
    ...externalPayload("Priya", false, true),
    content: {
      type: "doc",
      content: [
        ...BODY,
        {
          type: "paragraph",
          content: [
            {
              type: "externalUnavailableAttachment",
              attrs: UNAVAILABLE_ATTACHMENT,
            },
          ],
        },
      ],
    },
  };
}

function degraded(displayName: string | null): Record<string, unknown> {
  const name = displayName?.trim();
  const attribution =
    name === undefined || name.length === 0
      ? "Slack event"
      : `${name} in Slack`;
  return {
    kind: "user",
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: `${attribution}:` }],
        },
        ...BODY,
      ],
    },
    browserAnnotations: [],
  };
}

function userRow(message: Record<string, unknown>): Record<string, unknown> {
  return {
    role: "user",
    messageId: "connector-delivery:one",
    sender: { type: "user", userId: "user-1" },
    message,
    timestamp: 5,
    sessionAnchor: null,
  };
}

function queueOf(message: Record<string, unknown>): Record<string, unknown> {
  return {
    status: "idle",
    items: [
      {
        kind: "prompt",
        queueItemId: "queue-1",
        messageId: "connector-delivery:one",
        message,
        sender: { type: "user", userId: "user-1" },
        settings: {
          harnessId: "codex",
          model: "gpt-5.4",
          permissionMode: "supervised",
          reasoningEffort: "high",
          agentMode: "epic",
        },
        accountContext: { type: "PERSONAL" },
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

function serverFrame(
  body: Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  const kind = body.kind;
  if (typeof kind !== "string") throw new Error("expected frame kind");
  return {
    ...body,
    kind,
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "thread-1",
  };
}

function messageAcceptedFrame(message: Record<string, unknown>) {
  return serverFrame({ kind: "messageAccepted", message: userRow(message) });
}

function queueChangedFrame(message: Record<string, unknown>) {
  return serverFrame({ kind: "queueChanged", queue: queueOf(message) });
}

const EXTERNAL_REPLY = { sendId: "send-1", status: "posted" } as const;

const REQUEST_OPENED_EVENT: ChatEvent = {
  eventId: "request-opened-1",
  type: "request.opened",
  timestamp: 6,
  clientActionId: null,
  actor: null,
  message: null,
  turnId: "turn-1",
  messageId: null,
  queueItemId: null,
  approvalId: null,
  blockId: "reply-call-1",
  severity: "info",
  metadata: { requestId: "request-1" },
};

function externalReplyToolCall(
  externalReply: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "reply-call-1",
    status: "completed",
    timestamp: 5,
    toolName: "traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    agentMessageReceipt: null,
    managedCommand: null,
    sandbox: null,
    progress: null,
    backgroundOutput: null,
    startedAt: 4,
    endedAt: 5,
    backgroundTask: false,
    stopped: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    ...(externalReply === undefined ? {} : { externalReply }),
  };
}

function externalReplyAssistantRow(
  externalReply: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    role: "assistant",
    messageId: "assistant-reply-1",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "agent-1",
      displayName: "Coder",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [externalReplyToolCall(externalReply)],
    startedAt: 1,
    timestamp: 6,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function externalReplyAssistantTextRow(
  externalReply: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...externalReplyAssistantRow(undefined),
    messageId: "assistant-text-1",
    blocks: [
      {
        blockId: "assistant-text-block-1",
        status: "completed",
        timestamp: 6,
        type: "text",
        text: "The reply could not be posted.",
        providerNotice: null,
        ...(externalReply === undefined ? {} : { externalReply }),
      },
    ],
  };
}

function externalReplySnapshotFrame(
  externalReply: Record<string, unknown> | undefined,
): ProjectedChatSubscribeServerFrame {
  return serverFrame({
    kind: "snapshot",
    snapshot: {
      chat: {
        parentId: null,
        id: "thread-1",
        userId: "user-1",
        hostId: "host-1",
        title: "Chat",
        createdAt: 1000,
        updatedAt: 1000,
        isTitleEditedByUser: false,
      },
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      transcriptEpoch: 0,
      rowCount: 1,
      indexRevision: null,
      tail: {
        fromOrdinal: 0,
        messages: [externalReplyAssistantRow(externalReply)],
        events: [],
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  });
}

function externalReplyRangeFrame(
  externalReply: Record<string, unknown> | undefined,
): ProjectedChatSubscribeServerFrame {
  return serverFrame({
    kind: "range",
    range: {
      requestId: "range-reply-1",
      epoch: 0,
      fromOrdinal: 0,
      rowIds: ["assistant-reply-1"],
      messages: [externalReplyAssistantRow(externalReply)],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
    },
  });
}

function externalReplyTextRangeFrame(
  externalReply: Record<string, unknown> | undefined,
): ProjectedChatSubscribeServerFrame {
  return serverFrame({
    kind: "range",
    range: {
      requestId: "range-reply-text-1",
      epoch: 0,
      fromOrdinal: 0,
      rowIds: ["assistant-text-1"],
      messages: [externalReplyAssistantTextRow(externalReply)],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
    },
  });
}

function externalReplyCompletedFrame(
  externalReply: Record<string, unknown> | undefined,
): ProjectedChatSubscribeServerFrame {
  return serverFrame({
    kind: "blockDelta",
    event: {
      type: "tool_call.completed",
      blockId: "reply-call-1",
      timestamp: 5,
      toolName: "traycer_send_message",
      agentMessageSend: null,
      imageResults: [],
      ...(externalReply === undefined ? {} : { externalReply }),
    },
  });
}

function externalReplyFromTranscript(frame: unknown): unknown {
  const record = asRecord(frame, "frame");
  const transcript =
    record.kind === "snapshot"
      ? asRecord(record.snapshot, "snapshot").tail
      : record.range;
  const rows = asArray(asRecord(transcript, "transcript").messages, "messages");
  const blocks = asArray(asRecord(rows[0], "assistant row").blocks, "blocks");
  return asRecord(blocks[0], "tool call").externalReply;
}

function rangeFrame(message: Record<string, unknown>) {
  return serverFrame({
    kind: "range",
    range: {
      requestId: "range-1",
      epoch: 0,
      fromOrdinal: 0,
      rowIds: ["connector-delivery:one"],
      messages: [userRow(message)],
      events: [],
      reachedStart: true,
      reachedEnd: true,
    },
  });
}

function rangeFrameWithEvents(
  message: Record<string, unknown>,
  events: ReadonlyArray<ChatEvent>,
) {
  return serverFrame({
    kind: "range",
    range: {
      requestId: "range-with-events-1",
      epoch: 0,
      fromOrdinal: 0,
      rowIds: ["connector-delivery:one"],
      messages: [userRow(message)],
      events,
      reachedStart: true,
      reachedEnd: true,
    },
  });
}

function externalMessageSnapshotFrame(events: ReadonlyArray<ChatEvent>) {
  return serverFrame({
    kind: "snapshot",
    snapshot: {
      chat: {
        parentId: null,
        id: "thread-1",
        userId: "user-1",
        hostId: "host-1",
        title: "Chat",
        createdAt: 1000,
        updatedAt: 1000,
        isTitleEditedByUser: false,
      },
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      transcriptEpoch: 0,
      rowCount: 1,
      indexRevision: null,
      tail: {
        fromOrdinal: 0,
        messages: [userRow(externalPayload("Priya", false, true))],
        events,
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  });
}

function messageOfFrame(projected: unknown): unknown {
  const frame = asRecord(projected, "frame");
  if (frame.kind === "messageAccepted") {
    return asRecord(frame.message, "message row").message;
  }
  const transcript =
    frame.kind === "snapshot"
      ? asRecord(asRecord(frame.snapshot, "snapshot").tail, "tail")
      : asRecord(frame.range, "range");
  return asRecord(asArray(transcript.messages, "messages")[0], "message row")
    .message;
}

function transcriptEventsOfFrame(projected: unknown): ReadonlyArray<unknown> {
  const frame = asRecord(projected, "frame");
  const transcript =
    frame.kind === "snapshot"
      ? asRecord(asRecord(frame.snapshot, "snapshot").tail, "tail")
      : asRecord(frame.range, "range");
  return asArray(transcript.events, "events");
}

function queueMessageOfFrame(projected: unknown): unknown {
  const queue = asRecord(asRecord(projected, "frame").queue, "queue");
  return asRecord(asArray(queue.items, "items")[0], "queue item").message;
}

describe("chat.subscribe external user message compatibility", () => {
  it.each([
    ["snapshot tail", externalMessageSnapshotFrame([REQUEST_OPENED_EVENT])],
    [
      "transcript range",
      rangeFrameWithEvents(externalPayload("Priya", false, true), [
        REQUEST_OPENED_EVENT,
      ]),
    ],
  ])("preserves a request event in a 1.56 %s projection", (_label, frame) => {
    expect(chatSubscribeV157.serverFrameSchema.safeParse(frame).success).toBe(
      true,
    );
    const projected = projectChatServerFrameForVersion(
      frame,
      PRE_EXTERNAL_REPLY,
    );
    expect(messageOfFrame(projected)).toEqual(degraded("Priya"));
    const parsed = chatSubscribeV156.serverFrameSchema.parse(projected);

    expect(messageOfFrame(parsed)).toEqual(degraded("Priya"));
    expect(transcriptEventsOfFrame(parsed)).toEqual([REQUEST_OPENED_EVENT]);
  });

  it("keeps sender attribution in the current transcript and queue carriers", () => {
    const frames = [
      messageAcceptedFrame(externalPayload("Priya", true, true)),
      queueChangedFrame(externalPayload("Priya", true, true)),
      rangeFrame(externalPayload("Priya", true, true)),
    ];

    for (const frame of frames) {
      const projected = projectChatServerFrameForVersion(frame, EXTERNAL_AWARE);
      expect(projected).toEqual(frame);
      const message =
        frame.kind === "queueChanged"
          ? queueMessageOfFrame(projected)
          : messageOfFrame(projected);
      expect(message).toEqual(externalPayload("Priya", true, true));
      expect(chatSubscribeV157.serverFrameSchema.safeParse(frame).success).toBe(
        true,
      );
    }
  });

  it("keeps the creator mark on the current carrier and shows older readers nothing of it", () => {
    const marked = {
      ...externalPayload("Priya", false, true),
      fromCreator: true,
    };
    const frame = messageAcceptedFrame(marked);

    expect(projectChatServerFrameForVersion(frame, EXTERNAL_AWARE)).toEqual(
      frame,
    );
    expect(chatSubscribeV157.serverFrameSchema.safeParse(frame).success).toBe(
      true,
    );
    for (const { negotiated, contract } of DOWNGRADED_VERSIONS) {
      const projected = projectChatServerFrameForVersion(frame, negotiated);
      expect(messageOfFrame(projected)).toEqual(degraded("Priya"));
      expect(contract.serverFrameSchema.safeParse(projected).success).toBe(
        true,
      );
    }
  });

  it("keeps the sender's standing, the text's author and what is known of the writer on the current carrier and shows older readers nothing of them", () => {
    const marked = {
      ...externalPayload("Priya", false, true),
      sender: { displayName: "Priya", provider: "Slack", standing: "member" },
      textAuthor: { displayName: "Mallory", standing: "outside" },
      writer: {
        person: "per_priya",
        username: null,
        service: { kind: "silent" },
        answer: null,
        approvedOnly: false,
        linkedOwner: true,
        place: { title: "#support", url: null },
      },
    };
    const frame = messageAcceptedFrame(marked);

    expect(projectChatServerFrameForVersion(frame, EXTERNAL_AWARE)).toEqual(
      frame,
    );
    expect(
      messageOfFrame(chatSubscribeV157.serverFrameSchema.parse(frame)),
    ).toEqual(marked);
    for (const { negotiated, contract } of DOWNGRADED_VERSIONS) {
      const projected = projectChatServerFrameForVersion(frame, negotiated);
      expect(messageOfFrame(projected)).toEqual(degraded("Priya"));
      expect(contract.serverFrameSchema.safeParse(projected).success).toBe(
        true,
      );
    }
  });

  it("keeps the messages written before it on the current carrier and shows older readers nothing of them", () => {
    const marked = {
      ...externalPayload("Priya", false, true),
      before: "Sam\nthe build is red",
    };
    const frame = messageAcceptedFrame(marked);

    expect(
      messageOfFrame(chatSubscribeV157.serverFrameSchema.parse(frame)),
    ).toEqual(marked);
    for (const { negotiated } of DOWNGRADED_VERSIONS) {
      const projected = projectChatServerFrameForVersion(frame, negotiated);
      expect(messageOfFrame(projected)).toEqual(degraded("Priya"));
    }
  });

  it.each([
    ["a number", 7],
    ["empty", ""],
  ])(
    "keeps a message whose earlier messages are %s, without them",
    (_name, before) => {
      const message = externalPayload("Priya", false, true);
      const frame = messageAcceptedFrame({ ...message, before });

      expect(
        messageOfFrame(chatSubscribeV157.serverFrameSchema.parse(frame)),
      ).toEqual(message);
    },
  );

  it("retains unavailable attachment nodes on current queue and transcript frames", () => {
    const payload = externalPayloadWithUnavailableAttachment();
    const frames = [
      messageAcceptedFrame(payload),
      queueChangedFrame(payload),
      rangeFrame(payload),
    ];

    for (const frame of frames) {
      expect(chatSubscribeV157.serverFrameSchema.safeParse(frame).success).toBe(
        true,
      );
      const projected = projectChatServerFrameForVersion(frame, EXTERNAL_AWARE);
      const retained =
        frame.kind === "queueChanged"
          ? queueMessageOfFrame(projected)
          : messageOfFrame(projected);
      expect(retained).toEqual(payload);
    }
  });

  it("projects unavailable attachment nodes as plain name-unavailable text for 1.56", () => {
    const current = externalPayloadWithUnavailableAttachment();
    const projected = projectChatServerFrameForVersion(
      messageAcceptedFrame(current),
      PRE_EXTERNAL_REPLY,
    );
    const legacy = asRecord(
      messageOfFrame(projected),
      "legacy external message",
    );
    const serializedContent = JSON.stringify(legacy.content);

    expect(serializedContent).toContain("report.csv unavailable");
    expect(serializedContent).not.toContain("externalUnavailableAttachment");
    expect(legacy.kind).toBe("user");
  });

  it("keeps adjacent unavailable attachments separately readable for 1.56", () => {
    const current = {
      ...externalPayload("Priya", false, true),
      content: {
        type: "doc",
        content: [
          ...BODY,
          {
            type: "paragraph",
            content: [
              {
                type: "externalUnavailableAttachment",
                attrs: {
                  ...UNAVAILABLE_ATTACHMENT,
                  id: "missing-attachment-a",
                  fileName: "a.csv",
                },
              },
              {
                type: "externalUnavailableAttachment",
                attrs: {
                  ...UNAVAILABLE_ATTACHMENT,
                  id: "missing-attachment-b",
                  fileName: "b.csv",
                },
              },
            ],
          },
        ],
      },
    };
    const projected = projectChatServerFrameForVersion(
      messageAcceptedFrame(current),
      PRE_EXTERNAL_REPLY,
    );
    const legacy = asRecord(
      messageOfFrame(projected),
      "legacy external message",
    );
    const paragraphs = asArray(
      asRecord(legacy.content, "legacy content").content,
      "legacy paragraphs",
    );
    // However the projection separates them (a space, a break or its own
    // paragraph), the reader sees two names, never one run-on word.
    const visibleText = paragraphs
      .map((paragraph) =>
        asArray(
          asRecord(paragraph, "legacy paragraph").content,
          "legacy inline nodes",
        )
          .map((node) => {
            const inline = asRecord(node, "legacy inline node");
            return inline.type === "hardBreak" ? "\n" : inline.text;
          })
          .join(""),
      )
      .join("\n");

    expect(visibleText).toMatch(/a\.csv unavailable\W+b\.csv unavailable/);
    expect(JSON.stringify(legacy.content)).not.toContain(
      "externalUnavailableAttachment",
    );
  });

  it("makes the released 1.52 schema reject the new payload before projection", () => {
    expect(
      chatSubscribeV152.serverFrameSchema.safeParse(
        messageAcceptedFrame(externalPayload("Priya", false, true)),
      ).success,
    ).toBe(false);
  });

  it("makes the released 1.56 schema reject the new payload before projection", () => {
    expect(
      chatSubscribeV156.serverFrameSchema.safeParse(
        messageAcceptedFrame(externalPayload("Priya", false, true)),
      ).success,
    ).toBe(false);
  });

  it("uses the shared provider label in the old-reader attribution", () => {
    const payload = {
      ...externalPayload("Priya", false, true),
      sender: { displayName: "Priya", provider: "github" },
    };
    const projected = projectChatServerFrameForVersion(
      messageAcceptedFrame(payload),
      PRE_EXTERNAL_REPLY,
    );

    expect(messageOfFrame(projected)).toMatchObject({
      kind: "user",
      content: {
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Priya in GitHub:" }],
          },
          {
            type: "paragraph",
            content: [{ type: "text", text: "please take a look" }],
          },
        ],
      },
    });
  });

  describe.each(DOWNGRADED_VERSIONS)(
    "to chat.subscribe@$label",
    ({ negotiated, contract }) => {
      it("projects the transcript payload to a user message with its sender and provider label", () => {
        const projected = projectChatServerFrameForVersion(
          messageAcceptedFrame(externalPayload("Priya", false, true)),
          negotiated,
        );

        expect(messageOfFrame(projected)).toEqual(degraded("Priya"));
        expect(contract.serverFrameSchema.safeParse(projected).success).toBe(
          true,
        );
      });

      it("projects windowed transcript rows with the same sender and provider label", () => {
        const projected = projectChatServerFrameForVersion(
          rangeFrame(externalPayload("Priya", false, true)),
          negotiated,
        );

        expect(messageOfFrame(projected)).toEqual(degraded("Priya"));
        expect(contract.serverFrameSchema.safeParse(projected).success).toBe(
          true,
        );
      });

      it("projects queued prompts with the same sender and provider label", () => {
        const projected = projectChatServerFrameForVersion(
          queueChangedFrame(externalPayload("Priya", false, true)),
          negotiated,
        );

        expect(queueMessageOfFrame(projected)).toEqual(degraded("Priya"));
        expect(contract.serverFrameSchema.safeParse(projected).success).toBe(
          true,
        );
      });

      it("uses the provider event label when the external sender has no display name", () => {
        const projected = projectChatServerFrameForVersion(
          messageAcceptedFrame(externalPayload(null, false, true)),
          negotiated,
        );

        expect(messageOfFrame(projected)).toEqual(degraded(null));
      });

      it("projects a late external message without adding a visible late label", () => {
        const projected = projectChatServerFrameForVersion(
          messageAcceptedFrame(externalPayload("Priya", true, true)),
          negotiated,
        );

        expect(messageOfFrame(projected)).toEqual(degraded("Priya"));
      });

      it("keeps non-replyable listener provenance distinct from addressed messages", () => {
        const listenerPayload = externalPayload("Priya", false, false);
        const addressedPayload = externalPayload("Priya", false, true);

        for (const payload of [listenerPayload, addressedPayload]) {
          for (const frame of [
            messageAcceptedFrame(payload),
            queueChangedFrame(payload),
            rangeFrame(payload),
          ]) {
            expect(
              chatSubscribeV157.serverFrameSchema.safeParse(frame).success,
            ).toBe(true);
          }
        }

        expect(
          messageOfFrame(
            projectChatServerFrameForVersion(
              messageAcceptedFrame(listenerPayload),
              EXTERNAL_AWARE,
            ),
          ),
        ).toEqual(listenerPayload);
        expect(
          messageOfFrame(
            projectChatServerFrameForVersion(
              messageAcceptedFrame(addressedPayload),
              EXTERNAL_AWARE,
            ),
          ),
        ).toEqual(addressedPayload);
        const legacyListener = projectChatServerFrameForVersion(
          messageAcceptedFrame(listenerPayload),
          negotiated,
        );
        expect(messageOfFrame(legacyListener)).toEqual(degraded("Priya"));
        expect(
          messageOfFrame(
            projectChatServerFrameForVersion(
              messageAcceptedFrame(externalPayload(null, false, false)),
              negotiated,
            ),
          ),
        ).toEqual(degraded(null));
      });
    },
  );
});

describe("chat.subscribe@1.57 external reply status", () => {
  it.each([
    ["snapshot tail", externalReplySnapshotFrame],
    ["transcript range", externalReplyRangeFrame],
  ])("retains the saved send status in a reconnect's %s", (_label, frameOf) => {
    const frame = frameOf(EXTERNAL_REPLY);
    const current = chatSubscribeV157.serverFrameSchema.parse(frame);
    expect(externalReplyFromTranscript(current)).toEqual(EXTERNAL_REPLY);

    const legacyFrame = projectChatServerFrameForVersion(
      frame,
      PRE_EXTERNAL_REPLY,
    );
    expect(externalReplyFromTranscript(legacyFrame)).toBeUndefined();
    const legacy = chatSubscribeV156.serverFrameSchema.parse(legacyFrame);
    expect(externalReplyFromTranscript(legacy)).toBeUndefined();
    const legacyRecord = asRecord(legacy, "legacy frame");
    const transcript =
      legacyRecord.kind === "snapshot"
        ? asRecord(legacyRecord.snapshot, "snapshot").tail
        : legacyRecord.range;
    const [row] = asArray(
      asRecord(transcript, "transcript").messages,
      "messages",
    );
    expect(asRecord(row, "assistant row").messageId).toBe("assistant-reply-1");
  });

  it("retains a text-block status for current peers and strips only the stamp for @1.56", () => {
    const frame = externalReplyTextRangeFrame(EXTERNAL_REPLY);
    const current = chatSubscribeV157.serverFrameSchema.parse(frame);
    const currentRange = asRecord(current, "current frame").range;
    const [currentRow] = asArray(
      asRecord(currentRange, "current range").messages,
      "current messages",
    );
    const [currentBlock] = asArray(
      asRecord(currentRow, "current assistant row").blocks,
      "current blocks",
    );
    expect(asRecord(currentBlock, "current text block").externalReply).toEqual(
      EXTERNAL_REPLY,
    );

    const legacyFrame = projectChatServerFrameForVersion(
      frame,
      PRE_EXTERNAL_REPLY,
    );
    const [rawLegacyRow] = asArray(
      asRecord(asRecord(legacyFrame, "legacy frame").range, "legacy range")
        .messages,
      "legacy messages",
    );
    const [rawLegacyBlock] = asArray(
      asRecord(rawLegacyRow, "legacy row").blocks,
      "legacy blocks",
    );
    expect(asRecord(rawLegacyBlock, "legacy text block")).not.toHaveProperty(
      "externalReply",
    );
    const legacy = chatSubscribeV156.serverFrameSchema.parse(legacyFrame);
    const legacyRange = asRecord(legacy, "legacy frame").range;
    const [legacyRow] = asArray(
      asRecord(legacyRange, "legacy range").messages,
      "legacy messages",
    );
    const [legacyBlock] = asArray(
      asRecord(legacyRow, "legacy assistant row").blocks,
      "legacy blocks",
    );
    expect(asRecord(legacyBlock, "legacy text block")).toMatchObject({
      type: "text",
      text: "The reply could not be posted.",
    });
    expect(
      asRecord(legacyBlock, "legacy text block").externalReply,
    ).toBeUndefined();
  });

  it("keeps the stamp on tool_call.completed for live delivery and in the accumulated block", () => {
    const currentFrame = chatSubscribeV157.serverFrameSchema.parse(
      externalReplyCompletedFrame(EXTERNAL_REPLY),
    );
    expect(
      asRecord(asRecord(currentFrame, "current frame").event, "event")
        .externalReply,
    ).toEqual(EXTERNAL_REPLY);

    const legacyFrame = projectChatServerFrameForVersion(
      externalReplyCompletedFrame(EXTERNAL_REPLY),
      PRE_EXTERNAL_REPLY,
    );
    expect(
      asRecord(asRecord(legacyFrame, "legacy frame").event, "event"),
    ).not.toHaveProperty("externalReply");
    const legacy = chatSubscribeV156.serverFrameSchema.parse(legacyFrame);
    expect(
      asRecord(asRecord(legacy, "legacy frame").event, "event").externalReply,
    ).toBeUndefined();
    expect(
      asRecord(asRecord(legacy, "legacy frame").event, "event").toolName,
    ).toBe("traycer_send_message");

    const event = runtimeEventSchema.parse({
      type: "tool_call.completed",
      blockId: "reply-call-1",
      timestamp: 5,
      toolName: "traycer_send_message",
      agentMessageSend: null,
      imageResults: [],
      externalReply: EXTERNAL_REPLY,
    });
    const [block] = accumulateEvent([], event).filter(
      (candidate) => candidate.type === "tool_call",
    );
    if (block === undefined) throw new Error("expected accumulated tool call");
    expect(block.externalReply).toEqual(EXTERNAL_REPLY);

    const lateQueued = runtimeEventSchema.parse({
      type: "tool_call.completed",
      blockId: "reply-call-1",
      timestamp: 6,
      toolName: "traycer_send_message",
      agentMessageSend: null,
      imageResults: [],
      externalReply: { sendId: "send-1", status: "queued" },
    });
    const [settledBlock] = accumulateEvent([block], lateQueued).filter(
      (candidate) => candidate.type === "tool_call",
    );
    if (settledBlock === undefined) {
      throw new Error("expected the accumulated tool call to remain");
    }
    expect(settledBlock.externalReply).toEqual(EXTERNAL_REPLY);
  });
});
