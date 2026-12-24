import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  chatSubscribeV167,
  chatSubscribeV168,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatActionAckForVersion,
  projectChatClientFrameForVersion,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  assistantRow,
  bothTranscriptsFrame,
  rangeFrame,
  snapshotFrame,
  toolCallBlock,
  transcripts,
} from "./chat-subscribe-frame-fixtures";

const STATES = ["waiting", "dismissed"] as const;
const TOOL = "traycer_propose_trigger";
const REQUIRES_168 = /requires chat\.subscribe@1\.68 or newer/;
const ENVELOPE = { hasBinaryPayload: false, epicId: "e", chatId: "c" } as const;
const AT_168 = { major: 1, minor: 68 } as const;
const BELOW_168 = [
  { major: 1, minor: 67 },
  { major: 1, minor: 61 },
  { major: 2, minor: 68 },
  null,
] as const;

const RULE = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
};

function stamp(
  state: DeferredTriggerProposalStamp["state"],
): DeferredTriggerProposalStamp {
  return { ...RULE, state };
}

const NORMAL: TriggerProposalStamp = {
  ...RULE,
  scopeLabel: "checkout-web",
  installSnapshot: { state: "connected", installKeys: ["install-1"] },
  dismissed: false,
};

function completion(
  state: DeferredTriggerProposalStamp["state"],
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    ...ENVELOPE,
    event: {
      type: "tool_call.completed",
      blockId: "deferred-1",
      timestamp: 5,
      toolName: TOOL,
      agentMessageSend: null,
      imageResults: [],
      deferredTriggerProposal: stamp(state),
    },
  };
}

// A waiting card beside a normal proposal card and an ordinary call.
function row(state: DeferredTriggerProposalStamp["state"]) {
  return assistantRow([
    toolCallBlock("deferred-1", {
      toolName: TOOL,
      deferredTriggerProposal: stamp(state),
    }),
    toolCallBlock("normal-1", { toolName: TOOL, triggerProposal: NORMAL }),
    toolCallBlock("ordinary", { toolName: "Read" }),
  ]);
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

function eventOf(frame: unknown): Record<string, unknown> {
  return z.object({ event: z.record(z.string(), z.unknown()) }).parse(frame)
    .event;
}

describe("a waiting trigger on a live completion", () => {
  it.each(STATES)(
    "keeps a %s stamp on 1.68; 1.67's leaf keeps none",
    (state) => {
      const projected = projectChatServerFrameForVersion(
        completion(state),
        AT_168,
      );
      const current = chatSubscribeV168.serverFrameSchema.parse(projected);
      expect(eventOf(current)).toMatchObject({
        deferredTriggerProposal: stamp(state),
      });
      expect(Object.hasOwn(eventOf(current), "triggerProposal")).toBe(false);

      const frozen = chatSubscribeV167.serverFrameSchema.parse(projected);
      expect(Object.hasOwn(eventOf(frozen), "deferredTriggerProposal")).toBe(
        false,
      );
    },
  );

  it.each(BELOW_168)("throws rather than strips it for %j", (negotiated) => {
    expect(() =>
      projectChatServerFrameForVersion(completion("waiting"), negotiated),
    ).toThrow(REQUIRES_168);
  });
});

describe("a waiting trigger on transcript rows", () => {
  it.each([
    { negotiated: { major: 1, minor: 67 }, kept: ["normal-1"] },
    { negotiated: { major: 1, minor: 62 }, kept: ["normal-1"] },
    { negotiated: { major: 1, minor: 61 }, kept: [] },
    { negotiated: null, kept: [] },
  ])(
    "drops the waiting card and only it from every transcript for $negotiated",
    ({ negotiated, kept }) => {
      const frames = [
        bothTranscriptsFrame(() => row("waiting")),
        rangeFrame(row("waiting")),
      ].map((frame) => projectChatServerFrameForVersion(frame, negotiated));
      const all = frames.flatMap((frame) => transcripts(frame));
      expect(all).toHaveLength(3);
      for (const blocks of all) {
        expect(blocks.map((block) => block.blockId)).toEqual([
          ...kept,
          "ordinary",
        ]);
      }
    },
  );

  it.each(STATES)(
    "keeps a %s card on 1.68 and 1.67's leaf reads none of it",
    (state) => {
      const frames = [liveSnapshot(row(state)), rangeFrame(row(state))].map(
        (frame) => projectChatServerFrameForVersion(frame, AT_168),
      );
      for (const projected of frames) {
        const [current] = transcripts(
          chatSubscribeV168.serverFrameSchema.parse(projected),
        );
        expect(current[0]).toMatchObject({
          blockId: "deferred-1",
          deferredTriggerProposal: stamp(state),
        });
        expect(Object.hasOwn(current[0], "triggerProposal")).toBe(false);
        expect(current[1]).toMatchObject({ triggerProposal: NORMAL });

        const [frozen] = transcripts(
          chatSubscribeV167.serverFrameSchema.parse(projected),
        );
        expect(JSON.stringify(frozen)).not.toContain("deferredTriggerProposal");
      }
    },
  );
});

describe("the waiting-trigger client frames", () => {
  const resolve = { kind: "resolveWaitingTriggers", ...ENVELOPE } as const;
  const dismiss = {
    kind: "dismissWaitingTrigger",
    ...ENVELOPE,
    clientActionId: "a1",
    blockId: "deferred-1",
  } as const;

  it.each([resolve, dismiss])(
    "parses $kind on 1.68 only, and sends it from 1.68 only",
    (frame) => {
      expect(chatSubscribeV168.clientFrameSchema.parse(frame)).toEqual(frame);
      expect(chatSubscribeV167.clientFrameSchema.safeParse(frame).success).toBe(
        false,
      );
      expect(projectChatClientFrameForVersion(frame, AT_168)).toEqual(frame);
      for (const negotiated of BELOW_168) {
        expect(() =>
          projectChatClientFrameForVersion(frame, negotiated),
        ).toThrow(REQUIRES_168);
      }
    },
  );

  it.each([
    { frame: resolve, extra: { blockId: "b" } },
    { frame: resolve, extra: { clientActionId: "a1" } },
    { frame: resolve, extra: { rule: { catalogueId: "sentry" } } },
    { frame: dismiss, extra: { rule: { catalogueId: "sentry" } } },
    { frame: resolve, extra: { hasBinaryPayload: true } },
  ])("refuses $frame.kind carrying $extra", ({ frame, extra }) => {
    expect(
      chatSubscribeV168.clientFrameSchema.safeParse({ ...frame, ...extra })
        .success,
    ).toBe(false);
  });

  it.each(["blockId", "clientActionId"] as const)(
    "refuses a dismiss without %s",
    (key) => {
      const { [key]: _removed, ...rest } = dismiss;
      expect(chatSubscribeV168.clientFrameSchema.safeParse(rest).success).toBe(
        false,
      );
    },
  );

  it("acknowledges a dismiss with a normal actionAck, and a resolve with none", () => {
    const ack = {
      kind: "actionAck",
      ...ENVELOPE,
      clientActionId: "a1",
      action: "dismissWaitingTrigger",
      status: "rejected",
      reason: null,
      code: "WAITING_TRIGGER_STALE",
    } as const;
    expect(chatSubscribeV168.serverFrameSchema.parse(ack)).toMatchObject(ack);
    expect(chatSubscribeV167.serverFrameSchema.safeParse(ack).success).toBe(
      false,
    );
    expect(projectChatActionAckForVersion(ack, AT_168)).toMatchObject(ack);
    for (const negotiated of BELOW_168) {
      expect(() => projectChatActionAckForVersion(ack, negotiated)).toThrow(
        REQUIRES_168,
      );
    }
    expect(
      chatSubscribeV168.serverFrameSchema.safeParse({
        ...ack,
        action: "resolveWaitingTriggers",
      }).success,
    ).toBe(false);
  });
});

describe("the private waitingTriggerStatus frame", () => {
  const status = (value: string): ProjectedChatSubscribeServerFrame => ({
    kind: "waitingTriggerStatus",
    ...ENVELOPE,
    blockId: "deferred-1",
    status: value,
  });

  it.each(["checking", "refused", "failed"])(
    "parses %s on 1.68 only and passes unchanged",
    (value) => {
      const frame = status(value);
      expect(chatSubscribeV168.serverFrameSchema.parse(frame)).toEqual(frame);
      expect(chatSubscribeV167.serverFrameSchema.safeParse(frame).success).toBe(
        false,
      );
      expect(projectChatServerFrameForVersion(frame, AT_168)).toEqual(frame);
    },
  );

  it.each([
    { status: "unavailable" },
    { status: "waiting" },
    { status: "disconnected" },
    { status: "dismissed" },
    { status: "" },
    { userId: "u1" },
    { blockId: undefined },
  ])("refuses a frame changed by %j", (change) => {
    expect(
      chatSubscribeV168.serverFrameSchema.safeParse({
        ...status("checking"),
        ...change,
      }).success,
    ).toBe(false);
  });

  it.each(BELOW_168)("throws instead of sending it to %j", (negotiated) => {
    expect(() =>
      projectChatServerFrameForVersion(status("checking"), negotiated),
    ).toThrow(/waitingTriggerStatus requires chat\.subscribe@1\.68 or newer/);
  });
});
