import { describe, expect, it } from "vitest";
import { z } from "zod";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSubscribeV157,
  chatSubscribeV168,
  chatSubscribeV170,
  chatSubscribeV171,
  chatSubscribeV172,
  chatSubscribeV173,
  chatSubscribeV174,
  type ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  assistantRow,
  rangeFrame,
  toolCallBlock,
  transcripts,
} from "./chat-subscribe-frame-fixtures";
import {
  EXTERNAL_MESSAGE,
  externalRow,
  liveSnapshot,
  PLACE,
  STAMPS,
} from "./outside-conversations-fixtures";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const V174 = { major: 1, minor: 74 } as const;
const ENVELOPE = { hasBinaryPayload: false, epicId: "e", chatId: "c" } as const;

function completion(
  stamps: Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    ...ENVELOPE,
    event: {
      type: "tool_call.completed",
      blockId: "post-1",
      timestamp: 5,
      toolName: "traycer_post",
      agentMessageSend: null,
      imageResults: [],
      ...stamps,
    },
  };
}

const recordSchema = z.record(z.string(), z.unknown());

function eventOf(frame: unknown): Record<string, unknown> {
  return z.object({ event: recordSchema }).parse(frame).event;
}

function externalMessageOf(frame: unknown): Record<string, unknown> {
  const [row] = z
    .object({
      range: z.object({
        messages: z.array(z.object({ message: recordSchema })),
      }),
    })
    .parse(frame).range.messages;
  return row.message;
}

const stampedBlock = () => toolCallBlock("post-1", STAMPS);

describe("chat.subscribe@1.74: conversations outside Traycer", () => {
  it("is the registered line, over 1.72's open request and 1.71's client frames", () => {
    expect(line.latestMinor).toBe(74);
    expect(line.versions[74].contract).toBe(chatSubscribeV174);
    expect(chatSubscribeV174.openRequestSchema).toBe(
      chatSubscribeV172.openRequestSchema,
    );
    expect(chatSubscribeV174.clientFrameSchema).toBe(
      chatSubscribeV171.clientFrameSchema,
    );
  });

  it("carries a tool call's three stamps whole on rows and a completion", () => {
    const frames = [
      liveSnapshot(assistantRow([stampedBlock()])),
      rangeFrame(assistantRow([stampedBlock()])),
    ];
    for (const frame of frames) {
      const [blocks] = transcripts(
        chatSubscribeV174.serverFrameSchema.parse(
          projectChatServerFrameForVersion(frame, V174),
        ),
      );
      expect(blocks[0]).toMatchObject(STAMPS);
    }
    expect(
      eventOf(
        chatSubscribeV174.serverFrameSchema.parse(
          projectChatServerFrameForVersion(completion(STAMPS), V174),
        ),
      ),
    ).toMatchObject(STAMPS);
  });

  it.each([
    { contract: chatSubscribeV173, minor: 73 },
    { contract: chatSubscribeV172, minor: 72 },
    { contract: chatSubscribeV171, minor: 71 },
    { contract: chatSubscribeV170, minor: 70 },
    { contract: chatSubscribeV168, minor: 68 },
    { contract: chatSubscribeV157, minor: 57 },
  ])(
    "removes the three keys and nothing else for 1.$minor",
    ({ contract, minor }) => {
      const negotiated = { major: 1, minor };
      const { connectorPost, connectorLine, answersEvent, ...plain } =
        stampedBlock();
      for (const frame of [
        liveSnapshot(assistantRow([stampedBlock()])),
        rangeFrame(assistantRow([stampedBlock()])),
      ]) {
        const projected = projectChatServerFrameForVersion(frame, negotiated);
        expect(transcripts(projected)).toEqual([[plain]]);
        expect(contract.serverFrameSchema.safeParse(projected).success).toBe(
          true,
        );
      }

      const delta = projectChatServerFrameForVersion(
        completion(STAMPS),
        negotiated,
      );
      expect(delta).toEqual(completion({}));
      expect(contract.serverFrameSchema.safeParse(delta).success).toBe(true);
    },
  );

  it("carries an external message's new keys whole on 1.74, in a frame 1.71 reads", () => {
    const frame = rangeFrame(externalRow(EXTERNAL_MESSAGE));

    expect(
      externalMessageOf(chatSubscribeV174.serverFrameSchema.parse(frame)),
    ).toEqual(EXTERNAL_MESSAGE);
    expect(
      chatSubscribeV171.serverFrameSchema.safeParse(
        projectChatServerFrameForVersion(frame, { major: 1, minor: 71 }),
      ).success,
    ).toBe(true);
  });

  const { sender, place, event } = EXTERNAL_MESSAGE;

  it.each([
    { name: "a note of an unknown kind", change: { note: { kind: "pinned" } } },
    {
      name: "an event of an unknown kind",
      change: { event: { kind: "pull_request" } },
    },
    {
      name: "a place without a name field",
      change: { place: { ...place, name: undefined } },
    },
    { name: "an empty delivery id", change: { deliveryId: "" } },
    {
      name: "a delivery id past its limit",
      change: { deliveryId: "d".repeat(256) },
    },
    {
      name: "a thread title past its limit",
      change: { place: { ...place, threadTitle: "t".repeat(1_001) } },
      read: { place: { ...place, threadTitle: null } },
    },
    { name: "an end that is false", change: { ended: false } },
    {
      name: "an empty sender detail",
      change: { sender: { ...sender, detail: "" } },
      read: { sender: { ...sender, detail: undefined } },
    },
    {
      name: "an empty sender account id",
      change: { sender: { ...sender, accountId: "" } },
      read: { sender: { ...sender, accountId: undefined } },
    },
    {
      name: "an event's http link",
      change: { event: { ...event, url: "http://sentry.io/issues/1" } },
      read: { event: { ...event, url: null } },
    },
  ])("drops only $name from a message", ({ change, read }) => {
    const parsed = chatSubscribeV174.serverFrameSchema.parse(
      rangeFrame(externalRow({ ...EXTERNAL_MESSAGE, ...change })),
    );
    const absent = Object.fromEntries(
      Object.keys(change).map((key) => [key, undefined]),
    );

    expect(externalMessageOf(parsed)).toEqual({
      ...EXTERNAL_MESSAGE,
      ...(read ?? absent),
    });
  });

  it.each([
    { key: "connectorLine", value: { kind: "pinned", provider: "slack" } },
    {
      key: "connectorPost",
      value: { ...STAMPS.connectorPost, status: "queued" },
    },
  ])(
    "reads an unreadable $key as absent on rows and completions",
    ({ key, value }) => {
      const stamps = { ...STAMPS, [key]: value };
      const expected = { ...STAMPS, [key]: undefined };

      const [blocks] = transcripts(
        chatSubscribeV174.serverFrameSchema.parse(
          rangeFrame(assistantRow([toolCallBlock("post-1", stamps)])),
        ),
      );
      expect(blocks[0]).toEqual({
        ...stampedBlock(),
        ...expected,
        request: null,
      });
      expect(
        eventOf(chatSubscribeV174.serverFrameSchema.parse(completion(stamps))),
      ).toMatchObject(expected);
    },
  );
});

describe("a permission request about a service", () => {
  const change = {
    provider: "sentry",
    question: "Resolve this issue?",
    subject: "CHECKOUT-42",
    url: null,
    always: { action: "resolve", label: "Always allow resolving" },
  } as const;
  const listening = {
    provider: "slack",
    place: PLACE,
    thread: null,
    threadTitle: null,
    level: "everything",
    posts: { count: 200, more: true },
    receiver: null,
  } as const;

  const request: ChatRequest = {
    id: "request-1",
    kind: "permission",
    blockId: "block-1",
    responders: "owner",
    settlement: null,
    payload: {
      approval: {
        kind: "tool",
        card: {
          approvalId: "approval-1",
          kind: "tool",
          planId: null,
          actions: [],
          toolName: "traycer_post",
          description: "Change in a service",
          input: {},
          requestedAt: 5,
          reason: null,
          reviewing: null,
        },
      },
      allowScopes: ["once"],
      linkedRequestId: null,
    },
  };

  function opened(extra: Record<string, unknown>) {
    return {
      kind: "requestOpened",
      ...ENVELOPE,
      request: { ...request, payload: { ...request.payload, ...extra } },
    };
  }

  it("carries the change (with and without acceptsAlways) and what it asks to hear", () => {
    for (const nextChange of [change, { ...change, acceptsAlways: true }]) {
      const frame = opened({ change: nextChange, listening });
      expect(chatSubscribeV174.serverFrameSchema.parse(frame)).toEqual(frame);
    }
  });

  it("drops an invalid acceptsAlways without dropping the change", () => {
    expect(
      chatSubscribeV174.serverFrameSchema.parse(
        opened({ change: { ...change, acceptsAlways: "yes" }, listening }),
      ),
    ).toEqual(opened({ change, listening }));
  });

  it.each([
    { key: "change", value: { ...change, question: undefined } },
    { key: "listening", value: { ...listening, level: "all" } },
  ])("reads an unreadable $key as absent", ({ key, value }) => {
    expect(
      chatSubscribeV174.serverFrameSchema.parse(
        opened({ change, listening, [key]: value }),
      ),
    ).toEqual(opened({ change, listening, [key]: undefined }));
  });
});

describe("the cards and answers 1.74 adds keys to", () => {
  const connectorProposal = {
    catalogueId: "slack",
    reason: "To post the release note.",
    dismissed: false,
    channel: {
      state: "added",
      name: "#eng",
      url: null,
      server: { id: "1100000000000000001", name: "Acme" },
    },
    place: { name: "Launch team", state: "asked" },
  };
  const triggerProposal = {
    catalogueId: "sentry",
    scopeKey: "project:checkout-web",
    scopeLabel: "checkout-web",
    eventKind: "issue.created",
    filters: { levels: ["fatal"] },
    reason: "Find fatal checkout errors.",
    installSnapshot: { state: "connected", installKeys: ["install-1"] },
    dismissed: false,
    to: { chatId: "chat-2", name: "Sentry triage" },
    heldBecause: "turned_down",
  };
  const request = {
    requestId: "request-1",
    input: null,
    secret: null,
    settlement: {
      outcome: "allowedOnce",
      at: 2,
      by: "member",
      answers: [],
      note: null,
      byName: "Mia Chen",
      byUserId: "user-mia",
    },
  };

  function blockOn172(stamps: Record<string, unknown>) {
    const [blocks] = transcripts(
      chatSubscribeV174.serverFrameSchema.parse(
        projectChatServerFrameForVersion(
          rangeFrame(assistantRow([toolCallBlock("card-1", stamps)])),
          V174,
        ),
      ),
    );
    return blocks[0];
  }

  it.each([
    { stamps: { connectorProposal } },
    { stamps: { triggerProposal } },
    { stamps: { request } },
  ])("carries $stamps whole", ({ stamps }) => {
    expect(blockOn172(stamps)).toMatchObject(stamps);
  });

  it.each([
    {
      card: "connectorProposal",
      stamp: connectorProposal,
      key: "channel",
      value: { state: "pending", name: null, url: null },
    },
    {
      card: "connectorProposal",
      stamp: connectorProposal,
      key: "place",
      value: { name: "", state: "asked" },
    },
    {
      card: "triggerProposal",
      stamp: triggerProposal,
      key: "to",
      value: "team",
    },
    {
      card: "triggerProposal",
      stamp: triggerProposal,
      key: "heldBecause",
      value: "snoozed",
    },
  ])(
    "reads an unreadable $key as absent and keeps the card",
    ({ card, stamp, key, value }) => {
      expect(blockOn172({ [card]: { ...stamp, [key]: value } })[card]).toEqual({
        ...stamp,
        [key]: undefined,
      });
    },
  );
});

describe("a text and a question that answer an outside message", () => {
  const { answersEvent } = STAMPS;
  const textBlock = {
    type: "text",
    blockId: "text-1",
    status: "completed",
    timestamp: 5,
    text: "Looking now.",
    providerNotice: null,
  };
  const interviewBlock = {
    type: "interview",
    blockId: "interview-1",
    status: "streaming",
    timestamp: 5,
    toolName: null,
    title: "Which branch?",
    description: null,
    questions: [],
    answers: [],
    error: null,
    metadata: null,
  };
  const textDelta = {
    type: "text.delta",
    blockId: "text-1",
    timestamp: 5,
    delta: "Looking",
  };
  const interviewRequested = {
    type: "interview.requested",
    blockId: "interview-1",
    timestamp: 5,
    toolName: "ask_user",
    questions: [],
  };
  const delta = (
    event: Record<string, unknown>,
  ): ProjectedChatSubscribeServerFrame => ({
    kind: "blockDelta",
    ...ENVELOPE,
    event,
  });
  const rows = () =>
    rangeFrame(
      assistantRow([
        { ...textBlock, answersEvent },
        { ...interviewBlock, answersEvent },
      ]),
    );

  it("keeps the message answered on 1.74", () => {
    const [blocks] = transcripts(
      chatSubscribeV174.serverFrameSchema.parse(
        projectChatServerFrameForVersion(rows(), V174),
      ),
    );
    expect(blocks).toMatchObject([{ answersEvent }, { answersEvent }]);

    for (const event of [textDelta, interviewRequested]) {
      expect(
        eventOf(
          chatSubscribeV174.serverFrameSchema.parse(
            projectChatServerFrameForVersion(
              delta({ ...event, answersEvent }),
              V174,
            ),
          ),
        ),
      ).toMatchObject({ answersEvent });
    }
  });

  it.each([
    { contract: chatSubscribeV173, minor: 73 },
    { contract: chatSubscribeV172, minor: 72 },
    { contract: chatSubscribeV171, minor: 71 },
    { contract: chatSubscribeV170, minor: 70 },
    { contract: chatSubscribeV168, minor: 68 },
    { contract: chatSubscribeV157, minor: 57 },
  ])("loses only that key for 1.$minor", ({ contract, minor }) => {
    const negotiated = { major: 1, minor };
    const projected = projectChatServerFrameForVersion(rows(), negotiated);
    expect(transcripts(projected)).toEqual([[textBlock, interviewBlock]]);
    expect(contract.serverFrameSchema.safeParse(projected).success).toBe(true);

    for (const event of [textDelta, interviewRequested]) {
      const sent = projectChatServerFrameForVersion(
        delta({ ...event, answersEvent }),
        negotiated,
      );
      expect(sent).toEqual(delta(event));
      expect(contract.serverFrameSchema.safeParse(sent).success).toBe(true);
    }
  });
});
