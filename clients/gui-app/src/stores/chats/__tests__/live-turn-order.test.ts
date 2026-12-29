import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { buildTranscriptRecordLookup } from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  projectTranscriptRows,
  assistantSliceRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import {
  savedToolCall,
  savedTurn,
} from "@/__tests__/browser/saved-conversation-messages";
import {
  DISPLAY,
  renderedInput,
} from "@/components/courier/__tests__/courier-send-fixtures";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import {
  transcriptListRows,
  transcriptRowsForView,
  visibleOrdinalRange,
} from "@/stores/chats/transcript-list-rows";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  applyRangeResponse,
  transcriptHydrationGaps,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";
import {
  answer,
  createHarness,
  inIndex,
  streamAt,
  type FakeStream,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  runningActiveTurn,
  snapshot,
  hostSnapshot,
  hostSkeleton,
  hostAnswer,
  type HostTranscript,
  userMessage,
} from "./held-records-host-fixture";
import { askAt } from "./focused-exchange-chat-fixtures";
import {
  windowOf,
  model,
  skeletonEntry,
} from "./transcript-list-rows-fixtures";
import { CONTENT } from "./windowed-session-fixtures";

vi.mock(
  "@traycer/protocol/persistence/chat-transcript/row-projection",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/persistence/chat-transcript/row-projection")
      >();
    return {
      ...actual,
      projectTranscriptRows: vi.fn(actual.projectTranscriptRows),
    };
  },
);

const active = runningActiveTurn();
const send = (step: number) => ({
  receiverAgentId: COURIER_PERSON_RECIPIENT,
  message: `Step ${step}`,
  responseId: null,
  expectReply: false,
});
const toolName = "mcp__traycer_a2a__traycer_send_message";
function savedMessages(count: number, current: boolean) {
  const steers = Array.from({ length: count }, (_, i) =>
    userMessage(`steer-${i}`, 102 + i * 3),
  );
  const turn = savedTurn(
    "reply",
    "Bot",
    steers.flatMap(({ messageId, timestamp }, i) => [
      savedToolCall(`send-${i}`, toolName, timestamp - 2, {
        detail: "",
        stamps: { agentMessageSend: send(4556 + i) },
      }),
      {
        type: "steer" as const,
        blockId: `block-${i}`,
        queueItemId: `q-${i}`,
        messageId,
        content: CONTENT,
        mode: "safe_point" as const,
        status: "completed" as const,
        timestamp,
        sender: null,
      },
    ]),
  );
  if (current)
    turn.blocks.push(
      savedToolCall("reply-4690", toolName, 1000, {
        detail: "",
        stamps: { agentMessageSend: send(4690) },
      }),
    );
  return [
    userMessage("new-prompt", 50),
    { ...turn, turnId: active.turnId, startedAt: 51, timestamp: 99 },
    ...steers,
  ];
}

function conversation(
  view: TranscriptIndex,
  count: number,
  current: boolean,
): HostTranscript {
  const messages = savedMessages(count, current);
  const records = {
    chatId: CHAT_ID,
    messages,
    events: [],
    activeTurnId: active.turnId,
  };
  const rows = projectTranscriptRows(records);
  const entries = buildRowSkeleton(records, () => "", null);
  const { classes } = focusedRowClasses(rows, messages, [], null);
  return {
    rows,
    lookup: buildTranscriptRecordLookup(messages, []),
    entries:
      view === "focused"
        ? entries.map((entry, i) => ({ ...entry, focusedClass: classes[i] }))
        : entries,
  };
}
function open(stream: FakeStream, view: TranscriptIndex, host: HostTranscript) {
  const rowCount = host.rows.length;
  const frame = snapshot({
    rowCount,
    tailFromOrdinal: rowCount,
    tailMessages: [],
  });
  answer(
    stream,
    inIndex(view, {
      ...frame,
      snapshot: {
        ...frame.snapshot,
        activeTurn: active,
        runStatus: "running",
        turnInProgress: true,
      },
    }),
  );
}
function live(stream: FakeStream) {
  const agentMessageSend = send(4690);
  const fields = { blockId: "reply-4690", toolName, agentMessageSend };
  stream.callbacks.onBlockDelta({
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    event: {
      type: "tool_call.started",
      ...fields,
      timestamp: 1000,
      input: { message: agentMessageSend.message },
    },
  });
  stream.callbacks.onBlockDelta({
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    event: {
      type: "tool_call.completed",
      ...fields,
      timestamp: 1001,
      imageResults: [],
    },
  });
}
function drawn(chat: ChatSessionState, view: TranscriptIndex) {
  const { result, unmount } = renderHook(() =>
    useRenderedMessages(
      {
        ...renderedInput([]),
        messages: chat.messages,
        events: chat.events,
        activeTurn: chat.activeTurn,
        runStatus: chat.runStatus,
        liveAssistantMessage: chat.liveAssistantMessage,
        rowContext: chat.transcriptRowContext,
      },
      DISPLAY,
    ),
  );
  const projected = result.current;
  unmount();
  const rendered =
    view === "focused"
      ? projectCourierTranscript({
          messages: projected,
          judgingApprovalIds: new Set(),
          exchangePeers: NO_EXCHANGE_PEERS,
        })
      : projected;
  return transcriptListRows({
    window: chat.transcriptWindow,
    rendered,
    projected,
    splitLongTurns: false,
    oldHistory: null,
  }).filter((row) => row.kind === "hydrated");
}
const slice = (i: number) => assistantSliceRowId(active.turnId, i, true);
const views = ["focused", "detailed"] as const;

it.each(views)(
  "keeps the complete reply in order before its index arrives in %s",
  (view) => {
    const harness = createHarness(view, true);
    try {
      const stream = streamAt(harness.session, 0);
      const host = conversation(view, 134, false);
      const state = harness.handle.store.getState;
      open(stream, view, host);
      const range = hostAnswer(host, askAt(stream, -1), 1);
      expect(range.range.rowIds).toHaveLength(20);
      stream.callbacks.onRange(range);
      // The range loads 134 sends but names just the last ten pairs.
      // On the broken list the first pair is step 4680, the last 4679.
      const before = drawn(state(), view);
      live(stream);
      vi.mocked(projectTranscriptRows).mockClear();
      const after = drawn(state(), view);
      expect(vi.mocked(projectTranscriptRows).mock.calls.length).toBe(0);
      const expected = host.rows.slice(1).map((r) => r.rowId);
      expect(after.at(-3)?.key).toBe(slice(133));
      if (view === "focused") {
        const steps = after.flatMap((row) =>
          row.model.role === "assistant"
            ? row.model.segments.flatMap((segment) =>
                segment.kind === "text" ? [segment.markdown] : [],
              )
            : [],
        );
        expect(steps).toEqual(
          Array.from({ length: 135 }, (_, i) => "Step " + String(4556 + i)),
        );
      }
      expect(before.map((r) => r.key)).toEqual(
        view === "focused" ? expected : [...expected, slice(134)],
      );
      expect(after.map((r) => r.key)).toEqual([...expected, slice(134)]);
      expect(visibleOrdinalRange(after, 0, 248)).toBeNull();
      expect(after.slice(248).map((r) => r.ordinal)).toEqual([
        ...range.range.rowIds.map((_, i) => range.range.fromOrdinal + i),
        null,
      ]);
      for (const [fromOrdinal, toOrdinal] of [
        [0, 255],
        [255, host.rows.length],
      ]) {
        stream.callbacks.onSkeletonChunk(
          hostSkeleton(host, 1, { fromOrdinal, toOrdinal }),
        );
        expect(drawn(state(), view).map((r) => r.key)).toEqual([
          ...expected,
          slice(134),
        ]);
      }
    } finally {
      harness.handle.dispose();
    }
  },
);

it.each(["accepted send", "unavailable prompt"])(
  "does not project the whole history per token with an %s",
  (scenario) => {
    const harness = createHarness("detailed", true);
    try {
      const stream = streamAt(harness.session, 0);
      const host = conversation("detailed", 12, false);
      open(stream, "detailed", host);
      stream.callbacks.onRange(hostAnswer(host, askAt(stream, -1), 1));
      stream.callbacks.onSkeletonChunk(
        hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
      );
      live(stream);
      if (scenario === "accepted send") {
        const message = userMessage("next", 1002);
        if (message.role !== "user") throw new Error("Expected a user message");
        stream.callbacks.onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          message,
        });
      } else {
        harness.handle.store.getState().holdJumpTranscriptOrdinal(0);
        const reply = hostAnswer(host, askAt(stream, -1), 1);
        expect(reply.range.fromOrdinal).toBe(0);
        stream.callbacks.onRange({
          ...reply,
          range: {
            ...reply.range,
            incompleteRowIds: ["new-prompt"],
            messages: reply.range.messages.filter(
              (row) => row.messageId !== "new-prompt",
            ),
          },
        });
      }
      for (let i = 0; i < 3; i++) {
        stream.callbacks.onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "text.delta",
            blockId: "tail",
            timestamp: 1003 + i,
            delta: "more",
          },
        });
        const state = harness.handle.store.getState();
        const { transcriptWindow } = state;
        expect(transcriptWindow.skeletonComplete).toBe(true);
        if (scenario === "unavailable prompt")
          expect(transcriptWindow.unavailableRowIds).toContain("new-prompt");
        vi.mocked(projectTranscriptRows).mockClear();
        const rows = drawn(state, "detailed");
        expect(
          rows.filter((row) => row.ordinal === null).map((row) => row.key),
        ).toEqual(
          scenario === "accepted send" ? [slice(12), "next"] : [slice(12)],
        );
        expect(vi.mocked(projectTranscriptRows).mock.calls.length).toBe(0);
      }
    } finally {
      harness.handle.dispose();
    }
  },
);

function orders<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item) =>
    orders(items.filter((x) => x !== item)).map((rest) => [item, ...rest]),
  );
}
const schedules = orders(["tail", "range", "live", "index"] as const);
for (const view of views) {
  it.each(schedules.map((order) => ({ order, name: order.join(", ") })))(
    view + " $name",
    ({ order }) => {
      const harness = createHarness(view, true);
      try {
        const stream = streamAt(harness.session, 0);
        const host = conversation(view, 12, false);
        const state = harness.handle.store.getState;
        open(stream, view, host);
        const request = askAt(stream, -1);
        // A subsequent authoritative snapshot includes the send it follows.
        const tail =
          order.indexOf("live") < order.indexOf("tail")
            ? conversation(view, 12, true)
            : host;
        const actions = {
          tail: () =>
            stream.callbacks.onWindowedSnapshot(
              inIndex(view, hostSnapshot(tail, 1)),
            ),
          range: () => stream.callbacks.onRange(hostAnswer(host, request, 1)),
          live: () => live(stream),
          index: () =>
            stream.callbacks.onSkeletonChunk(
              hostSkeleton(host, 1, {
                fromOrdinal: 0,
                toOrdinal: host.rows.length,
              }),
            ),
        };
        const expected = [...host.rows.map((row) => row.rowId), slice(12)];
        const published: ChatSessionState[] = [];
        const stop = harness.handle.store.subscribe((chat) =>
          published.push(chat),
        );
        for (const event of order) actions[event]();
        stop();
        for (const chat of published) {
          const keys = drawn(chat, view).map((r) => r.key);
          const seen = new Set(keys);
          expect(seen.size).toBe(keys.length);
          // The only optional extra in Detailed is the trailing running
          // indicator. A partial timeline can never skip an earlier send.
          if (seen.has(slice(0)) && seen.has(slice(12))) {
            expect(keys).toEqual(
              seen.has("new-prompt") ? expected : expected.slice(1),
            );
          }
          expect(keys.filter((key) => expected.includes(key))).toEqual(
            expected.filter((key) => seen.has(key)),
          );
        }
        const end = drawn(state(), view);
        expect(
          end.map((row) => row.key).filter((k) => k !== "new-prompt"),
        ).toEqual(expected.slice(1));
      } finally {
        harness.handle.dispose();
      }
    },
  );
}

it("orders unplaced siblings around only a current named gap, keeping its demand", () => {
  const gap = { ...skeletonEntry(slice(1)), focusedClass: "drawn" as const };
  const input = {
    rowCount: 2,
    invalidated: false,
    skeletonComplete: false,
    spans: [],
    liveMessages: savedMessages(2, true),
  };
  const { result, unmount } = renderHook(() =>
    useRenderedMessages(renderedInput(input.liveMessages), DISPLAY),
  );
  const rendered = result.current.filter(
    (row) => row.id === slice(0) || row.id === slice(2),
  );
  unmount();
  const rows = (current: boolean) =>
    transcriptListRows({
      window: windowOf({
        ...input,
        skeleton: current ? [undefined, gap] : [],
        carriedSkeleton: current ? [] : [undefined, gap],
      }),
      rendered,
      splitLongTurns: false,
      oldHistory: null,
    });
  const view = {
    withheldRowIds: new Set<string>(),
    hidesUnloadedRow: () => true,
  };
  const shown = transcriptRowsForView(rows(true), view);
  expect(shown.map((r) => r.key)).toEqual([slice(0), slice(1), slice(2)]);
  expect(shown.map((r) => r.ordinal)).toEqual([null, 1, null]);
  expect(visibleOrdinalRange(shown, 0, 3)).toEqual({
    fromOrdinal: 1,
    toOrdinal: 2,
  });
  expect(transcriptRowsForView(rows(false), view).map((r) => r.key)).toEqual([
    slice(0),
    slice(2),
  ]);
  expect(
    transcriptRowsForView(rows(true), {
      ...view,
      withheldRowIds: new Set([slice(1)]),
    }).map((r) => r.key),
  ).toEqual([slice(0), slice(2)]);
});

it("keeps an unavailable slice between its siblings without waiting for another frame", () => {
  const keys = [slice(0), slice(1), slice(2)];
  const base = windowOf({
    rowCount: 2,
    skeletonComplete: true,
    invalidated: false,
    spans: [{ fromOrdinal: 0, rowIds: [slice(0)] }],
    skeleton: keys.slice(0, 2).map(skeletonEntry),
  });
  const range = {
    epoch: base.epoch,
    requestId: "missing",
    fromOrdinal: 1,
    rowIds: [slice(1)],
    messages: [],
    events: [],
    rowContext: {},
    reachedStart: false,
    reachedEnd: true,
  };
  const missing = applyRangeResponse(
    base,
    { ...range, incompleteRowIds: [slice(1)] },
    null,
    null,
  );
  const rows = transcriptListRows({
    window: missing,
    rendered: [model(slice(0)), model(slice(2))],
    splitLongTurns: false,
    oldHistory: null,
  });
  const view = {
    withheldRowIds: new Set<string>(),
    hidesUnloadedRow: () => true,
  };
  const shown = transcriptRowsForView(rows, view);
  expect(shown.map((r) => r.key)).toEqual(keys);
  expect(shown[1]).toMatchObject({
    kind: "placeholder",
    ordinal: 1,
    unavailable: true,
    provenance: "index",
  });
  expect(shown[2]).toMatchObject({ kind: "hydrated", ordinal: null });
  expect(
    transcriptHydrationGaps(missing, { fromOrdinal: 1, toOrdinal: 2 }),
  ).toEqual([]);
  expect(
    transcriptRowsForView(rows, { ...view, hidesIndexedRow: () => true }),
  ).toHaveLength(2);
  const served = applyRangeResponse(
    missing,
    { ...range, incompleteRowIds: [] },
    null,
    null,
  );
  const filled = transcriptListRows({
    window: served,
    rendered: keys.map(model),
    splitLongTurns: false,
    oldHistory: null,
  });
  expect(filled.map((r) => r.key)).toEqual(keys);
  expect(filled[1]).toMatchObject({ kind: "hydrated", ordinal: 1 });
});
