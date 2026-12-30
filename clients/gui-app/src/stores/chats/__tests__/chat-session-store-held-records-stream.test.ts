import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  chatLoadRangeRequestSchema,
  type ChatLoadRangeRequest,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";
import {
  CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { CHAT_WINDOWS_SOFT_LIMIT_BYTES } from "@/stores/replica-memory/budget-limits";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  ChatStreamClient,
  type ChatStreamCallbacks,
} from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  HYDRATION_REQUEST_TIMEOUT_MS,
} from "@/stores/chats/chat-session-store";
import {
  isOrdinalSeated,
  TRANSCRIPT_WINDOW_MAX_BYTES,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  HELD_LINE,
  OLD_TURN_ROWS,
  OVER_ONE_FRAME,
  SAVED_ROW,
  answerOldTurnAsks,
  deliverHeld,
  hostAnswer,
  hostHeldAnswer,
  hostSkeleton,
  hostSnapshot,
  hostTranscript,
  hostTranscriptWithEvents,
  oldTurnOf,
  oldTurnRequests,
  openAtSavedRow,
  rebuildAt,
  reindexTo,
  seatedOldTurn,
  type HeldRecordsPort,
  type HostTranscript,
  type OldTurnDelivery,
} from "./held-records-host-fixture";
import { emitLegacySnapshot } from "./chat-session-test-support";
import { inIndex } from "./chat-transcript-views-harness";
import { chatOf, snapshotOf } from "./focused-exchange-chat-fixtures";

interface StreamHarness extends HeldRecordsPort {
  deliverRange(
    frame: Parameters<HeldRecordsPort["deliverRange"]>[0],
  ): ProjectedChatSubscribeServerFrame;
  readonly deliverBrokenRange: HeldRecordsPort["deliverRange"];
  readonly deliverLegacySnapshot: () => void;
  readonly reconnect: () => void;
  readonly replaceStream: () => void;
}

/**
 * The store over a real `ChatStreamClient` on a fake session, wrapped as the
 * registry's production factory wraps it. Only a deliberately broken host
 * bypasses projection for the negotiated line.
 */
function createStreamHarness(minor: number): StreamHarness {
  const fake = new FakeStreamClient(false);
  let parsedOmissionFor: string | undefined;
  let streamCallbacks: ChatStreamCallbacks | undefined;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-viewport",
    epicId: "epic-viewport",
    chatId: "chat-viewport",
    userId: "owner-viewport",
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (epicId, chatId, callbacks) => {
      streamCallbacks = callbacks;
      const client = new ChatStreamClient({
        wsStreamClient: fake,
        epicId,
        chatId,
        expected: null,
        expectationChecked: true,
        onExpectationChecked: () => undefined,
        callbacks: {
          ...callbacks,
          onRange: (frame) => {
            if (frame.range.omitted?.length)
              parsedOmissionFor = frame.range.requestId;
            callbacks.onRange(frame);
          },
        },
      });
      return {
        sendAction: (frame) => client.sendAction(frame),
        close: () => client.close(),
        sameTurnSteeringProtocolSupported: () =>
          client.sameTurnSteeringProtocolSupported(),
        draftBlobBridgeSupported: () => client.draftBlobBridgeSupported(),
        focusedIndexProtocolSupported: () =>
          client.focusedIndexProtocolSupported(),
        heldRecordsLine: () => client.heldRecordsLine(),
        requestTranscriptRange: (request) =>
          client.requestTranscriptRange(request),
        requestResnapshot: () => client.requestResnapshot(),
      };
    },
  });
  let session = fake.sessions[0];
  session.negotiatedSchemaVersion = { major: 1, minor };
  session.emitStatus("open");
  const negotiated = { major: 1, minor };
  const emit = (frame: ProjectedChatSubscribeServerFrame) => {
    const projected = projectChatServerFrameForVersion(frame, negotiated);
    session.emit(projected, null);
    return projected;
  };
  return {
    handle,
    requests: (): readonly ChatLoadRangeRequest[] =>
      fake.sessions
        .flatMap((stream) => stream.framesOfKind("loadRange"))
        .map((frame) => chatLoadRangeRequestSchema.parse(frame.request)),
    deliverSnapshot: emit,
    deliverSkeleton: emit,
    deliverIndexChanged: emit,
    deliverRange: emit,
    reconnect: () => {
      session.emitStatus("reconnecting");
      session.emitStatus("open");
    },
    replaceStream: () => {
      handle.store.getState().retryKeepingTranscript();
      expect(fake.sessions).toHaveLength(2);
      session = fake.sessions[1];
      session.negotiatedSchemaVersion = negotiated;
      session.emitStatus("open");
    },
    deliverLegacySnapshot: () => {
      if (streamCallbacks === undefined) throw new Error("Expected callbacks");
      emitLegacySnapshot(
        streamCallbacks,
        {
          epicId: "epic-viewport",
          chatId: "chat-viewport",
          userId: "owner-viewport",
          hostId: "host-viewport",
          snapshotHostId: "host-viewport",
        },
        { pendingFallback: undefined, pendingReturn: undefined },
      );
    },
    deliverBrokenRange: (frame) => {
      const { recordTags, ...range } = frame.range;
      // Leave the turn whole so accepting this answer would seat it.
      // Projection below 1.60 would strip the undeclared omission.
      session.emit(
        {
          ...frame,
          range: {
            ...range,
            ...(minor === HELD_LINE ? { recordTags } : {}),
            omitted: [
              { kind: "event", id: "missing", tag: "unknown", index: 0 },
            ],
          },
        },
        null,
      );
      expect(parsedOmissionFor).toBe(range.requestId);
    },
  };
}

interface Sequence {
  readonly name: string;
  readonly counts: { readonly below: number; readonly on: number };
  /** Runs the sequence, answers what it asks, and returns the host's final copy. */
  readonly run: (
    harness: HeldRecordsPort,
    deliveries: OldTurnDelivery[],
  ) => HostTranscript;
}

const SEQUENCES: readonly Sequence[] = [
  {
    name: "three reindexes and rebuilds before the first answer lands",
    counts: { below: 7, on: 7 },
    run: (harness, deliveries) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const first = openAtSavedRow(harness, host);
      for (const epoch of [2, 3, 4]) {
        reindexTo(harness, host, epoch);
        rebuildAt(harness, host, epoch, SAVED_ROW + 1);
      }
      deliveries.push(deliverHeld(harness, host, first));
      answerOldTurnAsks(harness, host, deliveries);
      return host;
    },
  },
  {
    name: "a cold open whose index lands before the saved row's answer",
    counts: { below: 2, on: 2 },
    run: (harness, deliveries) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      harness.deliverSnapshot(hostSnapshot(host, 1));
      harness.handle.store.getState().holdTranscriptOrdinal(SAVED_ROW);
      const [first] = oldTurnRequests(harness);
      harness.deliverSkeleton(
        hostSkeleton(host, 1, {
          fromOrdinal: 0,
          toOrdinal: host.rows.length,
        }),
      );
      deliveries.push(deliverHeld(harness, host, first));
      answerOldTurnAsks(harness, host, deliveries);
      return host;
    },
  },
  {
    name: "an answer a reindex discards, then a rebuild at the turn's edge",
    counts: { below: 2, on: 1 },
    run: (harness, deliveries) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const first = openAtSavedRow(harness, host);
      reindexTo(harness, host, 2);
      deliveries.push(deliverHeld(harness, host, first));
      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, host, deliveries);
      return host;
    },
  },
  {
    name: "a seated answer, then a reindex and a rebuild at the turn's edge",
    counts: { below: 5, on: 1 },
    run: (harness, deliveries) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      deliveries.push(
        deliverHeld(harness, host, openAtSavedRow(harness, host)),
      );
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, host, deliveries);
      return host;
    },
  },
  {
    name: "a seated answer, then a reindex and a rebuild after the host changed a slice",
    counts: { below: 5, on: 3 },
    run: (harness, deliveries) => {
      const before = hostTranscript("none", OVER_ONE_FRAME);
      deliveries.push(
        deliverHeld(harness, before, openAtSavedRow(harness, before)),
      );
      const after = hostTranscript("slice", OVER_ONE_FRAME);
      reindexTo(harness, after, 2);
      rebuildAt(harness, after, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, after, deliveries);
      return after;
    },
  },
];

function wholeDownloads(minor: number, run: Sequence["run"]): number {
  const harness = createStreamHarness(minor);
  try {
    const deliveries: OldTurnDelivery[] = [];
    const host = run(harness, deliveries);
    expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    return deliveries.filter(({ carried }) => carried).length;
  } finally {
    harness.handle.dispose();
  }
}

function readRow(
  harness: StreamHarness,
  host: HostTranscript,
  ordinal: number,
) {
  const before = harness.requests().length;
  harness.handle.store.getState().reportVisibleTranscriptRange({
    fromOrdinal: ordinal,
    toOrdinal: ordinal + 1,
  });
  const requests = harness.requests().slice(before);
  expect(requests).toHaveLength(1);
  const [request] = requests;
  const answer = hostHeldAnswer(host, request);
  const projected = harness.deliverRange(answer);
  return {
    range: answer.range,
    up:
      request.held === undefined
        ? 0
        : utf8ByteLength(JSON.stringify(request.held)),
    down: utf8ByteLength(JSON.stringify(projected)),
  };
}

const DECORATING_EVENTS = 512;

function revisitAfterEviction(host: HostTranscript, minor: number) {
  const harness = createStreamHarness(minor);
  try {
    harness.deliverSnapshot(hostSnapshot(host, 1));
    harness.deliverSkeleton(
      hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
    );
    const { messages, events } = readRow(harness, host, SAVED_ROW).range;
    expect(events).toHaveLength(DECORATING_EVENTS);
    expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    // Only the visible span protects this oversized turn. Seating row zero
    // after scrolling away puts the window back under budget.
    readRow(harness, host, 0);
    const { records } = harness.handle.store.getState().transcriptWindow;
    expect(
      messages.some(({ messageId }) => records.messages.has(messageId)),
    ).toBe(false);
    expect(events.some(({ eventId }) => records.events.has(eventId))).toBe(
      false,
    );

    let downloaded = 0;
    if (minor === HELD_LINE) {
      const before = harness.requests().length;
      harness.handle.store.getState().reportVisibleTranscriptRange({
        fromOrdinal: SAVED_ROW,
        toOrdinal: SAVED_ROW + 1,
      });
      expect(harness.requests()).toHaveLength(before);
    } else {
      const again = readRow(harness, host, SAVED_ROW);
      expect(again.up).toBe(0);
      downloaded = again.down;
    }
    expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    const seated = harness.handle.store.getState().transcriptWindow.records;
    expect(
      messages.map(({ messageId }) => seated.messages.get(messageId)?.record),
    ).toEqual(messages);
    expect(
      events.map(({ eventId }) => seated.events.get(eventId)?.record),
    ).toEqual(events);
    expect(oldTurnRequests(harness)).toHaveLength(minor === HELD_LINE ? 1 : 2);
    return { downloaded, messages, events };
  } finally {
    harness.handle.dispose();
  }
}

const BELOW_HELD_LINE = HELD_LINE - 1;

describe("scrolling a windowed chat", () => {
  const coveringReadMs = 750;
  const settleMs = 100;

  function openChat(index: TranscriptIndex, minor: number) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const harness = createStreamHarness(minor);
    onTestFinished(() => {
      harness.handle.dispose();
      vi.useRealTimers();
    });
    const chat = chatOf(240, (ordinal) => ordinal > 157 && ordinal < 165);
    harness.deliverSnapshot(inIndex(index, snapshotOf(chat, 220)));
    harness.deliverSkeleton(
      hostSkeleton(chat, 1, { fromOrdinal: 0, toOrdinal: 240 }),
    );
    const state = harness.handle.store.getState;
    expect(state().transcriptWindow.focused !== null).toBe(index === "focused");
    return {
      harness,
      chat,
      deliverFirstRow: (first: ChatLoadRangeRequest) => {
        const short = hostAnswer(
          chat,
          { ...first, toOrdinal: first.fromOrdinal },
          1,
        );
        harness.deliverRange({
          ...short,
          range: { ...short.range, truncatedAtOrdinal: first.fromOrdinal + 1 },
        });
      },
      report: state().reportVisibleTranscriptRange,
      ranges: () =>
        harness
          .requests()
          .map(({ fromOrdinal, toOrdinal }) => [fromOrdinal, toOrdinal]),
      seated: (ordinal: number) =>
        isOrdinalSeated(state().transcriptWindow, ordinal),
    };
  }

  const row = (at: number) => ({ fromOrdinal: at, toOrdinal: at + 1 });

  function cachedChat(fromOrdinal: number) {
    const opened = openChat("focused", CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR);
    const { harness, chat, report, ranges, seated } = opened;
    const page = { fromOrdinal, toOrdinal: 16 };
    report({ ...page, runs: [page] });
    expect(ranges()).toEqual([[fromOrdinal, 15]]);
    harness.deliverRange(hostHeldAnswer(chat, harness.requests()[0]));
    expect(seated(fromOrdinal)).toBe(true);
    report(null);

    // Charge the pool for another window without allocating its bytes.
    const { accountant } = getProcessMemoryRuntime();
    const pool = BUDGET_PLANE_IDS.chatWindows;
    const holder = "primer:cached-rows";
    accountant.settle(pool, holder, CHAT_WINDOWS_SOFT_LIMIT_BYTES);
    try {
      accountant.reconcile(pool);
    } finally {
      accountant.release(pool, holder);
    }
    expect(seated(fromOrdinal)).toBe(false);
    return { ...opened, state: harness.handle.store.getState };
  }

  // Each placeholder disappears as soon as its body arrives. The resulting
  // report names just the next gap, with no intervening timer.
  function reportElevenGaps() {
    const opened = cachedChat(0);
    for (let at = 0; at < 11; at++) {
      if (at > 0 && !opened.seated(at - 1)) break;
      opened.report({ ...row(at), runs: [row(at)] });
    }
    return opened;
  }

  it("yields after ten cached pages and keeps reads unsettled until the next gap is filled", () => {
    const { seated, state, ranges } = reportElevenGaps();
    expect(seated(9)).toBe(true);
    expect(seated(10)).toBe(false);
    expect(state().transcriptReadsSettled).toBe(false);
    vi.advanceTimersByTime(0);
    expect(seated(10)).toBe(true);
    expect(state().transcriptReadsSettled).toBe(true);
    expect(ranges()).toEqual([[0, 15]]);
  });

  it.each([
    { source: "cache", fromOrdinal: 0 },
    { source: "stream", fromOrdinal: 1 },
  ])(
    "reads the older page from the $source after the tenth restore",
    ({ fromOrdinal }) => {
      const { harness, chat, report, seated, ranges } = cachedChat(fromOrdinal);
      for (let at = 10; at > 1; at--) report({ ...row(at), runs: [row(at)] });
      // The first continuous Focused view also asks for the page above it.
      report(row(1));
      expect(seated(1)).toBe(true);
      expect(seated(0)).toBe(false);
      expect(ranges()).toEqual([[fromOrdinal, 15]]);
      vi.advanceTimersByTime(0);
      if (fromOrdinal === 1) {
        expect(ranges()).toEqual([
          [1, 15],
          [0, 0],
        ]);
        harness.deliverRange(hostHeldAnswer(chat, harness.requests()[1]));
      }
      expect(seated(0)).toBe(true);
    },
  );

  it.each([
    { how: "is lost", change: "reconnect" },
    { how: "is replaced", change: "replaceStream" },
  ] as const)(
    "leaves the pending read to the next snapshot when the connection $how",
    ({ change }) => {
      const { harness, chat, report, ranges } = cachedChat(1);
      for (let at = 10; at > 1; at--) report({ ...row(at), runs: [row(at)] });
      report(row(1));
      harness[change]();
      vi.advanceTimersByTime(0);
      expect(ranges()).toEqual([[1, 15]]);
      const next = snapshotOf(chat, 220);
      harness.deliverSnapshot(
        inIndex("focused", {
          ...next,
          snapshot: { ...next.snapshot, transcriptEpoch: 2 },
        }),
      );
      harness.deliverSkeleton(
        hostSkeleton(chat, 2, { fromOrdinal: 0, toOrdinal: 240 }),
      );
      expect(ranges().slice(1)).toEqual([[0, 0]]);
    },
  );

  it("settles its reads when the next host sends the whole chat", () => {
    const { harness, state } = reportElevenGaps();
    expect(state().transcriptReadsSettled).toBe(false);
    harness.deliverLegacySnapshot();
    expect(state().transcriptDerived).toBeNull();
    expect(state().transcriptReadsSettled).toBe(true);
  });

  it("cancels the pending cache restore on disposal", () => {
    const { harness, seated, state, ranges } = reportElevenGaps();
    expect(seated(10)).toBe(false);
    harness.handle.dispose();
    const disposed = state();
    vi.advanceTimersByTime(0);
    expect(state()).toBe(disposed);
    expect(ranges()).toEqual([[0, 15]]);
  });

  it.each([
    ["detailed", BELOW_HELD_LINE],
    ["detailed", CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR],
    ["focused", CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR],
  ] as const)(
    "requests each row once scrolling up in %s on 1.%i",
    (index, minor) => {
      const { harness, chat, report, ranges, seated } = openChat(index, minor);
      report({ fromOrdinal: 174, toOrdinal: 185 });
      report({ fromOrdinal: 171, toOrdinal: 184 });
      report({ fromOrdinal: 169, toOrdinal: 185 });
      vi.advanceTimersByTime(settleMs);
      const expected = [
        [174, 184],
        [171, 173],
        [169, 170],
      ];
      expect(ranges()).toEqual(expected);
      for (const request of harness.requests().toReversed()) {
        harness.deliverRange(hostAnswer(chat, request, 1));
      }
      for (let i = 169; i < 185; i++) expect(seated(i)).toBe(true);
      // Focused can also prefetch the page above the viewport.
      expect(ranges().filter(([, end]) => end >= 169)).toEqual(expected);
    },
  );

  it("skips the hidden exchange between two pending Focused rows", () => {
    const { report, ranges } = openChat(
      "focused",
      CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
    );
    report({ fromOrdinal: 157, toOrdinal: 158 });
    report({ fromOrdinal: 165, toOrdinal: 166 });
    report({ fromOrdinal: 157, toOrdinal: 166 });
    vi.advanceTimersByTime(settleMs);
    expect(ranges()).toEqual([
      [157, 157],
      [165, 165],
    ]);
  });

  it("reads only the missing rows after a truncated reply", () => {
    const { harness, chat, deliverFirstRow, report, ranges, seated } = openChat(
      "detailed",
      HELD_LINE,
    );
    report({ fromOrdinal: 160, toOrdinal: 163 });
    report({ fromOrdinal: 161, toOrdinal: 166 });
    expect(ranges()).toEqual([
      [160, 162],
      [163, 165],
    ]);
    const [first, suffix] = harness.requests();
    harness.deliverRange(hostAnswer(chat, suffix, 1));
    deliverFirstRow(first);
    expect(ranges()).toEqual([
      [160, 162],
      [163, 165],
      [161, 162],
    ]);
    harness.deliverRange(hostAnswer(chat, harness.requests()[2], 1));
    for (let i = 161; i < 166; i++) expect(seated(i)).toBe(true);
  });

  it("requests both edges even if the middle lands first and the other read stalls", () => {
    const { harness, chat, report, ranges } = openChat("detailed", HELD_LINE);
    report({ fromOrdinal: 160, toOrdinal: 163 });
    report({ fromOrdinal: 157, toOrdinal: 166 });
    harness.deliverRange(hostAnswer(chat, harness.requests()[0], 1));
    expect(ranges()).toEqual([
      [160, 162],
      [163, 165],
      [157, 159],
    ]);
  });

  it("requests the rest of a truncated middle while the prefix is pending", () => {
    const { harness, chat, deliverFirstRow, report, ranges } = openChat(
      "detailed",
      HELD_LINE,
    );
    report({ fromOrdinal: 160, toOrdinal: 163 });
    vi.advanceTimersByTime(settleMs);
    report({ fromOrdinal: 157, toOrdinal: 166 });
    const [first, suffix] = harness.requests();
    deliverFirstRow(first);
    harness.deliverRange(hostAnswer(chat, suffix, 1));
    expect(ranges()).toEqual([
      [160, 162],
      [163, 165],
      [157, 159],
      [161, 162],
    ]);
  });

  it("replans the remaining overlap when only the prefix arrives", () => {
    const { harness, chat, report, ranges } = openChat("detailed", HELD_LINE);
    report({ fromOrdinal: 160, toOrdinal: 163 });
    report({ fromOrdinal: 157, toOrdinal: 161 });
    harness.deliverRange(hostAnswer(chat, harness.requests()[1], 1));
    vi.advanceTimersByTime(coveringReadMs - 1);
    expect(ranges()).toEqual([
      [160, 162],
      [157, 159],
    ]);
    vi.advanceTimersByTime(1);
    expect(ranges().at(-1)).toEqual([160, 160]);
  });

  it("asks for the other edge on expiry without repeatedly requesting lost reads", () => {
    const { report, ranges } = openChat("detailed", HELD_LINE);
    report({ fromOrdinal: 160, toOrdinal: 163 });
    vi.advanceTimersByTime(settleMs);
    report({ fromOrdinal: 157, toOrdinal: 166 });
    vi.advanceTimersByTime(coveringReadMs - settleMs - 1);
    expect(ranges()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(ranges()).toEqual([
      [160, 162],
      [163, 165],
      [157, 162],
    ]);
    vi.advanceTimersByTime(4 * coveringReadMs);
    expect(ranges()).toHaveLength(3);
  });
});

describe("chat session store over a real chat stream", () => {
  it.each(SEQUENCES)("$name", ({ run, counts }) => {
    expect({
      below: wholeDownloads(BELOW_HELD_LINE, run),
      on: wholeDownloads(HELD_LINE, run),
    }).toEqual(counts);
  });

  it("restores a many-record turn from the cache alone after scrolling evicts it", () => {
    const host = hostTranscriptWithEvents(
      "none",
      TRANSCRIPT_WINDOW_MAX_BYTES,
      DECORATING_EVENTS,
    );
    const below = revisitAfterEviction(host, BELOW_HELD_LINE);
    const on = revisitAfterEviction(host, HELD_LINE);
    const { messages, events } = below;
    expect(on.downloaded).toBe(0);
    const messageBytes = messages.reduce(
      (sum, message) => sum + recordByteLength(message),
      0,
    );
    const eventBytes = events.reduce(
      (sum, event) => sum + recordByteLength(event),
      0,
    );
    expect(below.downloaded).toBeGreaterThanOrEqual(messageBytes + eventBytes);
  });

  it.each([BELOW_HELD_LINE, HELD_LINE])(
    "bounds retries and never seats a broken host's answers on 1.%i",
    (minor) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createStreamHarness(minor);
      try {
        const host = hostTranscript("none", OVER_ONE_FRAME);
        openAtSavedRow(harness, host);
        let answered = 0;
        for (let period = 0; period <= 5; period += 1) {
          if (period > 0) vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
          for (const request of harness.requests().slice(answered)) {
            harness.deliverBrokenRange(hostHeldAnswer(host, request));
            answered += 1;
            expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
            expect(harness.requests().length).toBeLessThanOrEqual(period + 1);
          }
        }
        expect(answered).toBeGreaterThan(1);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );
});
