import { describe, expect, it } from "vitest";
import { chatSubscribeV178, chatSubscribeV179 } from "../subscribe";
import {
  chatRangeResponseSchema,
  chatLoadRangeRequestSchema,
} from "../subscribe-windowed";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { projectChatServerFrameForVersion } from "../chat-frame-compat";

const heldTurn = {
  generation: "generation-1",
  turnId: "turn-1",
  messageId: "assistant-1",
  blocksVersion: 7,
  digest: "ordered-run-digest",
};
const request = {
  requestId: "range-1",
  epoch: 2,
  fromOrdinal: 4,
  toOrdinal: 8,
  maxBytes: 65536,
  heldTurn,
};
const response = {
  requestId: "range-1",
  epoch: 2,
  fromOrdinal: 4,
  rowIds: ["assistant:turn-1:part:0"],
  messages: [],
  events: [],
  rowContext: {},
  reachedStart: false,
  reachedEnd: false,
};
const assistant = messageSchema.parse({
  role: "assistant",
  messageId: "assistant-1",
  sender: {
    type: "agent",
    harnessId: "codex",
    agentId: "agent-1",
    displayName: null,
    reply: { expectsReply: false },
    inReplyTo: null,
  },
  blocks: [],
  startedAt: 1,
  timestamp: 2,
  turnId: "turn-1",
  usage: null,
  reasoningEffort: null,
  serviceTier: null,
  imageResolutions: [],
});

describe("chat.subscribe@1.79 held turn range wire", () => {
  it("accepts the bounded held-turn offer only on 1.79", () => {
    expect(chatLoadRangeRequestSchema.parse(request).heldTurn).toEqual(
      heldTurn,
    );
    const frame = {
      kind: "loadRange",
      epicId: "epic-1",
      chatId: "chat-1",
      hasBinaryPayload: false,
      request,
    };
    expect(chatSubscribeV179.clientFrameSchema.safeParse(frame).success).toBe(
      true,
    );
    const oldFrame = chatSubscribeV178.clientFrameSchema.safeParse(frame);
    expect(oldFrame.success).toBe(true);
    if (oldFrame.success && oldFrame.data.kind === "loadRange")
      expect(oldFrame.data.request).not.toHaveProperty("heldTurn");
    expect(chatSubscribeV179.schemaVersion).toEqual({ major: 1, minor: 79 });
  });

  it("accepts coverage for an ordered run and rejects an empty coverage", () => {
    const coverage = {
      ...heldTurn,
      kind: "coverage",
      fromOrdinal: 4,
      count: 5,
    };
    expect(
      chatRangeResponseSchema.safeParse({
        ...response,
        rowIds: Array.from({ length: 5 }, (_, i) => `row-${i}`),
        messages: [assistant],
        heldTurn: coverage,
      }).success,
    ).toBe(true);
    expect(
      chatRangeResponseSchema.safeParse({
        ...response,
        heldTurn: { ...coverage, count: 0 },
      }).success,
    ).toBe(false);
  });

  it("accepts unchanged only with ordinary row metadata and empty body arrays", () => {
    const unchanged = { ...heldTurn, kind: "unchanged" };
    expect(
      chatRangeResponseSchema.safeParse({ ...response, heldTurn: unchanged })
        .success,
    ).toBe(true);
    expect(
      chatRangeResponseSchema.safeParse({
        ...response,
        messages: [assistant],
        heldTurn: unchanged,
      }).success,
    ).toBe(false);
    expect(
      chatRangeResponseSchema.safeParse({
        ...response,
        rowIds: [],
        heldTurn: unchanged,
      }).success,
    ).toBe(false);
  });

  it("projects the new range metadata away for older negotiated lines", () => {
    const frame = {
      kind: "range",
      epicId: "epic-1",
      chatId: "chat-1",
      hasBinaryPayload: false,
      range: { ...response, heldTurn: { ...heldTurn, kind: "unchanged" } },
    } as const;
    const current = projectChatServerFrameForVersion(frame, {
      major: 1,
      minor: 79,
    });
    if (current.kind === "range") expect(current.range).toEqual(frame.range);
    for (let minor = 0; minor <= 78; minor += 1) {
      const old = projectChatServerFrameForVersion(frame, { major: 1, minor });
      if (old.kind === "range")
        expect(old.range, `minor ${minor}`).not.toHaveProperty("heldTurn");
    }
  });
});
