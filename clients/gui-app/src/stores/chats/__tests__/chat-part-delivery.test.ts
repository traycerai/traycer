import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import * as draftPort from "@/lib/persist/landing-sends-port";
import { chatOf, snapshotOf } from "./focused-exchange-chat-fixtures";
import type { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { z } from "zod";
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
  return openView(batch, false);
}
function openView(batch: boolean, focused: boolean) {
  return openTransport(batch, focused, 76);
}
function openTransport(batch: boolean, focused: boolean, minor: 75 | 76) {
  const fake = new FakeStreamClient(false),
    close = vi.fn();
  const v = { major: 1, minor };
  fake.subscribeWithParamsProvider = (method, provider) =>
    fake.subscribe(method, provider(v));
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    ...(focused
      ? {
          transcriptViews: {
            opensIn: "focused" as const,
            streamClientFactory: () => {
              throw Error("unexpected beside");
            },
          },
        }
      : {}),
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
  if (minor === 76)
    expect(fake.subscribes[0].params).toMatchObject({ parts: { attempt: 1 } });
  else expect(fake.subscribes[0].params).not.toHaveProperty("parts");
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
    // An older or equal replacement conflicts with the first admitted
    // representation. It cannot finish on behalf of the queue update.
    expect(status()).toBe("idle");
    if (order !== "next") {
      expect(fake.sessions).toHaveLength(2);
      expect(controlsOf(session)).not.toContainEqual(
        expect.objectContaining({ type: "finished", transfer: 3 }),
      );
      return;
    }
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
      const budget = new ChatMoveBudget((_, i) => String(i));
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
  const credits = new ChatMoveBudget((_, i) => String(i));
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
    const { port, session, fake, fragments, cancel, ask, h, store } =
      openForPassiveProof();
    ask(1);
    store.getState().holdTranscriptOrdinal(SAVED_ROW);
    const first = port.requests()[1];
    const pending = port.requests();
    expect(pending).toHaveLength(2);
    const other = pending.find((req) => req.requestId !== first.requestId);
    if (!other) throw new Error("Missing other request");
    const range = (request: typeof first) =>
      fragments(
        { type: "range", requestId: request.requestId, at: 1 },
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
      else {
        cancel();
        expect(fake.sessions).toHaveLength(2);
        expect(close).toHaveBeenCalledOnce();
      }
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
it.each([false, true])(
  "serializes passive work and replaces a lost foreground begin, admitted %s",
  (admitted) => {
    const { port, store, session, ask, h, fragments, fake } =
      openForPassiveProof();
    for (let i = 1; i <= 7; i++) ask(i);
    const ordinals = () => port.requests().map((r) => r.fromOrdinal);
    expect(ordinals()).toEqual([1]);
    store.getState().requestFindReadOrdinal(7);
    const second = port.requests()[1];
    const parts = fragments(
      { type: "range", at: 1, requestId: second.requestId },
      hostAnswer(h, second, 1),
    );
    if (admitted) parts[0]();
    store.getState().requestFindReadOrdinal(8);
    expect(ordinals()).toEqual([1, 7, 8]);
    expect(
      session.framesOfKind("loadRange").map((f) => f.request),
    ).toMatchObject([
      { lane: { kind: "background", order: 1 } },
      { lane: { kind: "foreground", order: 1 } },
      { lane: { kind: "foreground", order: 2 } },
    ]);
    port.deliverRange(hostAnswer(h, port.requests()[2], 1));
    for (const emit of parts) emit();
    expect(controlsOf(session)).not.toContainEqual({
      generation: 3,
      type: "finished",
      transfer: 3,
    });
    expect(fake.sessions).toHaveLength(1);
  },
);
it("serves a queued Find immediately on hold release with background stalled", () => {
  const { port, store, ask } = openForPassiveProof();
  for (let i = 1; i <= 7; i++) ask(i);
  const release = store.getState().holdTranscriptOrdinal(10);
  store.getState().requestFindReadOrdinal(8);
  expect(port.requests().map((r) => r.fromOrdinal)).toEqual([1, 10]);
  release();
  expect(port.requests().map((r) => r.fromOrdinal)).toEqual([1, 10, 8]);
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

function sendPart(
  {
    session,
    slot,
    attempt,
  }: { session: FakeStreamSession; slot: number; attempt: number },
  id: number,
  purpose: ChatPartPurpose,
  frame: object,
) {
  for (const { packet, bytes } of partsFor(
    { epicId: EPIC_ID, chatId: CHAT_ID },
    id,
    purpose,
    [{ bytes: encoder.encode(JSON.stringify(frame)), slot, held: false }],
  ).frames)
    session.emit(
      {
        kind: "turnData",
        hasBinaryPayload: true,
        generation: 3,
        attempt,
        packet,
      },
      bytes,
    );
}
function reopen(fake: FakeStreamClient, port: HeldRecordsPort) {
  port.handle.store.getState().retryKeepingTranscript();
  const next = fake.sessions[1];
  next.negotiatedSchemaVersion = { major: 1, minor: 76 };
  next.emitStatus("open");
  const { parts } = z
    .object({ parts: z.object({ attempt: z.number() }) })
    .parse(fake.subscribes[1].params);
  return {
    next,
    send: (id: number, p: ChatPartPurpose, f: object) =>
      sendPart({ session: next, slot: id, attempt: parts.attempt }, id, p, f),
  };
}
const controlsOf = (session: FakeStreamSession) =>
  session
    .framesOfKind("turnControl")
    .map((f) => chatPartClientFrameSchema.parse(f).control);
it("never confirms an active held copy with different incoming text", () => {
  const { port, fake } = open();
  const a = hostSnapshot(hostTranscript("none", OVER_ONE_FRAME), 1);
  port.deliverSnapshot(a);
  const { next, send } = reopen(fake, port);
  const tail = a.snapshot.tail;
  const messages = tail.messages.map((m) =>
    m.messageId === "new-turn" && m.role === "assistant"
      ? { ...m, blocks: m.blocks.map((b) => ({ ...b, text: "CORRECTED" })) }
      : m,
  );
  send(
    1,
    { type: "snapshot", through: 0 },
    { ...a, snapshot: { ...a.snapshot, tail: { ...tail, messages } } },
  );
  expect(controlsOf(next).map((c) => c.type)).not.toContain("applied");
  expect(fake.sessions).toHaveLength(3);
});
it("validates pinned slots before publishing a replacement", () => {
  const { port, session, fake, close } = open();
  const a = hostSnapshot(hostTranscript("none", OVER_ONE_FRAME), 1);
  port.deliverSnapshot(a);
  const b = {
    ...a,
    snapshot: { ...a.snapshot, chat: { ...a.snapshot.chat, title: "REFUSED" } },
  };
  sendPart(
    { session, slot: 1, attempt: 1 },
    2,
    { type: "resnapshot", through: 1, rebuild: true },
    b,
  );
  expect(fake.sessions).toHaveLength(2);
  expect(close).toHaveBeenCalledOnce();
  expect(port.handle.store.getState().chat?.title).not.toBe("REFUSED");
});
function focusedTail(kind: "none" | "drawn" | "exchange", fromOrdinal: number) {
  const h = hostTranscript("none", OVER_ONE_FRAME),
    a = hostSnapshot(h, 1);
  const entries = h.entries.slice(0, 3).map((e, i) => ({
    ...e,
    focusedClass: i === 2 ? kind : ("drawn" as const),
    ...(kind === "exchange" && i === 2
      ? { focusedExchangeAgentIds: ["absent"] }
      : {}),
  }));
  const suffix = entries.slice(fromOrdinal);
  const input = {
    ...a.snapshot,
    focusedIndex: { ruleVersion: 15 },
    rowCount: 3,
    tail: {
      fromOrdinal,
      rowIds: suffix.map((e) => e.rowId),
      messages: suffix.map((_, i) =>
        userMessage("u-" + (fromOrdinal + i), fromOrdinal + i),
      ),
      events: [],
      rowContext: {},
    },
    indexSuffix: { base: null, indexRevision: 0, fromOrdinal, entries: suffix },
  };
  return {
    frame: { ...a, snapshot: input },
    skeleton: {
      ...hostSkeleton(h, 1, { fromOrdinal: 0, toOrdinal: 3 }),
      chunk: { epoch: 1, fromOrdinal: 0, isFinal: true, entries },
    },
  };
}
it.each(["none", "exchange"] as const)(
  "declines a cold Focused starter hiding the only supplied row as %s",
  (kind) => {
    const { port, session, fake } = openView(false, true);
    port.deliverSnapshot(focusedTail(kind, 2).frame);
    expect(controlsOf(session).map((c) => c.type)).not.toContain("applied");
    expect(fake.sessions).toHaveLength(2);
  },
);
it.each(["none", "drawn"] as const)(
  "only observes a draft after the warm %s window commits",
  (kind) => {
    const { port, fake } = openView(false, true);
    const { frame, skeleton } = focusedTail(kind, 0);
    port.deliverSnapshot(frame);
    port.deliverSkeleton(skeleton);
    expect(port.handle.store.getState().transcriptWindow.skeletonComplete).toBe(
      true,
    );
    const { next, send } = reopen(fake, port);
    vi.spyOn(draftPort, "desktopLandingSends").mockReturnValue(true);
    vi.spyOn(draftPort, "desktopQueueEditProofTargets").mockReturnValue(
      new Set(["u-2"]),
    );
    const proof = vi
      .spyOn(draftPort, "observeDesktopQueueEditDrafts")
      .mockImplementation(() => {});
    try {
      send(1, { type: "snapshot", through: 0 }, focusedTail("drawn", 2).frame);
      expect(controlsOf(next).some((c) => c.type === "applied")).toBe(
        kind === "drawn",
      );
      expect(fake.sessions).toHaveLength(kind === "drawn" ? 2 : 3);
      expect(
        proof.mock.calls
          .flatMap((c) => c[1])
          .filter((x) => x.messageId === "u-2"),
      ).toHaveLength(kind === "drawn" ? 1 : 0);
    } finally {
      vi.restoreAllMocks();
    }
  },
);
it("rejects a changed begin on a completed transfer", () => {
  const { port, session, ask, h } = openForPassiveProof();
  ask(1);
  port.deliverRange(hostAnswer(h, port.requests()[0], 1));
  expect(controlsOf(session)).toContainEqual({
    type: "finished",
    generation: 3,
    transfer: 3,
  });
  ask(2);
  const second = port.requests()[1],
    start = controlsOf(session).length;
  sendPart(
    { session, slot: 89, attempt: 1 },
    3,
    { type: "range", requestId: second.requestId, at: 1 },
    hostAnswer(h, second, 1),
  );
  expect(
    controlsOf(session)
      .slice(start)
      .map((c) => c.type),
  ).not.toContain("finished");
});
it("releases a fenced handle at local cancellation", () => {
  const { port, session, store, ask, h, fragments } = openForPassiveProof();
  ask(1);
  const req = port.requests()[0];
  fragments(
    { type: "range", requestId: req.requestId, at: 1 },
    hostAnswer(h, req, 1),
  )[0]();
  session.emit(
    {
      kind: "turnData",
      hasBinaryPayload: false,
      generation: 3,
      attempt: 1,
      packet: {
        type: "retired",
        handle: { slot: 1, incarnation: 1 },
        lastUse: 1,
        pending: [3],
      },
    },
    null,
  );
  expect(controlsOf(session).map((c) => c.type)).not.toContain("released");
  store.getState().completePassiveFollowBodyProof("reader1");
  expect(controlsOf(session).map((c) => c.type)).toContain("released");
});
it.each(["match", "mutate", "rebuild"])(
  "limits resume credit to the offered stream: %s",
  (kind) => {
    vi.useFakeTimers();
    try {
      const { port, fake } = open(),
        chat = chatOf(257, () => false);
      const h = {
        ...chat,
        entries: chat.entries.map(({ focusedClass: _, ...entry }) => entry),
      };
      const start = snapshotOf(h, 256);
      const a = {
        ...start,
        snapshot: {
          ...start.snapshot,
          tail: { ...start.snapshot.tail, rowIds: [h.entries[256].rowId] },
        },
      };
      port.deliverSnapshot(a);
      port.deliverSkeleton(
        hostSkeleton(h, 1, { fromOrdinal: 0, toOrdinal: 257 }),
      );
      const store = port.handle.store;
      expect(store.getState().transcriptWindow.skeletonComplete).toBe(true);
      const { next, send } = reopen(fake, port);
      expect(fake.subscribes[1].params).toHaveProperty("resume.blockDigests.0");
      if (kind === "mutate") {
        const e = store.getState().transcriptWindow.skeleton[17];
        if (!e) throw new Error("Missing offered skeleton row");
        Object.assign(e, {
          bodyDigest:
            (e.bodyDigest[0] === "A" ? "B" : "A") + e.bodyDigest.slice(1),
        });
      }
      send(1, { type: "snapshot", through: 0 }, a);
      const other = kind === "rebuild";
      if (other)
        send(
          2,
          { type: "resnapshot", through: 1, rebuild: true },
          { ...a, snapshot: { ...a.snapshot, transcriptEpoch: 2 } },
        );
      const n = other ? 2 : 1;
      send(
        n + 1,
        {
          type: "state",
          first: n,
          through: n,
          continuation: { kind: "skeletonChunk", epoch: n },
        },
        {
          ...hostSkeleton(h, n, { fromOrdinal: 256, toOrdinal: 257 }),
          retainedRows: 256,
        },
      );
      expect(store.getState().transcriptWindow.skeletonComplete).toBe(
        kind === "match",
      );
      vi.advanceTimersByTime(1100000);
      expect(next.framesOfKind("resnapshot")).toHaveLength(
        kind === "match" ? 0 : 3,
      );
    } finally {
      vi.useRealTimers();
    }
  },
);

function moved(session: FakeStreamSession, requestId: string) {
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
}
it.each([true, false])(
  "keeps the jump when passive proof leaves, admitted %s",
  (admitted) => {
    const { port, store, ask, h, fragments, fake } = openForPassiveProof();
    ask(1);
    const req = port.requests()[0];
    const steps = fragments(
      { type: "range", requestId: req.requestId, at: 1 },
      hostAnswer(h, req, 1),
    );
    if (admitted) steps[0]();
    store.getState().requestTranscriptOrdinal(1);
    store.getState().completePassiveFollowBodyProof("reader1");
    for (const send of steps.slice(admitted ? 1 : 0)) send();
    expect(store.getState().transcriptWindow.records.messages.has("u-1")).toBe(
      true,
    );
    expect(fake.sessions).toHaveLength(1);
  },
);
it("gives a new proof an independent allowance after final withdrawal", () => {
  const { port, store, session, ask, h, fake } = openForPassiveProof();
  ask(1);
  moved(session, port.requests()[0].requestId);
  store.getState().completePassiveFollowBodyProof("reader1");
  ask(1);
  moved(session, port.requests()[2].requestId);
  expect(fake.sessions).toHaveLength(1);
  expect(port.requests()).toHaveLength(4);
  port.deliverRange(hostAnswer(h, port.requests()[3], 1));
  expect(store.getState().transcriptWindow.records.messages.has("u-1")).toBe(
    true,
  );
});
it("does not replace a moved viewport read after the viewport leaves", () => {
  const { port, store, session } = openForPassiveProof();
  store
    .getState()
    .reportVisibleTranscriptRange({ fromOrdinal: 1, toOrdinal: 2 });
  const a = port.requests()[0];
  store.getState().reportVisibleTranscriptRange(null);
  moved(session, a.requestId);
  expect(port.requests()).toHaveLength(1);
});
it.each(["overtaken", "moved", "success"])(
  "charges active repairs moved twice before %s",
  (end) => {
    const { port, session, change, fake } = open();
    const h = hostTranscript("none", OVER_ONE_FRAME);
    const first = hostSnapshot(h, 1);
    const row = h.rows.length - 1;
    const entry = h.entries[row];
    const tail = {
      fromOrdinal: 39,
      rowIds: ["u-39"],
      messages: [userMessage("u-39", 90)],
      events: [],
      rowContext: {},
    };
    port.deliverSnapshot({
      ...first,
      snapshot: { ...first.snapshot, rowCount: 40, tail },
    });
    const store = port.handle.store;
    store
      .getState()
      .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
    const echo = (indexRevision: number) => {
      change({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "live",
          timestamp: 60 + indexRevision,
          delta: " more",
        },
      });
      port.deliverIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 40,
          indexRevision,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: 10,
                  entry: { ...entry, bodyDigest: "streaming-" + indexRevision },
                },
              ],
            },
          ],
        }),
      );
    };
    const answer = (i: number) => {
      const request = port.requests()[i];
      const frame = hostAnswer(
        h,
        { ...request, fromOrdinal: row, toOrdinal: row },
        1,
      );
      port.deliverRange({
        ...frame,
        range: { ...frame.range, fromOrdinal: 10, reachedEnd: false },
      });
    };
    expect(port.requests()).toHaveLength(1);
    echo(1);
    answer(0);
    expect(port.requests()).toHaveLength(2);
    moved(session, port.requests()[1].requestId);
    moved(session, port.requests()[2].requestId);
    expect(port.requests()).toHaveLength(4);
    if (end === "overtaken") echo(2);
    if (end === "moved") moved(session, port.requests()[3].requestId);
    else answer(3);
    expect(port.requests()).toHaveLength(4);
    expect(fake.sessions).toHaveLength(end === "moved" ? 2 : 1);
  },
);

it("recovers a 20 MiB row after the first capacity signal is lost, without resending Stop", () => {
  const { port, session, fake, close } = open();
  const h = hostTranscript("none", 20 * 1024 * 1024);
  openAtSavedRow(port, h);
  const store = port.handle.store;
  const stop = store.getState().stopTurn();
  if (!stop) throw new Error("Expected a Stop");
  expect(store.getState().pendingActions[stop]?.action).toBe("stop");
  // First terminal delivery dropped. The sender repeats it without any
  // following state. A delayed third copy must not reopen the new stream.
  const repeat = () =>
    session.emit(
      {
        kind: "turnData",
        generation: 3,
        attempt: 1,
        hasBinaryPayload: false,
        packet: { type: "capacityExceeded", bootstrap: 1, cut: 3, through: 2 },
      },
      null,
    );
  repeat();
  repeat();
  expect(fake.sessions).toHaveLength(2);
  expect(close).toHaveBeenCalledOnce();
  expect(fake.subscribes[1].params).not.toHaveProperty("parts");
  const ordinary = fake.sessions[1];
  ordinary.negotiatedSchemaVersion = { major: 1, minor: 76 };
  ordinary.emitStatus("open");
  ordinary.emit(
    {
      kind: "turnData",
      generation: 3,
      attempt: 1,
      hasBinaryPayload: false,
      packet: {
        type: "barrierConfirmed",
        bootstrap: 1,
        cut: 3,
        through: 2,
        watermark: 1,
        issued: 5,
      },
    },
    null,
  );
  const key = { bootstrap: 1, cut: 3, through: 2, watermark: 1 };
  replacement(ordinary, key, 3, replacementSnapshot(h));
  replacement(ordinary, key, 4, {
    ...runningQueue,
    kind: "actionAck",
    clientActionId: stop,
    action: "stop",
    status: "accepted",
    code: null,
    reason: null,
  });
  replacement(
    ordinary,
    key,
    5,
    hostSkeleton(h, 2, { fromOrdinal: 0, toOrdinal: h.rows.length }),
  );
  const reads = ordinary
    .framesOfKind("loadRange")
    .map((f) => chatLoadRangeRequestSchema.parse(f.request));
  const req = reads.find(
    (r) => r.fromOrdinal <= SAVED_ROW && r.toOrdinal >= SAVED_ROW,
  );
  if (!req) throw new Error("missing ordinary restore");
  for (let i = 0; i < 12; i++) {
    const raw = ordinary.framesOfKind("loadRange").at(i);
    if (!raw) break;
    const request = chatLoadRangeRequestSchema.parse(raw.request);
    const answer = hostAnswer(h, request, 2);
    ordinary.emit(answer, null);
  }
  expect(seatedOldTurn(port, SAVED_ROW)).toEqual(oldTurnOf(h));
  expect(store.getState().pendingActions[stop]).toBeUndefined();
  expect(ordinary.framesOfKind("stop")).toHaveLength(0);
  expect(fake.sessions).toHaveLength(2);
});
it("preserves move charges for an overlapping hold replaced before release", () => {
  const { port, session, store, fake } = openForPassiveProof();
  const release = store.getState().holdTranscriptOrdinals([1, 2]);
  moved(session, port.requests()[0].requestId);
  const end = store.getState().holdTranscriptOrdinals([1, 2, 3]);
  release();
  moved(session, port.requests()[1].requestId);
  expect(port.requests()).toHaveLength(3);
  moved(session, port.requests()[2].requestId);
  expect(fake.sessions).toHaveLength(2);
  end();
});
it("borrows a background request without taking foreground from another click", () => {
  const { port, session, store, ask } = openForPassiveProof();
  ask(1);
  store.getState().requestFindReadOrdinal(1);
  expect(port.requests()).toHaveLength(1);
  store.getState().requestFindReadOrdinal(3);
  expect(session.framesOfKind("loadRange").map((f) => f.request)).toMatchObject(
    [
      { lane: { kind: "background", order: 1 } },
      { lane: { kind: "foreground", order: 1 } },
    ],
  );
});
it("reclassifies a moved passive read that Find now requires", () => {
  const { port, session, store, ask } = openForPassiveProof();
  ask(1);
  store.getState().requestFindReadOrdinal(1);
  moved(session, port.requests()[0].requestId);
  expect(session.framesOfKind("loadRange").at(-1)).toMatchObject({
    request: { lane: { kind: "foreground", order: 1 } },
  });
  store.getState().requestFindReadOrdinal(2);
  expect(port.requests().at(-1)?.fromOrdinal).toBe(2);
});

// The real store observes identical arrival schedules. Do not feed Applied
// back to either sender. Both a foreground and a passive transfer are stalled.
function liveRelay(partsEnabled: boolean) {
  const { session, port, fragments, fake } = openTransport(
    false,
    false,
    partsEnabled ? 76 : 75,
  );
  const host = hostTranscript("none", OVER_ONE_FRAME);
  const store = port.handle.store;
  const first = hostSnapshot(host, 1);
  const index = hostSkeleton(host, 1, {
    fromOrdinal: 0,
    toOrdinal: host.rows.length,
  });
  if (partsEnabled) {
    port.deliverSnapshot(first);
    port.deliverSkeleton(index);
  } else {
    session.emit(first, null);
    session.emit(index, null);
  }
  store.getState().requestPassiveFollowBodyProof(1, "reader");
  store.getState().requestFindReadOrdinal(7);
  const requests = port.requests();
  if (partsEnabled) {
    expect(requests).toHaveLength(2);
    for (const request of requests)
      fragments(
        { type: "range", at: 1, requestId: request.requestId },
        hostAnswer(host, request, 1),
      )[0]();
  }
  const times: number[] = [];
  let stop: string | null = null;
  const observe = store.subscribe((state, previous) => {
    if (
      state.transcriptWindow.records.messages.get("new-turn")?.record !==
        previous.transcriptWindow.records.messages.get("new-turn")?.record ||
      (stop &&
        Object.hasOwn(previous.pendingActions, stop) &&
        !Object.hasOwn(state.pendingActions, stop))
    )
      times.push(Date.now());
  });
  let through = 1;
  const emit = (
    frame: { kind: string; hasBinaryPayload: boolean },
    settlement: boolean,
  ) => {
    if (!partsEnabled) return session.emit(frame, null);
    const data = encoder.encode(JSON.stringify(frame));
    session.emit(
      {
        kind: "turnData",
        generation: 3,
        attempt: 1,
        hasBinaryPayload: true,
        packet: {
          type: "effect",
          through: ++through,
          length: data.length,
          ...(settlement ? { settlement: true } : {}),
        },
      },
      data,
    );
  };
  const common = { epicId: EPIC_ID, chatId: CHAT_ID, hasBinaryPayload: false };
  function push(i: number) {
    const update = {
      ...common,
      kind: "blockDelta",
      event: {
        type: "text.delta",
        blockId: "live",
        timestamp: 60 + i,
        delta: "x",
      },
    };
    emit(update, false);
  }
  function finish(count: number) {
    const id = store.getState().stopTurn();
    if (!id)
      throw new Error(
        "Missing Stop action " +
          partsEnabled +
          " active=" +
          !!store.getState().activeTurn,
      );
    stop = id;
    const ack = {
      ...common,
      kind: "actionAck",
      action: "stop",
      clientActionId: id,
      status: "accepted",
      reason: null,
      code: null,
    };
    emit(ack, true);
    observe();
    expect(store.getState().pendingActions[id]).toBeUndefined();
    const m = store
      .getState()
      .transcriptWindow.records.messages.get("new-turn")?.record;
    expect(m?.role === "assistant" ? m.blocks : []).toContainEqual(
      expect.objectContaining({
        blockId: "live",
        text: "streaming" + "x".repeat(count),
      }),
    );
    expect(fake.sessions).toHaveLength(1);
    return times;
  }
  return { push, finish };
}
for (const rtt of [150, 1000])
  it.each([30, 50, 60])(
    "matches ordinary store commits at %i Hz and " +
      rtt +
      " ms RTT with both reads stalled",
    (rate) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(0);
        const parts = liveRelay(true);
        const ordinary = liveRelay(false);
        for (let i = 0; i < rate; i++) {
          vi.advanceTimersByTime(
            Math.round((i * 1000) / rate) + rtt / 2 - Date.now(),
          );
          parts.push(i);
          ordinary.push(i);
        }
        vi.advanceTimersByTime(1000 + rtt / 2 - Date.now());
        const ticks = parts.finish(rate);
        expect(ticks).toEqual(ordinary.finish(rate));
        expect(ticks).toHaveLength(rate + 1);
        expect(ticks.at(-1)).toBe(1000 + rtt / 2);
      } finally {
        vi.useRealTimers();
      }
    },
  );

it.each([false, true])(
  "hands Find its lane back when only warming remains, admitted %s",
  (admitted) => {
    const { port, store, session, fragments, h } = openForPassiveProof();
    store.getState().requestFindReadOrdinal(7);
    const first = port.requests()[0];
    const packets = fragments(
      { type: "range", at: 1, requestId: first.requestId },
      hostAnswer(h, first, 1),
    );
    if (admitted) packets[0]();
    const release = store.getState().warmTranscriptOrdinals([7]);
    store.getState().requestFindReadOrdinal(8);
    expect(
      session.framesOfKind("loadRange").map((f) => f.request),
    ).toMatchObject([
      { fromOrdinal: 7, lane: { kind: "foreground", order: 1 } },
      { fromOrdinal: 8, lane: { kind: "foreground", order: 2 } },
    ]);
    for (const emit of packets) emit();
    expect(controlsOf(session)).not.toContainEqual({
      generation: 3,
      type: "finished",
      transfer: 3,
    });
    release();
  },
);
it("serves a foreground hold past an ineligible ordinary warm hold", () => {
  const { port, store } = openForPassiveProof();
  store.getState().warmTranscriptOrdinals([1]);
  store.getState().warmTranscriptOrdinals([3]);
  store.getState().holdTranscriptOrdinal(7);
  expect(port.requests().map((r) => r.fromOrdinal)).toEqual([1, 7]);
});
it("serves a parked restore past an ineligible passive reader", () => {
  const { port, store, ask } = openForPassiveProof();
  ask(1);
  ask(2);
  store.getState().requestPassiveFollowBodyProof(7, "view:parked-restore");
  expect(port.requests().map((r) => r.fromOrdinal)).toEqual([1, 7]);
});
it("charges the same row when an index revision exchanges ordinals", () => {
  const rows = new Map([
    [7, "A"],
    [9, "B"],
  ]);
  const credits = new ChatMoveBudget((_, i) => rows.get(i));
  const charge = (i: number) =>
    credits.charge(1, { fromOrdinal: i, toOrdinal: i + 1 }, 2);
  expect(charge(7)).toBe(true);
  expect(charge(7)).toBe(true);
  rows.set(7, "B");
  rows.set(9, "A");
  expect(charge(9)).toBe(false);
  expect(charge(7)).toBe(true);
});

it.each([true, false])(
  "fences a queued Stop before the first byte and rechecks authority %s",
  async (allowed) => {
    const { store, session, fake } = openForPassiveProof();
    const sent = vi
      .spyOn(session, "sendClientFrame")
      .mockImplementationOnce(() => {});
    const stop = store.getState().stopTurn();
    if (!stop) throw Error("missing Stop");
    const queued = sent.mock.calls.at(0)?.[0];
    if (!queued) throw Error("missing submission");
    expect(queued.kind).toBe("stop");
    expect(hostDispatchIsCurrent(queued)).toBe(true);
    expect(hostDispatchIsCurrent(queued)).toBe(true);
    controlSignal(session, {
      type: "capacityExceeded",
      bootstrap: 1,
      cut: 2,
      through: 1,
    });
    expect(hostDispatchIsCurrent(queued)).toBe(false);
    expect(controlsOf(session).at(-1)).toMatchObject({
      type: "submissionBarrier",
      watermark: 0,
    });
    const next = fake.sessions[1];
    next.negotiatedSchemaVersion = { major: 1, minor: 76 };
    if (!allowed) store.setState({ access: null });
    next.emitStatus("open");
    await Promise.resolve();
    expect(next.framesOfKind("stop")).toHaveLength(allowed ? 1 : 0);
    expect(Object.hasOwn(store.getState().pendingActions, stop)).toBe(allowed);
    sent.mockRestore();
  },
);
function submitSteer(store: HeldRecordsPort["handle"]["store"]) {
  const id = store.getState().queueSteerNow("queue-1", null, false, {
    initiatorId: "tile",
    editSettings: null,
  });
  if (!id) throw Error("no steer");
  return id;
}
const refusalOf = (clientActionId: string) => ({
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hasBinaryPayload: false,
  kind: "actionAck",
  action: "queueSteerNow",
  status: "rejected",
  clientActionId,
  reason: "declined",
  code: "QUEUE_STEER_RESTART_UNCONFIRMED",
  steerRestartReasons: ["images"],
});
function replacementSnapshot(h: Parameters<typeof hostSnapshot>[0]) {
  const frame = hostSnapshot(h, 2);
  return {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    },
  };
}
function replacement(
  session: FakeStreamSession,
  key: { bootstrap: number; cut: number; through: number; watermark: number },
  sequence: number,
  frame: object,
) {
  const { bootstrap, cut, through, watermark } = key;
  session.emit(
    {
      kind: "replacementEffect",
      hasBinaryPayload: false,
      handoff: {
        attempt: 1,
        generation: 3,
        bootstrap,
        cut,
        through,
        watermark,
      },
      sequence,
      frame,
    },
    null,
  );
}
function controlSignal(session: FakeStreamSession, packet: object) {
  session.emit(
    {
      kind: "turnData",
      attempt: 1,
      generation: 3,
      hasBinaryPayload: false,
      packet,
    },
    null,
  );
}
it("repairs a replacement delta exactly once and continues after its snapshot", () => {
  const { session, store, fake, h } = openForPassiveProof();
  const key = { bootstrap: 1, cut: 2, through: 1, watermark: 0 };
  controlSignal(session, {
    type: "capacityExceeded",
    bootstrap: 1,
    cut: 2,
    through: 1,
  });
  const next = fake.sessions[1];
  next.negotiatedSchemaVersion = { major: 1, minor: 76 };
  next.emitStatus("open");
  const probe = { type: "barrierConfirmed", ...key, issued: 3 };
  controlSignal(next, probe);
  const delta = {
    kind: "blockDelta",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    hasBinaryPayload: false,
    event: { type: "text.delta", timestamp: 100, blockId: "live", delta: "?" },
  };
  const snapshot = replacementSnapshot(h);
  replacement(next, key, 3, delta);
  expect(controlsOf(next).at(-1)).toMatchObject({
    type: "repeatState",
    next: 2,
  });
  replacement(next, key, 2, snapshot);
  replacement(next, key, 3, delta);
  controlSignal(next, probe);
  replacement(next, key, 2, snapshot);
  replacement(next, key, 3, delta);
  next.emit(delta, null);
  replacement(next, { ...key, cut: 3 }, 4, delta);
  expect(controlsOf(next).at(-1)).toMatchObject({
    type: "applied",
    through: 3,
  });
  const message = store
    .getState()
    .transcriptWindow.records.messages.get("new-turn")?.record;
  expect(message?.role === "assistant" ? message.blocks : []).toContainEqual(
    expect.objectContaining({ text: "streaming?" }),
  );
});
it.each(["late", "before snapshot", "lost acceptance"] as const)(
  "preserves steer across a live terminal with decision %s",
  (mode) => {
    vi.useFakeTimers();
    try {
      const { store, session, h, fake } = openForPassiveProof();
      const steer = submitSteer(store);
      const first = store.getState().activeTurn?.turnId;
      const terminal = {
        type: "capacityExceeded",
        bootstrap: 1,
        cut: 2,
        through: 1,
      };
      controlSignal(session, terminal);
      const ordinary = fake.sessions[1];
      ordinary.negotiatedSchemaVersion = { major: 1, minor: 76 };
      const stop = store.getState().stopTurn();
      expect(ordinary.framesOfKind("stop")).toHaveLength(0);
      ordinary.emitStatus("open");
      if (!stop) throw Error("missing Stop");
      expect(ordinary.framesOfKind("stop")).toHaveLength(1);
      // The old client still owns the barrier even if its first copy and
      // the confirmation are lost. The new Stop never joins its watermark.
      controlSignal(session, terminal);
      vi.advanceTimersByTime(30001);
      const barriers = controlsOf(session).filter(
        (c) => c.type === "submissionBarrier",
      );
      expect(barriers.length).toBeGreaterThanOrEqual(3);
      expect(new Set(barriers.map((c) => JSON.stringify(c))).size).toBe(1);
      expect(barriers[0]).toMatchObject({ watermark: 1, cut: 2 });
      const confirm = {
        ...terminal,
        type: "barrierConfirmed",
        watermark: 1,
        issued: 3,
      };
      const refusal = refusalOf(steer);
      const snapshot = replacementSnapshot(h);
      replacement(ordinary, confirm, 2, refusal);
      expect(store.getState().steerRestartRefusals).toHaveLength(0);
      controlSignal(ordinary, confirm);
      const early = mode !== "late";
      if (early) replacement(ordinary, confirm, 3, snapshot);
      expect(controlsOf(ordinary).at(-1)).toMatchObject({
        type: "repeatState",
        next: 2,
      });
      replacement(ordinary, confirm, 2, early ? refusal : snapshot);
      expect(store.getState().steerRestartRefusals).toHaveLength(early ? 1 : 0);
      vi.advanceTimersByTime(30001);
      expect(controlsOf(ordinary)).toContainEqual({
        type: "repeatState",
        generation: 3,
        bootstrap: 1,
        next: 3,
      });
      replacement(ordinary, confirm, 3, early ? snapshot : refusal);
      if (mode === "lost acceptance") controlSignal(ordinary, confirm);
      replacement(ordinary, confirm, 2, early ? refusal : snapshot);
      replacement(ordinary, confirm, 3, early ? snapshot : refusal);
      expect(controlsOf(ordinary).at(-1)).toMatchObject({
        type: "applied",
        through: 3,
      });
      expect(store.getState().steerRestartRefusals).toEqual([
        expect.objectContaining({
          clientActionId: steer,
          turnId: first,
          initiatorId: "tile",
        }),
      ]);
      expect(session.framesOfKind("queueSteerNow")).toHaveLength(1);
      expect(ordinary.framesOfKind("queueSteerNow")).toHaveLength(0);
      expect(ordinary.framesOfKind("stop")).toHaveLength(1);
      expect(fake.sessions).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  },
);
it("follows a charged read through a same-epoch replacement index", () => {
  const { store, session, port, h, fake } = openForPassiveProof();
  const release = store.getState().holdTranscriptOrdinal(7);
  moved(session, port.requests()[0].requestId);
  moved(session, port.requests()[1].requestId);
  port.deliverIndexChanged(
    indexChanged({
      epoch: 1,
      indexRevision: 2,
      rowCount: h.rows.length,
      changes: [
        {
          type: "updated",
          entries: [
            { ordinal: 7, entry: h.entries[9] },
            { ordinal: 9, entry: h.entries[7] },
          ],
        },
      ],
    }),
  );
  expect(store.getState().transcriptWindow.skeleton[9]?.rowId).toBe(
    h.entries[7].rowId,
  );
  const end = store.getState().holdTranscriptOrdinal(9);
  release();
  const last = port.requests().at(-1);
  if (!last || last.fromOrdinal !== 9)
    throw Error("missing relocated read " + JSON.stringify(port.requests()));
  moved(session, last.requestId);
  expect(fake.sessions).toHaveLength(2);
  end();
});

it("repairs a last missing refusal on the old owner before minting a barrier", () => {
  const { store, session, fake } = openForPassiveProof();
  const id = submitSteer(store);
  const terminal = {
    type: "capacityExceeded",
    bootstrap: 1,
    through: 2,
    cut: 3,
  };
  controlSignal(session, terminal);
  expect(controlsOf(session).at(-1)).toMatchObject({
    type: "repeatState",
    next: 2,
  });
  controlSignal(session, { ...terminal, through: 1 });
  expect(fake.sessions).toHaveLength(1);
  const data = encoder.encode(JSON.stringify(refusalOf(id)));
  session.emit(
    {
      kind: "turnData",
      generation: 3,
      attempt: 1,
      hasBinaryPayload: true,
      packet: {
        type: "effect",
        through: 2,
        length: data.length,
      },
    },
    data,
  );
  expect(store.getState().steerRestartRefusals).toHaveLength(1);
  expect(fake.sessions).toHaveLength(2);
  expect(controlsOf(session).at(-1)).toMatchObject({
    type: "submissionBarrier",
    through: 2,
    watermark: 1,
    cut: 3,
  });
  controlSignal(session, terminal);
  expect(session.framesOfKind("queueSteerNow")).toHaveLength(1);
  expect(store.getState().steerRestartRefusals).toHaveLength(1);
});

it("keeps one turn Stop through an incompatible replacement", () => {
  const { store, session, fake } = openForPassiveProof();
  controlSignal(session, {
    type: "capacityExceeded",
    bootstrap: 1,
    cut: 2,
    through: 1,
  });
  const id = store.getState().stopTurn();
  expect(id).toBeTruthy();
  expect(store.getState().stopTurn()).toBe(id);
  const failed = fake.sessions[1];
  failed.negotiatedSchemaVersion = { major: 1, minor: 75 };
  failed.emitStatus("open");
  expect(failed.framesOfKind("stop")).toHaveLength(0);
  const next = fake.sessions[2];
  next.negotiatedSchemaVersion = { major: 1, minor: 76 };
  next.emitStatus("open");
  expect(next.framesOfKind("stop")).toMatchObject([{ clientActionId: id }]);
  expect(store.getState().stopTurn()).toBe(id);
  expect(next.framesOfKind("stop")).toHaveLength(1);
});
it("withdraws the background Stop together with the disabled state", async () => {
  const { store, session, fake } = openForPassiveProof();
  store.setState({
    backgroundItems: [
      {
        taskId: "task",
        kind: "command",
        title: "command",
        blockId: "tool",
        parentTaskId: null,
        scheduledFor: null,
        individualStopUnavailable: null,
      },
    ],
  });
  controlSignal(session, {
    type: "capacityExceeded",
    bootstrap: 1,
    cut: 2,
    through: 1,
  });
  const access = store.getState().access;
  const id = store.getState().stopBackgroundItem("task");
  expect(id).toBeTruthy();
  const next = fake.sessions[1];
  next.negotiatedSchemaVersion = { major: 1, minor: 76 };
  store.setState({ access: null });
  next.emitStatus("open");
  await Promise.resolve();
  expect(next.framesOfKind("stopBackgroundItem")).toHaveLength(0);
  expect(store.getState().pendingBackgroundStops).toEqual({});
  store.setState({ access });
  expect(store.getState().stopBackgroundItem("task")).toBeTruthy();
});
it("requests a silent tail once without replaying healthy in-order delivery", () => {
  vi.useFakeTimers();
  try {
    const { session, fake } = openForPassiveProof();
    const key = { bootstrap: 1, cut: 2, through: 1, watermark: 0 };
    controlSignal(session, {
      type: "capacityExceeded",
      bootstrap: 1,
      cut: 2,
      through: 1,
    });
    const next = fake.sessions[1];
    next.negotiatedSchemaVersion = { major: 1, minor: 76 };
    next.emitStatus("open");
    const high = { ...key, type: "barrierConfirmed", issued: 68 };
    controlSignal(next, high);
    for (let s = 2; s <= 67; s++) {
      replacement(next, key, s, {
        kind: "blockDelta",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hasBinaryPayload: false,
        event: {
          type: "text.delta",
          blockId: "live",
          timestamp: s,
          delta: "x",
        },
      });
    }
    const repeats = () =>
      controlsOf(next).filter((c) => c.type === "repeatState");
    expect(repeats()).toHaveLength(0);
    vi.advanceTimersByTime(20000);
    controlSignal(next, high);
    vi.advanceTimersByTime(10001);
    expect(repeats()).toMatchObject([{ next: 68 }]);
  } finally {
    vi.useRealTimers();
  }
});
it.each([true, false])(
  "requires whole-snapshot coverage with auxiliary change %s",
  (changed) => {
    vi.useFakeTimers();
    try {
      const { session, fake, store, h } = openForPassiveProof();
      const id = submitSteer(store);
      const key = { bootstrap: 1, cut: 2, through: 1, watermark: 1 };
      controlSignal(session, {
        type: "capacityExceeded",
        bootstrap: 1,
        cut: 2,
        through: 1,
      });
      const next = fake.sessions[1];
      next.negotiatedSchemaVersion = { major: 1, minor: 76 };
      next.emitStatus("open");
      controlSignal(next, { ...key, type: "barrierConfirmed", issued: 4 });
      const good = replacementSnapshot(h);
      replacement(next, key, 2, good);
      replacement(next, key, 3, {
        ...good,
        snapshot: {
          ...good.snapshot,
          transcriptEpoch: 1,
          indexRevision: 1,
          ...(changed
            ? {
                publication: {
                  kind: "owed",
                  reason: "pending-upload",
                  disposition: "retryable",
                },
              }
            : {}),
        },
      });
      replacement(next, key, 4, refusalOf(id));
      vi.advanceTimersByTime(90001);
      expect(store.getState().steerRestartRefusals).toHaveLength(
        changed ? 0 : 1,
      );
      expect(
        controlsOf(next)
          .filter((c) => c.type === "applied")
          .at(-1),
      ).toMatchObject({ through: changed ? 2 : 4 });
      if (changed) {
        expect(store.getState().connectionStatus).toBe("closed");
        expect(store.getState().pendingActions[id]).toBeTruthy();
      }
    } finally {
      vi.useRealTimers();
    }
  },
);
it.each([true, false])(
  "keeps command positions after replacement loss with confirmation %s",
  (confirmed) => {
    vi.useFakeTimers();
    try {
      const { session, store, fake } = openForPassiveProof();
      const old = submitSteer(store);
      controlSignal(session, {
        type: "capacityExceeded",
        bootstrap: 1,
        cut: 2,
        through: 1,
      });
      const key = { bootstrap: 1, cut: 2, through: 1, watermark: 1 };
      const one = fake.sessions[1];
      one.negotiatedSchemaVersion = { major: 1, minor: 76 };
      one.emitStatus("open");
      if (confirmed)
        controlSignal(one, { type: "barrierConfirmed", ...key, issued: 1 });
      const stop = store.getState().stopTurn();
      if (!stop) throw Error("missing Stop");
      expect(one.framesOfKind("stop")).toHaveLength(1);
      one.emitStatus("closed");
      const two = fake.sessions[2];
      two.negotiatedSchemaVersion = { major: 1, minor: 76 };
      two.emitStatus("open");
      const newer = submitSteer(store);
      expect(two.framesOfKind("stop")).toHaveLength(0);
      vi.advanceTimersByTime(30001);
      const repairs = controlsOf(two).filter((c) => c.type === "repairCommand");
      expect(repairs).toMatchObject([
        { key: null, position: 1 },
        { key, position: 1 },
        { key, position: 2 },
      ]);
      expect(repairs.map((c): unknown => JSON.parse(c.source))).toMatchObject([
        { clientActionId: old },
        { clientActionId: stop },
        { clientActionId: newer },
      ]);
      const f = repairs[1];
      const receipt = {
        type: "commandReceipt",
        position: 1,
        key: f.key,
        digest: f.digest,
        status: "refused",
      };
      controlSignal(two, { ...receipt, key: null });
      expect(store.getState().pendingActions[stop]).toBeTruthy();
      controlSignal(two, receipt);
      controlSignal(two, { ...receipt, status: "retained" });
      controlSignal(two, receipt);
      expect(store.getState().pendingActions[stop]).toBeUndefined();
      expect(store.getState().pendingActions[old]).toBeTruthy();
      expect(
        controlsOf(two).filter((c) => c.type === "positionAck"),
      ).toHaveLength(2);
      controlSignal(two, { type: "barrierConfirmed", ...key, issued: 3 });
      replacement(two, key, 2, refusalOf(old));
      replacement(two, key, 3, refusalOf(newer));
      expect(store.getState().steerRestartRefusals).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  },
);
