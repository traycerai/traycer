import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  chatSubscribeV171,
  chatSubscribeV174,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { WebhookStamp } from "@traycer/protocol/environment/connector-webhooks";
import {
  assistantRow,
  bothTranscriptsFrame,
  rangeFrame,
  snapshotFrame,
  toolCallBlock,
  transcripts,
} from "./chat-subscribe-frame-fixtures";
import { STAMPS } from "./outside-conversations-fixtures";

const ENVELOPE = { hasBinaryPayload: false, epicId: "e", chatId: "c" } as const;
const AT_174 = { major: 1, minor: 74 } as const;
const BELOW_174 = [
  { major: 1, minor: 73 },
  { major: 1, minor: 72 },
  { major: 1, minor: 71 },
  { major: 1, minor: 70 },
  { major: 1, minor: 68 },
  { major: 1, minor: 61 },
  { major: 2, minor: 74 },
  null,
] as const;
const BINDING = "0f8fad5b-d9cb-469f-a165-70867728950e";

const STAMP: WebhookStamp = {
  kind: "added",
  bindingId: BINDING,
  name: "Deploys",
  instruction: "Say what shipped.",
  receiverChatId: null,
  state: "done",
  reason: null,
};

function completion(
  stamp: Record<string, unknown> | undefined,
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    ...ENVELOPE,
    event: {
      type: "tool_call.completed",
      blockId: "hook-1",
      timestamp: 5,
      toolName: "traycer_webhook",
      agentMessageSend: null,
      imageResults: [],
      ...(stamp === undefined ? {} : { webhook: stamp }),
    },
  };
}

// A webhook card beside an ordinary call.
function cardRow() {
  return assistantRow([
    toolCallBlock("hook-1", { webhook: STAMP }),
    toolCallBlock("ordinary", { toolName: "Read" }),
  ]);
}

// A snapshot as the live lines require it.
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

describe("a webhook card on chat.subscribe@1.74", () => {
  it("is kept on a completion, a snapshot's tail and a range", () => {
    const event = chatSubscribeV174.serverFrameSchema.parse(
      projectChatServerFrameForVersion(completion(STAMP), AT_174),
    );
    expect(eventOf(event)).toHaveProperty("webhook", STAMP);

    for (const frame of [liveSnapshot(cardRow()), rangeFrame(cardRow())]) {
      const [blocks] = transcripts(
        chatSubscribeV174.serverFrameSchema.parse(
          projectChatServerFrameForVersion(frame, AT_174),
        ),
      );
      expect(blocks[0]).toHaveProperty("webhook", STAMP);
    }
  });

  it.each(["ask", "added", "shown", "no-key", "resume"] as const)(
    "reads a %s card, without any address or key put in it",
    (kind) => {
      const parsed = chatSubscribeV174.serverFrameSchema.parse(
        completion({
          ...STAMP,
          kind,
          address: "https://hooks.example.test/made-up",
          key: "whk_made-up",
        }),
      );
      expect(eventOf(parsed).webhook).toEqual({ ...STAMP, kind });
    },
  );
});

describe("a webhook card below chat.subscribe@1.74", () => {
  it.each(BELOW_174)(
    "is no block of any transcript and no stamp on a completion for %j",
    (negotiated) => {
      const frames = [bothTranscriptsFrame(cardRow), rangeFrame(cardRow())].map(
        (frame) => projectChatServerFrameForVersion(frame, negotiated),
      );
      const all = frames.flatMap((frame) => transcripts(frame));
      expect(all).toHaveLength(3);
      for (const blocks of all) {
        expect(blocks.map((block) => block.blockId)).toEqual(["ordinary"]);
      }

      const event = eventOf(
        projectChatServerFrameForVersion(completion(STAMP), negotiated),
      );
      expect(event).not.toHaveProperty("webhook");
      expect(event).toHaveProperty("blockId", "hook-1");
    },
  );
});

describe("a chat with a webhook card and a post to a chat service", () => {
  const bothRow = () =>
    assistantRow([
      toolCallBlock("hook-1", { webhook: STAMP }),
      toolCallBlock("post-1", STAMPS),
    ]);
  const bothOnCompletion: ProjectedChatSubscribeServerFrame = {
    kind: "blockDelta",
    ...ENVELOPE,
    event: { ...eventOf(completion(STAMP)), ...STAMPS },
  };

  it("arrives whole on 1.74", () => {
    for (const frame of [liveSnapshot(bothRow()), rangeFrame(bothRow())]) {
      const [blocks] = transcripts(
        chatSubscribeV174.serverFrameSchema.parse(
          projectChatServerFrameForVersion(frame, AT_174),
        ),
      );
      expect(blocks).toMatchObject([
        { blockId: "hook-1", webhook: STAMP },
        { blockId: "post-1", ...STAMPS },
      ]);
    }
    expect(
      eventOf(
        chatSubscribeV174.serverFrameSchema.parse(
          projectChatServerFrameForVersion(bothOnCompletion, AT_174),
        ),
      ),
    ).toMatchObject({ webhook: STAMP, ...STAMPS });
  });

  it("arrives on 1.71 as the post's tool call alone, with none of either's fields", () => {
    const at171 = { major: 1, minor: 71 };
    const { connectorPost, connectorLine, answersEvent, ...plain } =
      toolCallBlock("post-1", STAMPS);
    for (const frame of [liveSnapshot(bothRow()), rangeFrame(bothRow())]) {
      const projected = projectChatServerFrameForVersion(frame, at171);
      expect(transcripts(projected)).toEqual([[plain]]);
      expect(
        chatSubscribeV171.serverFrameSchema.safeParse(projected).success,
      ).toBe(true);
    }

    const delta = projectChatServerFrameForVersion(bothOnCompletion, at171);
    expect(delta).toEqual(completion(undefined));
    expect(chatSubscribeV171.serverFrameSchema.safeParse(delta).success).toBe(
      true,
    );
  });
});

describe("chat.subscribe@1.71's own schema", () => {
  it("reads no card on a completion or on a transcript row", () => {
    const event = chatSubscribeV171.serverFrameSchema.parse(completion(STAMP));
    expect(eventOf(event)).not.toHaveProperty("webhook");

    for (const frame of [liveSnapshot(cardRow()), rangeFrame(cardRow())]) {
      const [blocks] = transcripts(
        chatSubscribeV171.serverFrameSchema.parse(frame),
      );
      expect(blocks.map((block) => Object.hasOwn(block, "webhook"))).toEqual([
        false,
        false,
      ]);
    }
  });

  it("still sends frames that 1.74 reads the same", () => {
    const rows = assistantRow([toolCallBlock("ordinary", {})]);
    for (const frame of [
      completion(undefined),
      liveSnapshot(rows),
      rangeFrame(rows),
    ]) {
      expect(chatSubscribeV174.serverFrameSchema.parse(frame)).toEqual(
        chatSubscribeV171.serverFrameSchema.parse(frame),
      );
    }
  });
});
