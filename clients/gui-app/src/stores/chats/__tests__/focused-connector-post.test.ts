import { expect, it } from "vitest";
import { buildTranscriptRecordLookup } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/schemas";
import {
  asListed,
  drawRun,
  outsideRow,
  post,
  posted,
  priya,
  turn,
  words,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  event,
  steer,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import {
  answer,
  createHarness,
  focusedFrame,
  streamAt,
  type FakeStream,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  runningActiveTurn,
  hostSnapshot,
  hostSkeleton,
} from "./held-records-host-fixture";

const active = runningActiveTurn();
const first = outsideRow(priya("new-prompt", 50));
const second = outsideRow(priya("next", 53));
const before = {
  ...turn(active.turnId, 51, [words("start", 52, null)]),
  blocksVersion: 1,
};
const checking = post("56", 54, first.messageId, {
  status: "checking",
  cause: null,
  dismissed: false,
});
const arrived = posted("56", 54, first.messageId);

function publish(stream: FakeStream, messages: Message[], stopped: boolean) {
  const events = [event("turn.started", active.turnId, first.messageId, 51)];
  if (stopped) events.push(event("turn.stopped", active.turnId, null, 56));
  const input = {
    chatId: CHAT_ID,
    messages,
    events,
    activeTurnId: stopped ? null : active.turnId,
  };
  const host = {
    rows: projectTranscriptRows(input),
    entries: buildRowSkeleton(input, () => "", null),
    lookup: buildTranscriptRecordLookup(messages, events),
  };
  const epoch = messages.includes(second) ? 2 : 1;
  const frame = focusedFrame(hostSnapshot(host, epoch));
  answer(stream, {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      activeTurn: stopped ? null : active,
      runStatus: stopped ? "idle" : "running",
      turnInProgress: !stopped,
    },
  });
  stream.callbacks.onSkeletonChunk(
    hostSkeleton(host, epoch, { fromOrdinal: 0, toOrdinal: host.rows.length }),
  );
}

function receivePost(stream: FakeStream, block: typeof checking) {
  // Tool deltas carry the block but no assistant message ID. The host's
  // snapshot of the split can still be queued when the delta arrives.
  stream.callbacks.onBlockDelta({
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    event: {
      type: "tool_call.completed",
      blockId: block.blockId,
      timestamp: block.timestamp,
      toolName: block.toolName,
      agentMessageSend: null,
      imageResults: [],
      connectorPost: block.connectorPost,
      answersEvent: block.answersEvent,
    },
  });
}

const after = {
  ...turn(active.turnId, 53, [steer(second.messageId, 53), checking]),
  messageId: "continuation",
  blocksVersion: 2,
};

it.each(["before", "after"])(
  "settles a checking post when the steer split arrives %s Stop",
  (arrival) => {
    const harness = createHarness("focused", true);
    try {
      const stream = streamAt(harness.session, 0);
      const state = harness.handle.store.getState;
      publish(stream, [first, before], false);
      receivePost(stream, checking);
      expect(state().messages).toContainEqual(
        expect.objectContaining({
          messageId: before.messageId,
          blocksVersion: 2,
        }),
      );
      if (arrival === "before") {
        publish(stream, [first, before, second, after], false);
        expect(state().messages).toContainEqual(before);
      }
      stream.callbacks.onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        runStatus: "idle",
        activeTurn: null,
        pendingFallback: undefined,
        pendingReturn: undefined,
        lastFailedAttempt: undefined,
      });
      const final = {
        ...after,
        blocksVersion: 5,
        blocks: [
          steer(second.messageId, 53),
          arrived,
          posted("69", 55, second.messageId),
        ],
      };
      publish(stream, [first, before, second, final], true);
      const chat = state();
      expect(chat.messages.filter((m) => m.role === "assistant")).toEqual([
        before,
        final,
      ]);
      const { lines } = drawRun(
        chat.messages.map((m) => messageSchema.parse(m)),
        chat,
        [],
        asListed,
      );
      expect([...lines.values()]).toMatchObject([{ count: 2, active: 0 }]);
      const [line] = lines.values();
      const parts = line.conversations.flatMap((group) => group.parts);
      for (const [blockId, answers] of [
        [checking.blockId, first.messageId],
        ["69", second.messageId],
      ]) {
        expect(
          parts.find(({ post }) => post?.blockId === blockId)?.post,
        ).toMatchObject({ status: "posted", answers });
      }
    } finally {
      harness.handle.dispose();
    }
  },
);

it("keeps an unconfirmed send on the earlier record when another moves across a steer", () => {
  const harness = createHarness("focused", true);
  try {
    const stream = streamAt(harness.session, 0);
    publish(stream, [first, before], false);
    receivePost(
      stream,
      post("other", 53, first.messageId, {
        status: "checking",
        cause: null,
        dismissed: false,
      }),
    );
    receivePost(stream, checking);
    publish(stream, [first, before, second, after], false);
    const chat = harness.handle.store.getState();
    const earlier = chat.messages.find((m) => m.messageId === before.messageId);
    expect(earlier).toMatchObject({
      blocksVersion: 2,
      blocks: [
        { blockId: "start" },
        { blockId: "other", connectorPost: { status: "checking" } },
      ],
    });
    expect(chat.messages).toContainEqual(after);
  } finally {
    harness.handle.dispose();
  }
});

it.each(["checking", "posted"] as const)(
  "keeps a %s post on the continuation alongside newer text",
  (status) => {
    const harness = createHarness("focused", true);
    try {
      const stream = streamAt(harness.session, 0);
      const assistants = () =>
        harness.handle.store
          .getState()
          .messages.filter((m) => m.role === "assistant");
      publish(stream, [first, before], false);
      receivePost(stream, checking);
      // A publication read that began before the send can finish after its
      // delta. The next text is already on the continuation when the host
      // tells us the send also belongs there.
      const split = steer(second.messageId, 53);
      publish(
        stream,
        [
          first,
          before,
          second,
          { ...after, blocks: [split], blocksVersion: 1 },
        ],
        false,
      );
      for (const delta of status === "checking" ? ["later"] : ["lat", "er"]) {
        stream.callbacks.onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: { type: "text.delta", blockId: "more", timestamp: 55, delta },
        });
      }
      const text = { type: "text", blockId: "more", text: "later" };
      const version = status === "checking" ? 2 : 3;
      expect(assistants()).toMatchObject([
        { blocks: [...before.blocks, { blockId: checking.blockId }] },
        { blocksVersion: version, blocks: [split, text] },
      ]);
      const stamp = status === "checking" ? checking : arrived;
      publish(
        stream,
        [
          first,
          before,
          second,
          { ...after, blocks: [split, stamp], blocksVersion: version },
        ],
        false,
      );
      expect(assistants()).toMatchObject([
        before,
        { messageId: after.messageId, blocks: [split, stamp, text] },
      ]);
      // The receipt can settle before the publication catches up to the text.
      publish(
        stream,
        [
          first,
          before,
          second,
          { ...after, blocksVersion: 3, blocks: [split, arrived] },
        ],
        false,
      );
      expect(assistants()).toMatchObject([
        before,
        { messageId: after.messageId, blocks: [split, arrived, text] },
      ]);
    } finally {
      harness.handle.dispose();
    }
  },
);
