import { describe, expect, it } from "vitest";
import { z } from "zod";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSubscribeV157,
  chatSubscribeV168,
  chatSubscribeV170,
  chatSubscribeV171,
  type ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  assistantRow,
  rangeFrame,
  snapshotFrame,
  toolCallBlock,
  transcripts,
} from "./chat-subscribe-frame-fixtures";
import {
  EXTERNAL_MESSAGE,
  externalRow,
  PLACE,
  STAMPS,
} from "./outside-conversations-fixtures";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const V171 = { major: 1, minor: 71 } as const;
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

// A snapshot as the live line requires it.
function liveSnapshot(
  message: Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  const base = snapshotFrame(message);
  return {
    ...base,
    snapshot: {
      ...z.record(z.string(), z.unknown()).parse(base.snapshot),
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history: { value: { version: 1, state: "new" }, revision: 0 },
      codexGoal: null,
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

describe("chat.subscribe@1.71: conversations outside Traycer", () => {
  it("is the registered line, over 1.70's open request and client frames", () => {
    expect(line.latestMinor).toBe(71);
    expect(line.versions[71].contract).toBe(chatSubscribeV171);
    expect(chatSubscribeV171.openRequestSchema).toBe(
      chatSubscribeV170.openRequestSchema,
    );
    expect(chatSubscribeV171.clientFrameSchema).toBe(
      chatSubscribeV170.clientFrameSchema,
    );
  });

  it("carries a tool call's three stamps whole on rows and a completion", () => {
    const frames = [
      liveSnapshot(assistantRow([stampedBlock()])),
      rangeFrame(assistantRow([stampedBlock()])),
    ];
    for (const frame of frames) {
      const [blocks] = transcripts(
        chatSubscribeV171.serverFrameSchema.parse(
          projectChatServerFrameForVersion(frame, V171),
        ),
      );
      expect(blocks[0]).toMatchObject(STAMPS);
    }
    expect(
      eventOf(
        chatSubscribeV171.serverFrameSchema.parse(
          projectChatServerFrameForVersion(completion(STAMPS), V171),
        ),
      ),
    ).toMatchObject(STAMPS);
  });

  it.each([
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

  it("carries an external message's new keys whole on 1.71, in a frame 1.70 reads", () => {
    const frame = rangeFrame(externalRow(EXTERNAL_MESSAGE));

    expect(
      externalMessageOf(chatSubscribeV171.serverFrameSchema.parse(frame)),
    ).toEqual(EXTERNAL_MESSAGE);
    expect(
      chatSubscribeV170.serverFrameSchema.safeParse(
        projectChatServerFrameForVersion(frame, { major: 1, minor: 70 }),
      ).success,
    ).toBe(true);
  });

  it.each([
    { key: "note", value: { kind: "pinned" } },
    { key: "event", value: { kind: "pull_request" } },
    { key: "place", value: { ...EXTERNAL_MESSAGE.place, name: undefined } },
  ])(
    "reads an unreadable message $key as absent and keeps the rest",
    ({ key, value }) => {
      const parsed = chatSubscribeV171.serverFrameSchema.parse(
        rangeFrame(externalRow({ ...EXTERNAL_MESSAGE, [key]: value })),
      );

      expect(externalMessageOf(parsed)).toEqual({
        ...EXTERNAL_MESSAGE,
        [key]: undefined,
      });
    },
  );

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
        chatSubscribeV171.serverFrameSchema.parse(
          rangeFrame(assistantRow([toolCallBlock("post-1", stamps)])),
        ),
      );
      expect(blocks[0]).toEqual({
        ...stampedBlock(),
        ...expected,
        request: null,
      });
      expect(
        eventOf(chatSubscribeV171.serverFrameSchema.parse(completion(stamps))),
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

  it("carries the change and what it asks to hear", () => {
    const frame = opened({ change, listening });
    expect(chatSubscribeV171.serverFrameSchema.parse(frame)).toEqual(frame);
  });

  it.each([
    { key: "change", value: { ...change, question: undefined } },
    { key: "listening", value: { ...listening, level: "all" } },
  ])("reads an unreadable $key as absent", ({ key, value }) => {
    expect(
      chatSubscribeV171.serverFrameSchema.parse(
        opened({ change, listening, [key]: value }),
      ),
    ).toEqual(opened({ change, listening, [key]: undefined }));
  });
});

describe("the cards and answers 1.71 adds keys to", () => {
  const connectorProposal = {
    catalogueId: "slack",
    reason: "To post the release note.",
    dismissed: false,
    channel: { state: "added", name: "#eng", url: null },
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
    },
  };

  function blockOn171(stamps: Record<string, unknown>) {
    const [blocks] = transcripts(
      chatSubscribeV171.serverFrameSchema.parse(
        projectChatServerFrameForVersion(
          rangeFrame(assistantRow([toolCallBlock("card-1", stamps)])),
          V171,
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
    expect(blockOn171(stamps)).toMatchObject(stamps);
  });

  it.each([
    {
      card: "connectorProposal",
      stamp: connectorProposal,
      key: "channel",
      value: { state: "pending", name: null, url: null },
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
      expect(blockOn171({ [card]: { ...stamp, [key]: value } })[card]).toEqual({
        ...stamp,
        [key]: undefined,
      });
    },
  );
});
