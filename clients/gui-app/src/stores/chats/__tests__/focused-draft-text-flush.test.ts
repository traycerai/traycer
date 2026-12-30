import type { OpenRuntimeEvent } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreApi } from "zustand/vanilla";
import {
  createChatSessionStore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  BROWSER_STREAM_FLUSH_TIMERS,
  createStreamFlushCoordinator,
  HIDDEN_FLUSH_INTERVAL_MS,
  VISIBLE_FLUSH_MIN_INTERVAL_MS,
} from "@/stores/chats/stream-flush-coordinator";
import {
  answer,
  fakeStreams,
  focusedFrame,
  oneRow,
  storeOptions,
  streamAt,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  indexChanged,
  userMessage,
} from "./held-records-host-fixture";
import { assistantWithBlocks, runningTurn } from "./windowed-session-fixtures";
import { parseRecordFixture } from "./parse-record-fixture";

const handles: ChatSessionStoreHandle[] = [];
let ts = 10;

function openStore(focusedSupported: boolean) {
  const session = fakeStreams(focusedSupported, null);
  const beside = fakeStreams(focusedSupported, null);
  const handle = createChatSessionStore({
    ...storeOptions(session),
    streamFlushCoordinator: createStreamFlushCoordinator(
      BROWSER_STREAM_FLUSH_TIMERS,
    ),
    transcriptViews: {
      opensIn: "focused",
      streamClientFactory: beside.factory,
    },
  });
  handles.push(handle);
  const stream = streamAt(session, 0);
  return {
    handle,
    beside,
    stream,
    callbacks: stream.callbacks,
    state: () => handle.store.getState(),
  };
}

function openSeatedFocused() {
  const created = openStore(true);
  const base = focusedFrame(oneRow("u-1", 1));
  answer(created.stream, {
    ...base,
    snapshot: {
      ...base.snapshot,
      rowCount: 2,
      indexRevision: 1,
      runStatus: "running",
      activeTurn: runningTurn("turn-1"),
      tail: {
        fromOrdinal: 0,
        messages: [
          ...base.snapshot.tail.messages,
          assistantWithBlocks("a-live", 5, "turn-1", []),
        ],
        events: [],
      },
    },
  });
  return {
    ...created,
    send: (event: OpenRuntimeEvent) => emit(created.callbacks, event),
  };
}

const emit = (cb: ChatStreamCallbacks, event: OpenRuntimeEvent): void =>
  cb.onBlockDelta({
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    event,
  });

const text = (cb: ChatStreamCallbacks, blockId: string, delta: string): void =>
  emit(cb, { type: "text.delta", blockId, timestamp: ts++, delta });

const setTurn = (cb: ChatStreamCallbacks, turnId: string | null): void =>
  cb.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: turnId === null ? "idle" : "running",
    activeTurn: turnId === null ? null : runningTurn(turnId),
  });

function blockText(
  state: ChatSessionState,
  blockId: string,
  kind: "text" | "reasoning",
): string {
  const seated = state.messages.find((e) => e.messageId === "a-live");
  let blocks = state.liveAssistantMessage?.blocks ?? [];
  if (seated !== undefined) {
    blocks = seated.role === "assistant" ? seated.blocks : [];
  }
  const block = blocks.find((b) => b.blockId === blockId && b.type === kind);
  if (block?.type === "text") return block.text;
  if (block?.type === "reasoning") return block.content;
  return "";
}

function trackRedraws(
  store: StoreApi<ChatSessionState>,
  scope: "transcript" | "live",
) {
  let count = 0;
  let lastAt = performance.now();
  store.subscribe((s, p) => {
    const changed =
      scope === "live"
        ? s.liveAssistantMessage !== p.liveAssistantMessage
        : s.messages !== p.messages ||
          s.transcriptWindow !== p.transcriptWindow;
    if (!changed) return;
    count += 1;
    lastAt = performance.now();
  });
  return { count: () => count, lastAt: () => lastAt, reset: () => (count = 0) };
}

const frame = (): void => void vi.advanceTimersByTime(16);
const step = (run: () => void): void => {
  vi.advanceTimersByTime(VISIBLE_FLUSH_MIN_INTERVAL_MS);
  run();
  frame();
};

const BROWSER = {
  hostId: "h-1",
  sessionId: "s-1",
  tabId: "tab-1",
  profile: "primary",
} as const;

function openRecordFocused() {
  const created = openStore(true);
  const deliver = created.callbacks.onRecordFrame;
  if (!deliver) throw new Error("Expected record stream");
  const turnId = "t/turn-1";
  const base = focusedFrame(oneRow("u-1", 1));
  const opening = parseRecordFixture({
    ...base,
    snapshot: {
      ...base.snapshot,
      recordIndexRevision: 1,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      runStatus: "running",
      activeTurn: runningTurn("turn-1"),
      turns: [
        {
          turnId,
          state: "present",
          order: [{ kind: "message", id: "a-live", tag: "0" }],
          placement: {
            epoch: 1,
            indexRevision: 1,
            rows: [
              {
                rowId: "assistant:turn-1",
                ordinal: 0,
                hidden: false,
                context: {},
              },
            ],
          },
          terminal: false,
        },
      ],
      liveTurnIds: [turnId],
      tail: {
        ...base.snapshot.tail,
        fromOrdinal: 0,
        messages: [assistantWithBlocks("a-live", 5, "turn-1", [])],
        recordTags: { messages: { "a-live": "0" }, events: {} },
      },
    },
  });
  deliver(opening);
  let tag = 0;
  const send = (event: OpenRuntimeEvent) => {
    const from = String(tag);
    tag += 1;
    deliver({
      kind: "record",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      turnId,
      recordKind: "message",
      id: "a-live",
      from,
      to: String(tag),
      change: { op: "delta", event },
    });
  };
  return { ...created, send };
}

describe("focused chat draft-text flush", () => {
  beforeEach(() => {
    ts = 10;
    vi.useFakeTimers();
  });
  afterEach(() => {
    while (handles.length > 0) handles.pop()?.dispose();
    vi.useRealTimers();
  });

  it.each(["records", "block deltas"])(
    "draws stamped text on the next frame and batches only continuing Focused drafts with %s",
    (path) => {
      const { handle, state, send } =
        path === "records" ? openRecordFocused() : openSeatedFocused();
      expect(state().transcriptWindow.focused).not.toBeNull();
      expect(state().liveAssistantMessage).toBeNull();
      const tracker = trackRedraws(handle.store, "transcript");

      let shown = "";
      for (const delta of ["first", "-next", "-last"]) {
        step(() =>
          send({
            type: "text.delta",
            blockId: "shown",
            timestamp: ts++,
            delta,
            ...(shown === "" ? { browserSession: BROWSER } : {}),
          }),
        );
        shown += delta;
        expect(blockText(state(), "shown", "text")).toBe(shown);
      }

      for (const kind of ["reasoning", "text"] as const) {
        const id = kind === "reasoning" ? "r-1" : "t-1";
        vi.advanceTimersByTime(VISIBLE_FLUSH_MIN_INTERVAL_MS);
        tracker.reset();
        send({
          type: `${kind}.delta`,
          blockId: id,
          timestamp: ts++,
          delta: "0",
        });
        expect(tracker.count()).toBe(0);
        frame();
        expect(tracker.count()).toBe(1);
        expect(blockText(state(), id, kind)).toBe("0");

        tracker.reset();
        const start = tracker.lastAt();
        let expected = "0";
        for (const chunk of ["-1", "-2", "-3"]) {
          expected += chunk;
          step(() =>
            send({
              type: `${kind}.delta`,
              blockId: id,
              timestamp: ts++,
              delta: chunk,
            }),
          );
          expect(tracker.count()).toBe(0);
        }
        vi.advanceTimersByTime(
          start + HIDDEN_FLUSH_INTERVAL_MS - performance.now() - 1,
        );
        expect(tracker.count()).toBe(0);
        vi.advanceTimersByTime(1);
        expect(tracker.count()).toBe(1);
        expect(blockText(state(), id, kind)).toBe(expected);
      }
      expect(
        state().transcriptWindow.records.messages.get("a-live")?.record,
      ).toEqual(state().messages.find((m) => m.messageId === "a-live"));
    },
  );

  it.each(["records", "block deltas"])(
    "keeps new blocks and browser text on the next frame when plain text follows in the same batch with %s",
    (path) => {
      const { handle, state, send } =
        path === "records" ? openRecordFocused() : openSeatedFocused();
      const tracker = trackRedraws(handle.store, "transcript");
      const piece = (
        delta: string,
        stamp: { browserSession?: typeof BROWSER },
      ) =>
        send({
          type: "text.delta",
          blockId: "b",
          timestamp: ts++,
          delta,
          ...stamp,
        });

      step(() => {
        piece("0", {});
        piece("1", {});
      });
      expect(tracker.count()).toBe(1);

      step(() => {
        piece("2", { browserSession: BROWSER });
        piece("3", {});
      });
      expect(tracker.count()).toBe(2);

      step(() => piece("4", {}));
      expect(blockText(state(), "b", "text")).toBe("01234");
    },
  );

  it("drains waiting draft text immediately in order on tool_call.started and text.completed", () => {
    const { callbacks, state } = openSeatedFocused();
    text(callbacks, "t-1", "A");
    frame();
    step(() => text(callbacks, "t-1", "B"));
    expect(blockText(state(), "t-1", "text")).toBe("A");

    emit(callbacks, {
      type: "tool_call.started",
      blockId: "tool-1",
      timestamp: ts++,
      toolName: "read_file",
      agentMessageSend: null,
    });
    frame();
    expect(blockText(state(), "t-1", "text")).toBe("AB");

    step(() => text(callbacks, "t-1", "C"));
    step(() => text(callbacks, "t-1", "D"));
    expect(blockText(state(), "t-1", "text")).toBe("ABC");

    emit(callbacks, {
      type: "text.completed",
      blockId: "t-1",
      timestamp: ts++,
    });
    frame();
    const row = state().messages.find((e) => e.messageId === "a-live");
    expect(row?.role === "assistant" ? row.blocks : []).toMatchObject([
      { type: "text", blockId: "t-1", status: "completed", text: "ABCD" },
      { type: "tool_call", blockId: "tool-1" },
    ]);
  });

  it.each([
    ["browserSession", { browserSession: BROWSER }],
    ["answersEvent", { answersEvent: { messageId: "outside-1" } }],
  ] as const)(
    "keeps %s text blocks on 32ms cadence including continuing plain deltas",
    (_label, stamp) => {
      const { handle, callbacks, state } = openSeatedFocused();
      const tracker = trackRedraws(handle.store, "transcript");
      text(callbacks, "t-1", "start");
      frame();
      tracker.reset();
      step(() => text(callbacks, "t-1", "-mid"));
      expect(tracker.count()).toBe(0);

      emit(callbacks, {
        type: "text.delta",
        blockId: "t-1",
        timestamp: ts++,
        delta: "-stamped",
        ...stamp,
      });
      frame();
      expect(tracker.count()).toBe(1);
      step(() => text(callbacks, "t-1", "-tail"));
      expect(tracker.count()).toBe(2);

      // Aux-only snapshot rebroadcast mid-block keeps the stamped block on 32ms.
      const base = focusedFrame(oneRow("u-1", 1));
      const seatedRow = state().messages.find((e) => e.messageId === "a-live");
      if (seatedRow === undefined) throw new Error("Expected seated row");
      callbacks.onWindowedSnapshot({
        ...base,
        snapshot: {
          ...base.snapshot,
          rowCount: 2,
          indexRevision: 2,
          runStatus: "running",
          activeTurn: runningTurn("turn-1"),
          tail: {
            fromOrdinal: 0,
            messages: [...base.snapshot.tail.messages, seatedRow],
            events: [],
          },
        },
      });
      tracker.reset();
      step(() => text(callbacks, "t-1", "-postSnap1"));
      step(() => text(callbacks, "t-1", "-postSnap2"));
      expect(tracker.count()).toBe(2);
      expect(blockText(state(), "t-1", "text")).toBe(
        "start-mid-stamped-tail-postSnap1-postSnap2",
      );

      // Opening mid-block with an already-stamped text block also stays on 32ms.
      const reopened = openStore(true);
      answer(reopened.stream, {
        ...base,
        snapshot: {
          ...base.snapshot,
          rowCount: 2,
          indexRevision: 1,
          runStatus: "running",
          activeTurn: runningTurn("turn-1"),
          tail: {
            fromOrdinal: 0,
            messages: [...base.snapshot.tail.messages, seatedRow],
            events: [],
          },
        },
      });
      const reopenedTracker = trackRedraws(reopened.handle.store, "transcript");
      step(() => text(reopened.callbacks, "t-1", "-reopen1"));
      step(() => text(reopened.callbacks, "t-1", "-reopen2"));
      expect(reopenedTracker.count()).toBe(2);

      // Ordinary range answer seating a running-turn row with a drawn block also resets `draftBlockId`.
      const entries = buildRowSkeleton(
        {
          chatId: CHAT_ID,
          activeTurnId: "turn-1",
          messages: [...base.snapshot.tail.messages, seatedRow],
          events: [],
        },
        () => "",
        null,
      );
      const byRange = openStore(true);
      answer(byRange.stream, {
        ...base,
        snapshot: {
          ...base.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("turn-1"),
        },
      });
      byRange.callbacks.onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          entries: [entries[0]],
          isFinal: true,
        },
      });
      text(byRange.callbacks, "t-1", "cold");
      frame();
      byRange.callbacks.onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 2,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [entries[1]] }],
        }),
      );
      const req = byRange.stream.ranges.at(-1);
      if (req === undefined) throw new Error("Expected range request");
      byRange.callbacks.onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: req.requestId,
          epoch: 1,
          fromOrdinal: req.fromOrdinal,
          rowIds: [entries[1].rowId],
          messages: [seatedRow],
          events: [],
          rowContext: {},
          reachedStart: false,
          reachedEnd: true,
        },
      });
      const rangeTracker = trackRedraws(byRange.handle.store, "transcript");
      step(() => text(byRange.callbacks, "t-1", "-postRange1"));
      step(() => text(byRange.callbacks, "t-1", "-postRange2"));
      expect(rangeTracker.count()).toBe(2);
    },
  );

  it("keeps Detailed (including alongside Focused via transcriptViews) and non-Focused hosts on 32ms cadence", () => {
    const fb = openStore(false);
    answer(fb.stream, oneRow("u-1", 1));
    expect(fb.state().transcriptWindow.focused).toBeNull();
    setTurn(fb.callbacks, "turn-1");
    const fbTracker = trackRedraws(fb.handle.store, "live");
    text(fb.callbacks, "t-1", "a");
    frame();
    step(() => text(fb.callbacks, "t-1", "b"));
    expect(fbTracker.count()).toBe(2);

    const dual = openStore(true);
    answer(dual.stream, focusedFrame(oneRow("u-1", 1)));
    const views = dual.handle.transcripts;
    if (views === undefined) throw new Error("Expected transcript views");
    views.open("detailed");
    const det = streamAt(dual.beside, 0);
    answer(det, oneRow("u-1", 1));
    setTurn(dual.callbacks, "turn-1");
    setTurn(det.callbacks, "turn-1");

    const [focStore, detStore] = [
      views.storeOf("focused"),
      views.storeOf("detailed"),
    ];
    const [focTracker, detTracker] = [
      trackRedraws(focStore, "live"),
      trackRedraws(detStore, "live"),
    ];
    text(dual.callbacks, "t-1", "Hi");
    text(det.callbacks, "t-1", "Hi");
    frame();
    const focFlushAt = focTracker.lastAt();

    for (const chunk of [" 1", " 2"]) {
      step(() => {
        text(dual.callbacks, "t-1", chunk);
        text(det.callbacks, "t-1", chunk);
      });
    }
    expect([detTracker.count(), focTracker.count()]).toEqual([3, 1]);
    expect(blockText(detStore.getState(), "t-1", "text")).toBe("Hi 1 2");
    expect(blockText(focStore.getState(), "t-1", "text")).toBe("Hi");

    vi.advanceTimersByTime(
      focFlushAt + HIDDEN_FLUSH_INTERVAL_MS - performance.now(),
    );
    expect(focTracker.count()).toBe(2);
    expect(blockText(focStore.getState(), "t-1", "text")).toBe("Hi 1 2");
  });

  it("drains cleanly without doubling on steer.submitted, deferred snapshot, and turn boundaries", () => {
    const { handle, stream, callbacks, state } = openSeatedFocused();
    const tracker = trackRedraws(handle.store, "transcript");
    text(callbacks, "t-1", "Hello");
    frame();
    step(() => text(callbacks, "t-1", "-wait"));

    emit(callbacks, {
      type: "steer.submitted",
      blockId: "steer-1",
      timestamp: ts++,
      queueItemId: "q-1",
      messageId: "m-1",
      content: { type: "doc", content: [] },
      mode: "safe_point",
      sender: null,
    });
    frame();
    const row = state().messages.find((e) => e.messageId === "a-live");
    expect(
      row?.role === "assistant"
        ? row.blocks.map((b) => [b.type, b.blockId])
        : [],
    ).toEqual([
      ["text", "t-1"],
      ["steer", "steer-1"],
    ]);

    step(() => text(callbacks, "t-1", "-afterSteer"));
    step(() => text(callbacks, "t-1", "-beforeDefer"));
    const base = focusedFrame(oneRow("u-1", 1));
    callbacks.onWindowedSnapshot({
      ...base,
      snapshot: {
        ...base.snapshot,
        rowCount: 3,
        indexRevision: null,
        runStatus: "running",
        activeTurn: runningTurn("turn-1"),
        tail: { fromOrdinal: 3, messages: [], events: [] },
      },
    });
    expect(blockText(state(), "t-1", "text")).toBe(
      "Hello-wait-afterSteer-beforeDefer",
    );

    text(callbacks, "t-1", "-duringDefer");
    frame();
    const tail = stream.ranges.at(-1);
    if (tail === undefined) throw new Error("Expected tail request");
    callbacks.onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range: {
        requestId: tail.requestId,
        epoch: 1,
        fromOrdinal: tail.fromOrdinal,
        rowIds: ["row-u-2"],
        messages: [userMessage("u-2", 20)],
        events: [],
        rowContext: {},
        reachedStart: false,
        reachedEnd: true,
      },
    });
    expect(blockText(state(), "t-1", "text")).toBe(
      "Hello-wait-afterSteer-beforeDefer-duringDefer",
    );

    tracker.reset();
    vi.advanceTimersByTime(HIDDEN_FLUSH_INTERVAL_MS);
    expect(tracker.count()).toBe(0);

    step(() => {
      setTurn(callbacks, null);
      setTurn(callbacks, "turn-2");
      text(callbacks, "t-1", "Turn2");
    });
    expect(state().liveAssistantMessage?.blocks[0]).toMatchObject({
      type: "text",
      blockId: "t-1",
      text: "Turn2",
    });
  });
});
