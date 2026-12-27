import { chatPartClientFrameSchema } from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import {
  ChatRead,
  ChatMoveBudget,
  availableMoves,
  bootstrapSeated,
} from "../chat-part-delivery";
import {
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  windowInIndex,
} from "../transcript-window";
import { expect, it, vi, onTestFinished } from "vitest";
import { chatLoadRangeRequestSchema } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { ChatPartPurpose } from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  partsFor,
  encoder,
} from "@traycer-clients/shared/host-transport/__tests__/chat-part-fixture";
import { CHAT_STORE_TEST_ENVIRONMENT } from "../test-support/chat-store-test-environment";
import { createChatSessionStore } from "../chat-session-store";
import {
  BROWSER_STREAM_FLUSH_TIMERS,
  createStreamFlushCoordinator,
  IMMEDIATE_STREAM_FLUSH_COORDINATOR,
} from "../stream-flush-coordinator";
import {
  CHAT_ID,
  EPIC_ID,
  OWNER_ID,
  hostTranscript,
  OVER_ONE_FRAME,
  SAVED_ROW,
  userMessage,
  hostAnswer,
  oldTurnOf,
  runningTurnTranscript,
  oldTurnRequests,
  seatedOldTurn,
  openAtSavedRow,
  reindexTo,
  indexChanged,
  type HeldRecordsPort,
  hostSnapshot,
  snapshot,
  hostSkeleton,
} from "./held-records-host-fixture";

const setupEvent = {
  eventId: "creating",
  type: "setup.creating",
  timestamp: 1,
  clientActionId: null,
  actor: null,
  message: null,
  turnId: null,
  messageId: null,
  queueItemId: null,
  approvalId: null,
  blockId: null,
  severity: "info",
  metadata: {
    workspacePath: "/repo",
    triggeringMessageId: "message",
  },
} as const;
function open() {
  return openWithFlush(false);
}
function openWithFlush(batch: boolean) {
  const fake = new FakeStreamClient(false),
    close = vi.fn();
  const v = { major: 1, minor: 76 };
  fake.subscribeWithParamsProvider = (method, provider) =>
    fake.subscribe(method, provider(v));
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-viewport",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: batch
      ? createStreamFlushCoordinator(BROWSER_STREAM_FLUSH_TIMERS)
      : IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    reserveChatParts: () => ({
      capacity: 64 * 1024 * 1024,
      reserveDecode: () => vi.fn(),
      close,
    }),
    streamClientFactory: (epicId, chatId, callbacks) =>
      new ChatStreamClient({ wsStreamClient: fake, epicId, chatId, callbacks }),
  });
  onTestFinished(() => handle.dispose());
  const session = fake.sessions[0];
  session.negotiatedSchemaVersion = v;
  session.emitStatus("open");
  expect(fake.subscribes[0].params).toMatchObject({ parts: { attempt: 1 } });
  let transfer = 0,
    state = 0;
  function fragments(purpose: ChatPartPurpose, frame: object) {
    const body = encoder.encode(JSON.stringify(frame));
    const mid = Math.floor(body.length / 2);
    const id = ++transfer;
    return partsFor({ epicId: EPIC_ID, chatId: CHAT_ID }, id, purpose, [
      { bytes: body.slice(0, mid), slot: 2 * id - 1, held: false },
      { bytes: body.slice(mid), slot: 2 * id, held: false },
    ]).frames.map(
      ({ packet, bytes }) =>
        () =>
          session.emit(
            {
              kind: "turnData",
              hasBinaryPayload: true,
              generation: 3,
              attempt: 1,
              packet,
            },
            bytes,
          ),
    );
  }
  const send = (purpose: ChatPartPurpose, frame: object) => {
    for (const emit of fragments(purpose, frame)) emit();
  };
  const change = (frame: object) =>
    send({ type: "state", first: ++state, through: state }, frame);
  const port: HeldRecordsPort = {
    handle,
    requests: () =>
      session
        .framesOfKind("loadRange")
        .map((f) => chatLoadRangeRequestSchema.parse(f.request)),
    deliverSnapshot: (frame) => send({ type: "snapshot", through: 0 }, frame),
    deliverSkeleton: change,
    deliverIndexChanged: change,
    deliverRange: (frame) =>
      send(
        { type: "range", requestId: frame.range.requestId, at: state },
        frame,
      ),
  };
  const cancel = () =>
    session.emit(
      {
        kind: "turnData",
        hasBinaryPayload: false,
        generation: 3,
        attempt: 1,
        packet: { type: "cancelled", transfer },
      },
      null,
    );
  return { port, session, fake, fragments, close, change, cancel };
}
it("holds the previous view until the last byte and retires just the requested read", () => {
  const { port, session, fragments, fake } = open();
  const host = hostTranscript("none", OVER_ONE_FRAME);
  const request = openAtSavedRow(port, host);
  const answer = hostAnswer(host, request, 1);
  const sequence = fragments(
    { type: "range", requestId: request.requestId, at: 2 },
    answer,
  );
  for (const emit of sequence.slice(0, -1)) {
    emit();
    expect(seatedOldTurn(port, SAVED_ROW)).toBeUndefined();
  }
  const last = sequence.at(-1);
  if (!last) throw new Error("No last fragment");
  last();
  expect(seatedOldTurn(port, SAVED_ROW)).toEqual(oldTurnOf(host));
  last();
  expect(seatedOldTurn(port, SAVED_ROW)).toEqual(oldTurnOf(host));
  expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
    control: { type: "finished" },
  });
  expect(fake.sessions).toHaveLength(1);
});
it("keeps the subscription through a delayed first continuation and replaces it on a silent partial read", () => {
  vi.useFakeTimers();
  try {
    const { port, session, fragments, fake, close } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    port.deliverSnapshot(hostSnapshot(host, 1));
    expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
      control: { type: "applied", through: 0 },
    });
    vi.advanceTimersByTime(54000);
    expect(session.framesOfKind("resnapshot")).toHaveLength(0);
    port.deliverSkeleton(
      hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
    );
    const state = port.handle.store.getState();
    state.holdTranscriptOrdinal(SAVED_ROW);
    const request = port.requests().at(-1);
    if (!request) throw new Error("Expected a pending request");
    const read = fragments(
      { type: "range", requestId: request.requestId, at: 1 },
      hostAnswer(host, request, 1),
    );
    read[0]();
    session.emitContinuityStatus("reconnecting", "held");
    vi.advanceTimersByTime(90001);
    expect(close).toHaveBeenCalledOnce();
    expect(fake.sessions).toHaveLength(2);
    expect(fake.subscribes[1].params).not.toHaveProperty("parts");
    for (const emit of read.slice(1)) emit();
    expect(seatedOldTurn(port, SAVED_ROW)).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
it("leaves one progressing range with its original request over multiple deadlines", () => {
  vi.useFakeTimers();
  try {
    const { port, fake, fragments } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const request = openAtSavedRow(port, host);
    const sequence = fragments(
      { type: "range", requestId: request.requestId, at: 2 },
      hostAnswer(host, request, 1),
    );
    for (const emit of sequence.slice(0, -1)) {
      emit();
      vi.advanceTimersByTime(54_000);
      expect(fake.sessions).toHaveLength(1);
      expect(oldTurnRequests(port)).toEqual([request]);
      expect(seatedOldTurn(port, SAVED_ROW)).toBeUndefined();
    }
    sequence[sequence.length - 1]();
    expect(seatedOldTurn(port, SAVED_ROW)).toEqual(oldTurnOf(host));
  } finally {
    vi.useRealTimers();
  }
});
it("keeps the original skeleton stream while its first chunk is making progress", () => {
  vi.useFakeTimers();
  try {
    const { port, fake, session, fragments } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    port.deliverSnapshot(hostSnapshot(host, 1));
    const sequence = fragments(
      {
        type: "state",
        first: 1,
        through: 1,
        continuation: { kind: "skeletonChunk", epoch: 1 },
      },
      hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
    );
    for (const emit of sequence) {
      vi.advanceTimersByTime(54_000);
      emit();
      expect(session.framesOfKind("resnapshot")).toHaveLength(0);
      expect(fake.sessions).toHaveLength(1);
    }
    expect(port.handle.store.getState().transcriptWindow.skeletonComplete).toBe(
      true,
    );
  } finally {
    vi.useRealTimers();
  }
});
it("seats one joined assistant with all six steers when an answered range is delivered again in new parts", () => {
  const { port, fake, session } = open();
  const host = runningTurnTranscript([]);
  const initial = hostSnapshot(host, 1);
  const last = host.rows.length - 1;
  const { fromOrdinal, messages, events, rowIds, rowContext } = hostAnswer(
    host,
    {
      requestId: "initial",
      epoch: 1,
      fromOrdinal: last,
      toOrdinal: last,
      maxBytes: 1 << 20,
    },
    1,
  ).range;
  port.deliverSnapshot({
    ...initial,
    snapshot: {
      ...initial.snapshot,
      tail: { fromOrdinal, messages, events, rowIds, rowContext },
    },
  });
  expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
    control: { type: "applied", through: 0 },
  });
  expect(port.requests()).toHaveLength(0);
  port.handle.store.getState().holdTranscriptOrdinal(41);
  port.deliverSkeleton(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
  );
  const prefix = port.requests().at(-1);
  if (!prefix) throw new Error("Missing prefix request");
  if (prefix.fromOrdinal < 41) port.deliverRange(hostAnswer(host, prefix, 1));
  const request = port.requests().at(-1);
  if (!request) throw new Error("Missing tail request");
  const answer = hostAnswer(host, request, 1);
  const expected = answer.range.messages.find(
    (m) => m.messageId === "new-turn",
  );
  if (expected?.role !== "assistant")
    throw new Error("Missing running assistant after the initial prefix");
  expect(expected.blocks).toHaveLength(13);
  for (let delivery = 0; delivery < 2; delivery++) {
    port.deliverRange(answer);
    const records =
      port.handle.store.getState().transcriptWindow.records.messages;
    const matching = [...records.values()]
      .map((v) => v.record)
      .filter((m) => m.role === "assistant" && m.turnId === expected.turnId);
    expect(matching).toEqual([expected]);
    expect(fake.sessions).toHaveLength(1);
  }
});

const runningQueue = {
  kind: "queueChanged",
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hasBinaryPayload: false,
  queue: { status: "running", items: [] },
  sendWouldQueue: true,
};
it.each(["older", "equal", "next"] as const)(
  "orders a late %s snapshot against the queue without rolling back a committed change",
  (order) => {
    const { port, session, fake, fragments } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const initial = hostSnapshot(host, 1);
    port.deliverSnapshot(initial);
    const replacement = fragments({ type: "resnapshot", through: 1 }, initial);
    replacement[0]();
    const change = order === "equal" ? 1 : 2;
    if (order === "older")
      for (const emit of fragments(
        { type: "state", first: 1, through: 1 },
        runningQueue,
      ))
        emit();
    for (const emit of fragments(
      { type: "state", first: change, through: change },
      runningQueue,
    ))
      emit();
    const status = () => port.handle.store.getState().queue.status;
    expect(status()).toBe(order === "next" ? "idle" : "running");
    for (const emit of replacement.slice(1)) emit();
    expect(status()).toBe("running");
    expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
      control: { type: "applied", through: change },
    });
    expect(fake.sessions).toHaveLength(1);
  },
);
it("waits for a missing action before applying a later full snapshot", () => {
  const { port, fake, session, fragments } = open();
  const host = hostTranscript("none", OVER_ONE_FRAME);
  const initial = hostSnapshot(host, 1);
  port.deliverSnapshot(initial);
  const seen: string[] = [];
  const unsubscribe = port.handle.store.subscribe((state, previous) => {
    if (state.queue.status !== previous.queue.status)
      seen.push(state.queue.status);
  });
  for (const emit of fragments({ type: "resnapshot", through: 2 }, initial))
    emit();
  expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
    control: { type: "receipt" },
  });
  for (const emit of fragments(
    { type: "state", first: 1, through: 1 },
    runningQueue,
  ))
    emit();
  unsubscribe();
  expect(seen).toEqual(["running", "idle"]);
  expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
    control: { type: "applied", through: 2 },
  });
  expect(fake.sessions).toHaveLength(1);
});

it.each([true, false])(
  "confirms buffered text only once it survives a store flush (retry %s)",
  (retry) => {
    vi.useFakeTimers();
    try {
      const { port, session, change } = openWithFlush(true);
      const host = hostTranscript("none", OVER_ONE_FRAME);
      port.deliverSnapshot(hostSnapshot(host, 1));
      const applied = () =>
        session
          .framesOfKind("turnControl")
          .filter((f) => (f.control as { type: string }).type === "applied")
          .at(-1);
      change({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "live",
          timestamp: 60,
          delta: "more",
        },
      });
      expect(applied()).toMatchObject({ control: { through: 0 } });
      if (retry) port.handle.store.getState().retryKeepingTranscript();
      vi.advanceTimersByTime(600);
      expect(applied()).toMatchObject({ control: { through: retry ? 0 : 1 } });
      if (!retry) {
        const m = port.handle.store
          .getState()
          .transcriptWindow.records.messages.get("new-turn")?.record;
        expect(m?.role === "assistant" ? m.blocks : []).toContainEqual(
          expect.objectContaining({ blockId: "live", text: "streamingmore" }),
        );
      }
    } finally {
      vi.useRealTimers();
    }
  },
);
it("repeats a lost range request with its original id until the first fragment", () => {
  vi.useFakeTimers();
  try {
    const { port } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const request = openAtSavedRow(port, host);
    vi.advanceTimersByTime(40000);
    expect(oldTurnRequests(port)).toEqual([request, request]);
    port.deliverRange(hostAnswer(host, request, 1));
    vi.advanceTimersByTime(35000);
    expect(oldTurnRequests(port)).toEqual([request, request]);
  } finally {
    vi.useRealTimers();
  }
});
it("progress of the skeleton cannot extend the summary deadline", () => {
  vi.useFakeTimers();
  try {
    const { port, session, fragments } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const initial = hostSnapshot(host, 1);
    port.deliverSnapshot({
      ...initial,
      snapshot: { ...initial.snapshot, accumulatedFileChangeCount: 1 },
    });
    const seq = fragments(
      {
        type: "state",
        first: 1,
        through: 1,
        continuation: { kind: "skeletonChunk", epoch: 1 },
      },
      hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
    );
    vi.advanceTimersByTime(54000);
    seq[0]();
    vi.advanceTimersByTime(54000);
    for (const emit of seq.slice(1)) {
      emit();
      vi.advanceTimersByTime(2000);
      expect(session.framesOfKind("resnapshot")).toHaveLength(1);
    }
    vi.advanceTimersByTime(300000 - 108000 - 2000 * (seq.length - 1));
    expect(session.framesOfKind("resnapshot")).toHaveLength(2);
    vi.advanceTimersByTime(200000);
    expect(session.framesOfKind("resnapshot")).toHaveLength(3);
    vi.advanceTimersByTime(500000);
    expect(session.framesOfKind("resnapshot")).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});
it("allows a queued 34 s answer without another admission request", () => {
  vi.useFakeTimers();
  try {
    const { port } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const request = openAtSavedRow(port, host);
    vi.advanceTimersByTime(34000);
    port.deliverRange(hostAnswer(host, request, 1));
    vi.advanceTimersByTime(100001);
    expect(oldTurnRequests(port)).toEqual([request]);
    expect(seatedOldTurn(port, SAVED_ROW)).toEqual(oldTurnOf(host));
  } finally {
    vi.useRealTimers();
  }
});
it("terminates silent range admission before any new id is allowed", () => {
  vi.useFakeTimers();
  try {
    const { port, close, fake } = open();
    const request = openAtSavedRow(
      port,
      hostTranscript("none", OVER_ONE_FRAME),
    );
    for (const n of [1, 2, 3]) {
      vi.advanceTimersByTime(n === 1 ? 39999 : 30000);
      expect(oldTurnRequests(port)).toEqual(
        Array.from({ length: n }, () => request),
      );
      expect(close).not.toHaveBeenCalled();
    }
    vi.advanceTimersByTime(2);
    expect(close).toHaveBeenCalledOnce();
    expect(fake.sessions).toHaveLength(2);
    expect(oldTurnRequests(port)).toEqual([request, request, request]);
  } finally {
    vi.useRealTimers();
  }
});
it("declines a nonempty bootstrap stripped of its tail before asking for a range", () => {
  const { port, fake, session } = open();
  const initial = hostSnapshot(hostTranscript("none", OVER_ONE_FRAME), 1);
  port.deliverSnapshot({
    ...initial,
    snapshot: {
      ...initial.snapshot,
      tail: {
        fromOrdinal: initial.snapshot.rowCount,
        events: [],
        messages: [],
        rowIds: [],
        rowContext: {},
      },
    },
  });
  expect(port.requests()).toHaveLength(0);
  for (const control of session.framesOfKind("turnControl"))
    expect(control).not.toMatchObject({ control: { type: "applied" } });
  expect(fake.sessions).toHaveLength(2);
});

it("leaves a sealed skeleton with its progressing predecessor until ordered delivery", () => {
  vi.useFakeTimers();
  try {
    const { port, session, fragments, fake } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    port.deliverSnapshot(hostSnapshot(host, 1));
    const prior = fragments(
      { type: "state", first: 1, through: 1 },
      runningQueue,
    );
    prior[0]();
    for (const emit of fragments(
      {
        type: "state",
        first: 2,
        through: 2,
        continuation: { kind: "skeletonChunk", epoch: 1 },
      },
      hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
    ))
      emit();
    for (const emit of prior.slice(1)) {
      vi.advanceTimersByTime(54000);
      emit();
      expect(session.framesOfKind("resnapshot")).toHaveLength(0);
    }
    expect(port.handle.store.getState().transcriptWindow.skeletonComplete).toBe(
      true,
    );
    expect(fake.sessions).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("hands an admitted rebuild to its transfer until the final fragment", () => {
  vi.useFakeTimers();
  try {
    const { port, session, fragments, fake } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const initial = hostSnapshot(host, 1);
    port.deliverSnapshot(initial);
    vi.advanceTimersByTime(100001);
    expect(session.framesOfKind("resnapshot")).toHaveLength(1);
    for (const emit of fragments(
      { type: "resnapshot", through: 1, rebuild: true },
      { ...initial, snapshot: { ...initial.snapshot, indexRevision: null } },
    )) {
      emit();
      vi.advanceTimersByTime(54000);
      expect(session.framesOfKind("resnapshot")).toHaveLength(1);
    }
    expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
      control: { type: "applied", through: 1 },
    });
    expect(fake.sessions).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});
it("releases a lost read when a new epoch takes over during a slow rebuild", () => {
  vi.useFakeTimers();
  try {
    const { port, session, fragments, fake } = open();
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const request = openAtSavedRow(port, host);
    reindexTo(port, host, 2);
    const initial = hostSnapshot(host, 2);
    const rebuild = fragments(
      { type: "resnapshot", through: 4, rebuild: true },
      { ...initial, snapshot: { ...initial.snapshot, indexRevision: null } },
    );
    for (const emit of rebuild) {
      emit();
      vi.advanceTimersByTime(54000);
      expect(fake.sessions).toHaveLength(1);
      expect(
        port
          .requests()
          .filter((r) => r.epoch === 1 && r.requestId === request.requestId),
      ).toEqual([request]);
    }
    expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
      control: { type: "applied", through: 4 },
    });
    port.deliverRange(hostAnswer(host, request, 1));
    expect(seatedOldTurn(port, SAVED_ROW)).toBeUndefined();
    expect(port.handle.store.getState().transcriptWindow.epoch).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["empty", "incomplete", "short", "no records"] as const)(
  "rejects a %s bootstrap suffix without asking for a range",
  (problem) => {
    vi.useFakeTimers();
    try {
      const { port, session, fake } = open();
      const initial = hostSnapshot(hostTranscript("none", OVER_ONE_FRAME), 1);
      const { tail, rowCount } = initial.snapshot;
      const last = tail.rowIds?.at(-1);
      if (!last) throw new Error("Expected a tail row");
      port.deliverSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          tail: {
            ...tail,
            fromOrdinal: rowCount - (problem === "short" ? 2 : 1),
            rowIds: problem === "empty" ? [] : [last],
            incompleteRowIds: problem === "incomplete" ? [last] : [],
            ...(problem === "empty" || problem === "no records"
              ? { messages: [], events: [] }
              : {}),
          },
        },
      });
      expect(port.requests()).toHaveLength(0);
      for (const f of session.framesOfKind("turnControl"))
        expect(f).not.toMatchObject({ control: { type: "applied" } });
      expect(fake.subscribes[1].params).not.toHaveProperty("parts");
      vi.advanceTimersByTime(300001);
      expect(fake.sessions).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([false, true])(
  "accepts a complete initial chat without messages (event only %s)",
  (event) => {
    const { port, session, fake } = open();
    const initial = snapshot({
      rowCount: event ? 1 : 0,
      tailFromOrdinal: 0,
      tailMessages: [],
    });
    const tail = initial.snapshot.tail;
    port.deliverSnapshot({
      ...initial,
      snapshot: {
        ...initial.snapshot,
        tail: {
          ...tail,
          rowIds: event ? ["setup-card:" + CHAT_ID + ":0:1"] : [],
          events: event ? [setupEvent] : [],
        },
      },
    });
    expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
      control: { type: "applied", through: 0 },
    });
    expect(port.requests()).toHaveLength(0);
    expect(fake.sessions).toHaveLength(1);
  },
);

it("refuses a change occupying the same sequence as an admitted rebuild", () => {
  vi.useFakeTimers();
  try {
    const { port, session, fake, fragments, change } = open();
    const initial = hostSnapshot(hostTranscript("none", OVER_ONE_FRAME), 1);
    port.deliverSnapshot(initial);
    vi.advanceTimersByTime(100001);
    expect(session.framesOfKind("resnapshot")).toHaveLength(1);
    const read = fragments(
      { type: "resnapshot", through: 1, rebuild: true },
      initial,
    );
    read[0]();
    change(runningQueue);
    for (const emit of read.slice(1)) emit();
    expect(fake.sessions).toHaveLength(2);
    for (const f of session.framesOfKind("turnControl"))
      expect(f).not.toMatchObject({ control: { type: "applied", through: 1 } });
  } finally {
    vi.useRealTimers();
  }
});

it.each(["message", "id"] as const)(
  "refuses a tail missing only its last %s before the skeleton arrives",
  (missing) => {
    vi.useFakeTimers();
    try {
      const { port, session, fake } = open();
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const initial = hostSnapshot(host, 1),
        tail = initial.snapshot.tail;
      expect(tail.messages.some((m) => m.messageId === "new-turn")).toBe(true);
      port.deliverSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          tail: {
            ...tail,
            ...(missing === "message"
              ? {
                  messages: tail.messages.filter(
                    (m) => m.messageId !== "new-turn",
                  ),
                }
              : { rowIds: tail.rowIds?.slice(0, -1) ?? [] }),
          },
        },
      });
      port.deliverSkeleton(
        hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
      );
      for (const f of session.framesOfKind("turnControl"))
        expect(f).not.toMatchObject({ control: { type: "applied" } });
      expect(port.requests()).toHaveLength(0);
      expect(fake.subscribes[1].params).not.toHaveProperty("parts");
      vi.advanceTimersByTime(300001);
      expect(fake.sessions).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([false, true])(
  "a slow unsolicited rebuild takes over both deadlines until ordered publication (sealed first %s)",
  (sealed) => {
    vi.useFakeTimers();
    try {
      const { port, fake, session, fragments } = open();
      const initial = hostSnapshot(hostTranscript("none", OVER_ONE_FRAME), 1);
      port.deliverSnapshot(initial);
      const before = fragments(
        { type: "state", first: 1, through: 1 },
        runningQueue,
      );
      const read = fragments(
        { type: "resnapshot", through: 2, rebuild: true },
        initial,
      );
      vi.advanceTimersByTime(54000);
      if (sealed) for (const emit of read) emit();
      else for (const emit of before) emit();
      for (const emit of sealed ? before : read) {
        emit();
        vi.advanceTimersByTime(54000);
        expect(session.framesOfKind("resnapshot")).toHaveLength(0);
      }
      expect(fake.sessions).toHaveLength(1);
      expect(session.framesOfKind("turnControl").at(-1)).toMatchObject({
        control: { type: "applied", through: 2 },
      });
      vi.advanceTimersByTime(46001);
      expect(session.framesOfKind("resnapshot")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("replans after supersession and reindex at each fragment boundary under seeded loss and replay", () => {
  vi.useFakeTimers();
  try {
    let seed = 9091;
    function coin() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >= 2147483648;
    }
    const old = hostTranscript("none", OVER_ONE_FRAME);
    const edited = hostTranscript("slice", OVER_ONE_FRAME);
    const entries = edited.entries.flatMap((entry, ordinal) =>
      entry.bodyDigest === old.entries[ordinal].bodyDigest
        ? []
        : [{ ordinal, entry }],
    );
    expect(entries.some((e) => e.ordinal === SAVED_ROW)).toBe(true);
    const exercise = (kind: string, step: number): number => {
      const { port, fake, fragments } = open();
      const request = openAtSavedRow(port, old);
      const seq = fragments(
        { type: "range", requestId: request.requestId, at: 2 },
        hostAnswer(old, request, 1),
      );
      for (const emit of seq.slice(0, step)) {
        emit();
        if (coin()) emit();
      }
      if (kind === "reindex") {
        reindexTo(port, edited, 2);
        const initial = hostSnapshot(edited, 2);
        for (const emit of fragments(
          { type: "resnapshot", through: 4, rebuild: true },
          initial,
        )) {
          emit();
          if (coin()) emit();
          vi.advanceTimersByTime(54000);
        }
        for (const emit of fragments(
          { type: "state", first: 5, through: 5 },
          hostSkeleton(edited, 2, {
            fromOrdinal: 0,
            toOrdinal: edited.rows.length,
          }),
        ))
          emit();
      } else if (kind === "update")
        port.deliverIndexChanged(
          indexChanged({
            epoch: 1,
            rowCount: edited.rows.length,
            indexRevision: 2,
            changes: [{ type: "updated", entries }],
          }),
        );
      else
        port.deliverSkeleton(
          hostSkeleton(edited, 1, {
            fromOrdinal: 0,
            toOrdinal: edited.rows.length,
          }),
        );
      for (const emit of seq.slice(step).reverse()) if (coin()) emit();
      vi.advanceTimersByTime(500);
      const asked = new Set([request.requestId]);
      for (let i = 0; i < 8; i++) {
        const next = port.requests().find((r) => !asked.has(r.requestId));
        if (!next) break;
        asked.add(next.requestId);
        port.deliverRange(hostAnswer(edited, next, next.epoch));
        vi.advanceTimersByTime(100);
      }
      vi.advanceTimersByTime(101000);
      expect(
        port.requests().filter((r) => r.requestId === request.requestId),
        kind + " at " + step,
      ).toHaveLength(1);
      expect(fake.sessions, kind + " at " + step).toHaveLength(1);
      expect(seatedOldTurn(port, SAVED_ROW), kind + " at " + step).toEqual(
        oldTurnOf(edited),
      );
      port.handle.dispose();
      return seq.length;
    };
    for (const kind of ["update", "skeleton", "reindex"]) {
      const boundaries = exercise(kind, 0);
      for (let step = 1; step < boundaries; step++) exercise(kind, step);
    }
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])(
  "a bootstrap cannot depend on an absent prefix, absent=%s",
  (absent) => {
    vi.useFakeTimers();
    try {
      const { port, session, fake } = open();
      const h = hostTranscript("none", OVER_ONE_FRAME);
      const frame = hostSnapshot(h, 2);
      port.deliverSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          indexRevision: absent ? 0 : null,
          indexSuffix: {
            base: absent ? { epoch: 1, indexRevision: 1 } : null,
            indexRevision: 0,
            fromOrdinal: 11,
            entries: h.entries.slice(11),
          },
        },
      });
      if (!absent)
        port.deliverSkeleton(
          hostSkeleton(h, 2, { fromOrdinal: 0, toOrdinal: h.rows.length }),
        );
      vi.advanceTimersByTime(1000000);
      const controls = session
        .framesOfKind("turnControl")
        .map((f) => chatPartClientFrameSchema.parse(f).control.type);
      const w = port.handle.store.getState().transcriptWindow;
      expect({
        finished: controls.includes("finished"),
        applied: controls.includes("applied"),
        invalidated: w.invalidated,
        repair: session.framesOfKind("resnapshot").length,
        restarts: fake.sessions.length - 1,
      }).toEqual({
        finished: !absent,
        applied: !absent,
        invalidated: false,
        repair: 0,
        restarts: absent ? 1 : 0,
      });
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps one owned read across a two second view retry", () => {
  vi.useFakeTimers();
  try {
    const { port, fake } = open(),
      h = hostTranscript("none", OVER_ONE_FRAME);
    const request = openAtSavedRow(port, h);
    vi.advanceTimersByTime(2000);
    port.handle.store.getState().askAgainForMissingRows();
    vi.advanceTimersByTime(32000);
    port.deliverRange(hostAnswer(h, request, 1));
    vi.advanceTimersByTime(300000);
    expect(oldTurnRequests(port)).toEqual([request]);
    expect(fake.sessions).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("does not coalesce a retired read back into the ninth replacement", () => {
  vi.useFakeTimers();
  try {
    const { port, fake } = open();
    const old = hostTranscript("none", OVER_ONE_FRAME),
      edited = hostTranscript("slice", OVER_ONE_FRAME);
    openAtSavedRow(port, old);
    for (let i = 0; i < 8; i++) {
      const h = i % 2 ? old : edited;
      const entries = h.entries.flatMap((entry, ordinal) =>
        edited.entries[ordinal].bodyDigest === old.entries[ordinal].bodyDigest
          ? []
          : [{ ordinal, entry }],
      );
      port.deliverIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: h.rows.length,
          indexRevision: i + 2,
          changes: [{ type: "updated", entries }],
        }),
      );
      vi.advanceTimersByTime(500);
    }
    expect(oldTurnRequests(port)).toHaveLength(9);
    const req = oldTurnRequests(port).at(-1);
    if (!req) throw new Error("No replacement");
    port.deliverRange(hostAnswer(old, req, 1));
    vi.advanceTimersByTime(300000);
    expect(fake.sessions).toHaveLength(1);
    expect(seatedOldTurn(port, SAVED_ROW)).toEqual(oldTurnOf(old));
  } finally {
    vi.useRealTimers();
  }
});
it.each(["omission", "duplicate event"] as const)(
  "refuses a range with %s without reporting success",
  (bad) => {
    vi.useFakeTimers();
    try {
      const { port, session, fake, fragments } = open();
      const h = hostTranscript("none", OVER_ONE_FRAME);
      const req = openAtSavedRow(port, h);
      const answer = hostAnswer(h, req, 1);
      const range = answer.range;
      const invalid =
        bad === "omission"
          ? {
              omitted: [
                { kind: "message", id: "old-turn", tag: "v1", index: 0 },
              ],
              messages: range.messages.slice(1),
            }
          : { events: [setupEvent, setupEvent] };

      const before = session.framesOfKind("turnControl").length;
      for (const emit of fragments(
        { type: "range", requestId: req.requestId, at: 2 },
        { ...answer, range: { ...range, ...invalid } },
      ))
        emit();
      vi.advanceTimersByTime(300000);
      expect(fake.sessions).toHaveLength(2);
      expect(fake.subscribes[1].params).not.toHaveProperty("parts");
      expect(
        session
          .framesOfKind("turnControl")
          .slice(before)
          .map((f) => chatPartClientFrameSchema.parse(f).control.type),
      ).not.toContain("finished");
    } finally {
      vi.useRealTimers();
    }
  },
);
it.each([true, false])(
  "shares the move budget across fresh IDs, final success %s",
  (success) => {
    vi.useFakeTimers();
    try {
      const { port, session, fake } = open(),
        h = hostTranscript("none", OVER_ONE_FRAME);
      const first = openAtSavedRow(port, h);
      const move = (requestId: string) =>
        session.emit(
          {
            kind: "turnData",
            hasBinaryPayload: false,
            generation: 3,
            attempt: 1,
            packet: { type: "rangeOutcome", requestId, reason: "moved" },
          },
          null,
        );
      move(first.requestId);
      move(first.requestId);
      const second = oldTurnRequests(port)[1];
      expect(second).toBeDefined();
      move(second.requestId);
      const last = oldTurnRequests(port)[2];
      if (success) port.deliverRange(hostAnswer(h, last, 1));
      else move(last.requestId);
      vi.advanceTimersByTime(300000);
      expect(oldTurnRequests(port)).toHaveLength(3);
      expect(fake.sessions).toHaveLength(success ? 1 : 2);
      if (success) expect(seatedOldTurn(port, SAVED_ROW)).toEqual(oldTurnOf(h));
      else expect(fake.subscribes[1].params).not.toHaveProperty("parts");
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["none", "exchange", "drawn"] as const)(
  "checks the candidate after reusing a Focused %s final class",
  (kind) => {
    const h = hostTranscript("none", OVER_ONE_FRAME);
    const entries = h.entries.slice(0, 3).map((e, i) => ({
      ...e,
      focusedClass: i === 2 ? kind : ("drawn" as const),
      ...(kind === "exchange" && i === 2
        ? { focusedExchangeAgentIds: ["peer"] }
        : {}),
    }));
    const newest = { ...h.entries[2], focusedClass: "drawn" as const };
    const tail = {
      fromOrdinal: 2,
      rowIds: [newest.rowId],
      messages: [userMessage("u-2", 2)],
      events: [],
      rowContext: {},
    };
    const input = { epoch: 1, rowCount: 3, indexRevision: null, tail };
    const start = () =>
      windowInIndex(emptyTranscriptWindow(), { ruleVersion: 1 });
    const first = applyWindowedSnapshot(start(), input, null, null);
    const old = applySkeletonChunk(first, {
      epoch: 1,
      fromOrdinal: 0,
      entries,
      isFinal: true,
    });
    const indexSuffix = {
      base: null,
      indexRevision: 0,
      fromOrdinal: 2,
      entries: [newest],
    };
    const second = { ...input, indexSuffix };
    const snap = {
      ...hostSnapshot(h, 1).snapshot,
      rowCount: 3,
      tail,
      indexSuffix,
    };
    expect(
      bootstrapSeated(applyWindowedSnapshot(start(), second, null, null), snap),
    ).toBe(true);
    expect(
      bootstrapSeated(applyWindowedSnapshot(old, second, null, null), snap),
    ).toBe(kind === "drawn");
  },
);
it.each(["passive", "catch-up"] as const)(
  "settles exactly once if the last %s allowance moves",
  (kind) => {
    vi.useFakeTimers();
    try {
      const released = vi.fn(),
        expire = vi.fn(),
        send = vi.fn();
      const a = new ChatRead(availableMoves(2, 1, 1), released, send, expire);
      const fallback = vi.fn();
      const budget = new ChatMoveBudget();
      const charge = (limit: number) =>
        budget.charge(1, { fromOrdinal: 7, toOrdinal: 9 }, limit);
      expect(a.move(charge, fallback)).toBe(true);
      const b = new ChatRead(
        availableMoves(
          a.remaining - 1,
          kind === "passive" ? 0 : 2,
          kind === "catch-up" ? 0 : 2,
        ),
        released,
        send,
        expire,
      );
      expect(b.remaining).toBe(0);
      expect(
        b.transition({ kind: "admitted", transfer: 3, cancel: vi.fn() }),
      ).toBe(true);
      expect(b.move(charge, fallback)).toBe(false);
      expect(b.move(charge, fallback)).toBe(false);
      expect(fallback).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(300000);
      expect(released.mock.calls).toEqual([["replaced"], ["refused"]]);
      expect(expire).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps move counters shared after splitting and merging the unfinished ranges", () => {
  const credits = new ChatMoveBudget();
  const ask = (fromOrdinal: number, toOrdinal: number) =>
    credits.charge(1, { fromOrdinal, toOrdinal }, 2);
  expect(ask(0, 6)).toBe(true);
  credits.served(1, { fromOrdinal: 2, toOrdinal: 4 });
  expect(ask(4, 6)).toBe(true);
  expect(ask(0, 2)).toBe(false);
  expect(ask(0, 8)).toBe(false);
  credits.served(1, { fromOrdinal: 0, toOrdinal: 6 });
  expect(ask(0, 8)).toBe(true);
});

it("keeps both unbound waits through cancellation and retires a bound move only once", () => {
  vi.useFakeTimers();
  try {
    const { port, session, fake, fragments, cancel } = open();
    const h = hostTranscript("none", OVER_ONE_FRAME);
    const first = openAtSavedRow(port, h);
    port.handle.store.getState().holdTranscriptOrdinal(1);
    const pending = port.requests();
    expect(pending).toHaveLength(2);
    const other = pending.find((req) => req.requestId !== first.requestId);
    if (!other) throw new Error("Missing other request");
    const range = (request: typeof first) =>
      fragments(
        { type: "range", requestId: request.requestId, at: 2 },
        hostAnswer(h, request, 1),
      );
    const lost = range(first);
    cancel();
    vi.advanceTimersByTime(40001);
    expect(port.requests()).toEqual([...pending, ...pending]);
    for (const emit of lost) emit();
    port.deliverRange(hostAnswer(h, other, 1));
    const move = (requestId: string) =>
      session.emit(
        {
          kind: "turnData",
          hasBinaryPayload: false,
          generation: 3,
          attempt: 1,
          packet: { type: "rangeOutcome", requestId, reason: "moved" },
        },
        null,
      );
    move(first.requestId);
    const second = port.requests().at(-1);
    if (!second) throw new Error("missing move");
    range(second)[0]();
    cancel();
    move(second.requestId);
    const last = port.requests().at(-1);
    if (!last) throw new Error("missing last move");
    port.deliverRange(hostAnswer(h, last, 1));
    const before = session.framesOfKind("turnControl").length;
    range(last)[0]();
    expect(
      session
        .framesOfKind("turnControl")
        .slice(before)
        .map((f) => chatPartClientFrameSchema.parse(f).control.type),
    ).toEqual(["cancel"]);
    vi.advanceTimersByTime(300000);
    expect(new Set(port.requests().map((r) => r.requestId)).size).toBe(4);
    expect(fake.sessions).toHaveLength(1);
    expect(seatedOldTurn(port, SAVED_ROW)).toEqual(oldTurnOf(h));
  } finally {
    vi.useRealTimers();
  }
});
it("drops a sealed future read on an earlier edit without forgetting the missing state", () => {
  vi.useFakeTimers();
  try {
    const { port, fake, session, fragments } = open();
    const old = hostTranscript("none", OVER_ONE_FRAME),
      edited = hostTranscript("slice", OVER_ONE_FRAME);
    const req = openAtSavedRow(port, old);
    for (const emit of fragments(
      { type: "range", at: 5, requestId: req.requestId },
      hostAnswer(old, req, 1),
    ))
      emit();
    const entries = edited.entries.flatMap((entry, ordinal) =>
      entry.bodyDigest === old.entries[ordinal].bodyDigest
        ? []
        : [{ ordinal, entry }],
    );
    port.deliverIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: edited.rows.length,
        indexRevision: 2,
        changes: [{ type: "updated", entries }],
      }),
    );
    const controls = () =>
      session
        .framesOfKind("turnControl")
        .map((f) => chatPartClientFrameSchema.parse(f).control);
    expect(controls()).toContainEqual({
      type: "cancel",
      transfer: 4,
      generation: 3,
    });
    expect(controls()).not.toContainEqual({
      type: "finished",
      transfer: 4,
      generation: 3,
    });
    expect(seatedOldTurn(port, SAVED_ROW)).toBeUndefined();
    vi.advanceTimersByTime(500);
    const fresh = oldTurnRequests(port).at(-1);
    if (!fresh) throw new Error("missing replacement");
    port.deliverRange(hostAnswer(edited, fresh, 1));
    vi.advanceTimersByTime(100001);
    expect(
      controls().some((c) => c.type === "repeatState" && c.next === 4),
    ).toBe(true);
    expect(fake.sessions).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

function openForPassiveProof() {
  const client = open(),
    h = hostTranscript("none", OVER_ONE_FRAME);
  client.port.deliverSnapshot(hostSnapshot(h, 1));
  client.port.deliverSkeleton(
    hostSkeleton(h, 1, { fromOrdinal: 0, toOrdinal: h.rows.length }),
  );
  const store = client.port.handle.store;
  const ask = (i: number) =>
    store.getState().requestPassiveFollowBodyProof(i, "reader" + i);
  return { ...client, h, ask, store };
}
it.each([true, false])(
  "handles an unbound move then the last permitted passive ID, success %s",
  (success) => {
    vi.useFakeTimers();
    try {
      const { port, session, fake, ask, fragments, cancel, h, close } =
        openForPassiveProof();
      ask(1);
      expect(port.requests()).toHaveLength(1);
      const move = (requestId: string) =>
        session.emit(
          {
            kind: "turnData",
            generation: 3,
            attempt: 1,
            hasBinaryPayload: false,
            packet: { type: "rangeOutcome", requestId, reason: "moved" },
          },
          null,
        );
      move(port.requests()[0].requestId);
      expect(port.requests()).toHaveLength(2);
      const b = port.requests()[1];
      const emits = fragments(
        { type: "range", requestId: b.requestId, at: 1 },
        hostAnswer(h, b, 1),
      );
      emits[0]();
      if (success) for (const emit of emits.slice(1)) emit();
      else cancel();
      move(b.requestId);
      vi.advanceTimersByTime(300000);
      expect(port.requests()).toHaveLength(2);
      expect(fake.sessions).toHaveLength(success ? 1 : 2);
      expect(close).toHaveBeenCalledTimes(success ? 0 : 1);
      if (!success)
        expect(fake.subscribes[1].params).not.toHaveProperty("parts");
    } finally {
      vi.useRealTimers();
    }
  },
);
it("leaves room for a click and wakes pending passive reads on capacity release", () => {
  vi.useFakeTimers();
  try {
    const { port, store, fake, ask, h } = openForPassiveProof();
    for (let i = 1; i <= 9; i++) ask(i);
    const ordinals = () => port.requests().map((r) => r.fromOrdinal);
    expect(ordinals()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    store.getState().holdTranscriptOrdinal(10);
    expect(ordinals()).toEqual([1, 2, 3, 4, 5, 6, 7, 10]);
    store.getState().completePassiveFollowBodyProof("reader9");
    const serve = (i: number) =>
      port.deliverRange(hostAnswer(h, port.requests()[i], 1));
    serve(7);
    serve(0);
    expect(ordinals()).toEqual([1, 2, 3, 4, 5, 6, 7, 10, 8]);
    for (const i of [1, 2, 3, 4, 5, 6, 8]) serve(i);
    vi.advanceTimersByTime(300000);
    expect(ordinals()).toEqual([1, 2, 3, 4, 5, 6, 7, 10, 8]);
    expect(fake.sessions).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])(
  "retires a withdrawn passive read with a prefix %s",
  (admitted) => {
    vi.useFakeTimers();
    try {
      const { port, session, store, fake, ask, h, fragments } =
        openForPassiveProof();
      ask(1);
      const read = port.requests()[0];
      const lost = fragments(
        { type: "range", at: 1, requestId: read.requestId },
        hostAnswer(h, read, 1),
      );
      if (admitted) lost[0]();
      store.getState().completePassiveFollowBodyProof("reader1");
      vi.advanceTimersByTime(300000);
      expect(port.requests()).toHaveLength(1);
      expect(fake.sessions).toHaveLength(1);
      if (admitted)
        expect(
          session
            .framesOfKind("turnControl")
            .map((f) => chatPartClientFrameSchema.parse(f).control),
        ).toContainEqual({ type: "cancel", generation: 3, transfer: 3 });
    } finally {
      vi.useRealTimers();
    }
  },
);

it("retires the last offscreen hold without affecting another consumer", () => {
  vi.useFakeTimers();
  try {
    const { store, fake, port } = openForPassiveProof();
    const release = store.getState().holdTranscriptOrdinal(1);
    const second = store.getState().holdTranscriptOrdinal(1);
    release();
    vi.advanceTimersByTime(40001);
    expect(port.requests()).toHaveLength(2);
    second();
    vi.advanceTimersByTime(300000);
    expect(port.requests()).toHaveLength(2);
    expect(fake.sessions).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  "zero-row base",
  "hidden omission",
  "old row context",
  "question past the end",
  "other view",
] as const)(
  "refuses a first snapshot with %s before it opens the chat",
  (reason) => {
    vi.useFakeTimers();
    try {
      const { session, fragments, port, fake } = open();
      const h = hostTranscript("none", OVER_ONE_FRAME);
      const frame = hostSnapshot(h, 2);
      const snap = frame.snapshot;
      const variant = {
        "zero-row base": {
          rowCount: 0,
          tail: { fromOrdinal: 0, rowIds: [], messages: [], events: [] },
          indexSuffix: {
            base: { epoch: 1, indexRevision: 0 },
            fromOrdinal: 0,
            indexRevision: 1,
            entries: [],
          },
        },
        "hidden omission": {
          tail: {
            ...snap.tail,
            omitted: [{ id: "old-turn", kind: "message", tag: "v1", index: 0 }],
          },
        },
        "old row context": {
          tail: { ...snap.tail, rowContext: { "outside-tail": {} } },
        },
        "question past the end": {
          derived: {
            ...snap.derived,
            interviewAnswerability: [
              { blockId: "question", ordinal: snap.rowCount },
            ],
          },
        },
        "other view": { focusedIndex: { ruleVersion: 15 } },
      }[reason];
      for (const emit of fragments(
        { type: "snapshot", through: 0 },
        { ...frame, snapshot: { ...snap, ...variant } },
      ))
        emit();
      vi.advanceTimersByTime(300000);
      const controls = session
        .framesOfKind("turnControl")
        .map((f) => chatPartClientFrameSchema.parse(f).control.type);
      expect(controls).not.toContain("finished");
      expect(controls).not.toContain("applied");
      expect(port.requests()).toHaveLength(0);
      expect(session.framesOfKind("resnapshot")).toHaveLength(0);
      expect(fake.sessions).toHaveLength(2);
      expect(fake.subscribes[1].params).not.toHaveProperty("parts");
    } finally {
      vi.useRealTimers();
    }
  },
);
