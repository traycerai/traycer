import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import type { RuntimeEvent } from "@traycer/protocol/host/agent/gui/agent-runtime";
import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  event,
  steer,
  alert,
  requestRow,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import {
  permissionRequest,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { pendingLocalSend } from "@/stores/chats/__tests__/unaccepted-local-send";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { buildTranscriptRecordLookup } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/schemas";
import { heldPresentation } from "../drawn-transcript-screen";
import {
  type ContentBlock,
  agentRow,
  outsideRow,
  ownerRow,
  priya,
  DISPLAY,
  renderedInput,
  turn,
  words,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectActivityTranscript } from "@/components/courier/courier-transcript-projection";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { createActivityProjection } from "@/components/courier/courier-outside-folds";
import {
  createChatSessionStore,
  HYDRATION_REQUEST_TIMEOUT_MS,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import {
  forgetDrawnScreens,
  rememberDrawnScreen,
  screenFor,
} from "@/stores/chats/drawn-screen";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import {
  connect,
  fakeStreams,
  focusedFrame,
  storeOptions,
  streamAt,
} from "@/stores/chats/__tests__/chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  hostSkeleton,
  hostAnswer,
  indexChanged,
  runningActiveTurn,
  snapshot,
} from "@/stores/chats/__tests__/held-records-host-fixture";

const identity = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  tileInstanceId: "support",
};

afterEach(() => {
  cleanup();
  forgetDrawnScreens([identity.tileInstanceId]);
});

function history(messages: Message[], activeTurnId: string | null) {
  const input = { messages, activeTurnId, events: [], chatId: CHAT_ID };
  const entries = buildRowSkeleton(input, () => "", null);
  const host = {
    entries,
    rows: projectTranscriptRows(input),
    lookup: buildTranscriptRecordLookup(messages, []),
  };
  return {
    host,
    entries,
    chunk: (epoch: number, fromOrdinal: number, toOrdinal: number) =>
      hostSkeleton(host, epoch, { fromOrdinal, toOrdinal }),
    frame(epoch: number, from: number, indexRevision: number | null) {
      const base = snapshot({
        rowCount: entries.length,
        tailFromOrdinal: from,
        tailMessages: messages.slice(from),
      });
      return focusedFrame({
        ...base,
        snapshot: {
          ...base.snapshot,
          transcriptEpoch: epoch,
          indexRevision,
          runStatus: activeTurnId ? "running" : "idle",
          activeTurn: activeTurnId ? runningActiveTurn() : null,
          tail: {
            ...base.snapshot.tail,
            rowIds: entries.slice(from).map((entry) => entry.rowId),
          },
        },
      });
    },
  };
}

function reader(opened: ReadonlySet<string>) {
  const project = createActivityProjection();
  return (state: ChatSessionState) => {
    const window = state.transcriptWindow;
    const owner = window.screenScope;
    if (!owner) throw new Error("Missing transcript screen");
    const input = renderedInput(
      state.messages.map((message) => messageSchema.parse(message)),
      state,
    );
    const messages = renderHook(() =>
      useRenderedMessages(
        {
          ...input,
          pendingUserMessages: state.pendingUserMessages,
          liveAssistantMessage: state.liveAssistantMessage,
          pendingApprovals: state.pendingApprovals,
          pendingRequests: state.pendingRequests,
          pendingInterviews: state.pendingInterviews,
        },
        DISPLAY,
      ),
    ).result.current;
    const rendered = projectActivityTranscript({
      messages,
      judgingApprovalIds: new Set(),
      exchangePeers: NO_EXCHANGE_PEERS,
    });
    const { rows } = project({
      rows: transcriptListRows({
        window,
        rendered,
        projected: messages,
        splitLongTurns: true,
        oldHistory: null,
      }),
      skeleton: window.skeleton,
      carried: window.carriedSkeleton,
      awaitingIndex: !window.skeletonComplete,
      turnEvents: outsideTurnEvents(messages),
      opened,
    });
    const held = heldPresentation({ owner, identity, window, rows, rendered });
    const drawn = held?.rows ?? rows;
    const first = drawn.findIndex(
      (row) => row.kind === "hydrated" && row.activity,
    );
    if (!held && window.skeletonComplete && !window.invalidated) {
      rememberDrawnScreen({
        owner,
        identity,
        rows,
        first,
        last: rows.length - 1,
        epoch: window.epoch,
        stream: window.screenStream,
        rowCount: window.rowCount,
        atEnd: true,
      });
    }
    expect(first).toBeGreaterThanOrEqual(0);
    return drawn
      .slice(first)
      .map((row) =>
        row.kind === "hydrated" && row.activity?.content.kind === "head"
          ? { key: row.key, count: row.activity.line.count }
          : row.key,
      );
  };
}

it("keeps six closed lines and the new seventh at every Support turn frame", () => {
  const session = fakeStreams(true, CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR);
  const handle = createChatSessionStore({
    ...storeOptions(session),
    transcriptViews: {
      opensIn: "focused",
      streamClientFactory: session.factory,
    },
  });
  const stream = streamAt(session, 0);
  const cb = stream.callbacks;
  const read = reader(new Set());
  const picture = () => read(handle.store.getState());
  const prior = Array.from({ length: 602 }, (_, i) =>
    i < 335 || [336, 425, 470, 515, 560, 601].includes(i)
      ? ownerRow("owner-" + i, i)
      : outsideRow(priya("outside-" + i, i)),
  );
  const event = outsideRow({ ...priya("new-prompt", 602), ended: false });
  const first = history(prior, null);
  const active = runningActiveTurn();
  const reply = turn(active.turnId, 603, [words("work", 603, event.messageId)]);
  const live = history([...prior, event, reply], active.turnId);
  // A changed body makes the reader hold the last fully drawn screen
  // until the replacement can vouch for all its seats.
  const replaced = [...prior, event, reply];
  replaced[470] = { ...ownerRow("edited", 470), messageId: "owner-470" };
  const replacement = history(replaced, active.turnId);
  try {
    connect(stream);
    cb.onWindowedSnapshot(first.frame(1, 335, null));
    cb.onSkeletonChunk(first.chunk(1, 0, 602));
    const previous = picture();
    expect(previous).toHaveLength(12);
    cb.onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      message: event,
    });
    const expected = picture();
    expect(expected.slice(0, -1)).toEqual(previous);
    const newest = expected.at(-1);
    if (typeof newest !== "object") throw new Error("Missing activity line");
    expect(newest.key).toContain("outside-activity:");
    expect(newest.count).toBe(1);
    const check = (frame: string) => expect(picture(), frame).toEqual(expected);
    const requested = (ordinal: number) => {
      const release = handle.store.getState().holdTranscriptOrdinal(ordinal);
      const request = stream.ranges.at(-1);
      if (!request || request.fromOrdinal !== ordinal)
        throw new Error("Missing request for " + ordinal);
      return () => {
        cb.onRange(hostAnswer(replacement.host, request, request.epoch));
        release();
        check("range " + ordinal);
      };
    };
    cb.onWindowedSnapshot(live.frame(1, 334, 0));
    check("append snapshot");
    const answer218 = requested(218);
    cb.onIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: 604,
        indexRevision: 1,
        changes: [{ type: "appended", entries: live.entries.slice(602) }],
      }),
    );
    check("append");
    cb.onWindowedSnapshot(replacement.frame(2, 337, null));
    check("shorter tail");
    cb.onIndexChanged(
      indexChanged({
        epoch: 2,
        rowCount: 604,
        indexRevision: 2,
        changes: [{ type: "reindexed" }],
      }),
    );
    check("reindexed");
    answer218();
    cb.onWindowedSnapshot(replacement.frame(2, 334, null));
    check("rebuilding");
    cb.onAccumulatedChanges({
      kind: "accumulatedChanges",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: {
        epoch: 2,
        fromIndex: 0,
        generation: 1,
        summaries: [],
        isFinal: true,
      },
    });
    check("changes");
    cb.onSkeletonChunk(replacement.chunk(2, 0, 512));
    check("prefix");
    const answer220 = requested(220);
    cb.onSkeletonChunk(replacement.chunk(2, 512, 604));
    check("suffix");
    cb.onWindowedSnapshot(replacement.frame(2, 604, 2));
    check("empty tail");
    cb.onIndexChanged(
      indexChanged({
        epoch: 2,
        rowCount: 604,
        indexRevision: 3,
        changes: [
          {
            type: "updated",
            entries: [602, 603].map((ordinal) => ({
              ordinal,
              entry: replacement.entries[ordinal],
            })),
          },
        ],
      }),
    );
    check("event and work indexed");
    answer220();
    requested(305)();
    for (const delta of [
      {
        type: "turn.started",
        turnId: active.turnId,
        blockId: active.turnId,
        timestamp: 604,
      },
      { type: "text.delta", blockId: "work", delta: " now", timestamp: 605 },
      {
        type: "turn.completed",
        turnId: active.turnId,
        blockId: active.turnId,
        timestamp: 606,
      },
    ] satisfies Parameters<typeof cb.onBlockDelta>[0]["event"][]) {
      cb.onBlockDelta({
        kind: "blockDelta",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hasBinaryPayload: false,
        event: delta,
      });
      check(delta.type);
    }
    cb.onTurnStateChanged({
      kind: "turnStateChanged",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hasBinaryPayload: false,
      activeTurn: null,
      runStatus: "idle",
    });
    check("idle");
    cb.onConnectionStatus("reconnecting", null, null, null);
    check("reconnecting");
    connect(stream);
    check("connected");
    const ended = history(replaced, null);
    cb.onWindowedSnapshot(ended.frame(3, 337, null));
    check("reconnected tail");
    cb.onSkeletonChunk(ended.chunk(3, 0, 512));
    check("reconnected prefix");
    cb.onSkeletonChunk(ended.chunk(3, 512, 604));
    check("reconnected suffix");
  } finally {
    handle.dispose();
  }
});

it.each([
  "index",
  "body",
  "disconnect",
  "error",
  "invalidated",
  "success",
  "trickle",
  "rebuild",
  "repeated complete",
  "late index",
])("limits replacement waits while connected (%s)", (missing) => {
  vi.useFakeTimers();
  const session = fakeStreams(true, CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR);
  const handle = createChatSessionStore({
    ...storeOptions(session),
    transcriptViews: {
      opensIn: "focused",
      streamClientFactory: session.factory,
    },
  });
  const stream = streamAt(session, 0);
  const cb = stream.callbacks;
  const read = reader(new Set());
  const prior = [outsideRow(priya("arrival", 1)), ownerRow("owner", 2)];
  const first = history(prior, null);
  const records = [
    ...prior,
    ...Array.from({ length: 38 }, (_, i) => ownerRow("end-" + i, i + 3)),
  ];
  const next = history(records, null);
  const state = handle.store.getState;
  function picture() {
    const window = state().transcriptWindow;
    const owner = window.screenScope;
    if (!owner) throw new Error("No scope");
    const rows = transcriptListRows({
      window,
      rendered: [],
      oldHistory: null,
      splitLongTurns: true,
    });
    return heldPresentation({ owner, identity, window, rows, rendered: [] });
  }
  function checkVisibleRead() {
    cb.onSkeletonChunk(next.chunk(2, 0, missing === "index" ? 10 : 40));
    expect(picture()).not.toBeNull();
    if (missing === "index") {
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS * 2 - 1);
      expect(picture()).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(picture()).toBeNull();
      return;
    }
    state().reportVisibleTranscriptRange({ fromOrdinal: 6, toOrdinal: 8 });
    const asks = stream.ranges.length;
    expect(asks).toBeGreaterThan(0);
    vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
    expect(stream.ranges.length).toBeGreaterThan(asks);
    expect(picture()).not.toBeNull();
    if (missing === "success") {
      const retry = stream.ranges.at(-1);
      if (!retry) throw new Error("No retry");
      cb.onRange(hostAnswer(next.host, retry, 2));
      const renewed = state().transcriptWindow;
      const owner = renewed.screenScope;
      if (!owner) throw new Error("Missing renewed screen");
      const screen = screenFor(owner, identity);
      if (!screen) throw new Error("Missing picture");
      rememberDrawnScreen({
        owner,
        identity,
        rows: screen.rows,
        first: 0,
        last: screen.rows.length - 1,
        epoch: renewed.epoch,
        atEnd: true,
        stream: renewed.screenStream,
        rowCount: renewed.rowCount,
      });
      cb.onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        }),
      );
      const changed = [...records];
      changed[6] = ownerRow("replacement-a", 9);
      changed[7] = ownerRow("replacement-b", 10);
      const revised = history(changed, null);
      cb.onWindowedSnapshot(revised.frame(2, 39, null));
      cb.onSkeletonChunk(revised.chunk(2, 0, 40));
      state().reportVisibleTranscriptRange({ fromOrdinal: 6, toOrdinal: 8 });
      expect(stream.ranges.at(-1)?.fromOrdinal).toBe(6);
    }
    if (missing === "disconnect" || missing === "error") {
      cb.onConnectionStatus(
        missing === "disconnect" ? "reconnecting" : "closed",
        null,
        null,
        null,
      );
      expect(picture()).toBeNull();
      return;
    }
    vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
    expect(picture() === null).toBe(missing === "body");
  }
  try {
    connect(stream);
    cb.onWindowedSnapshot(first.frame(1, 0, null));
    cb.onSkeletonChunk(first.chunk(1, 0, 2));
    expect(read(state())).toHaveLength(2);
    if (missing === "invalidated") {
      for (const indexRevision of [1, 2]) {
        cb.onIndexChanged(
          indexChanged({
            epoch: 1,
            rowCount: 2,
            indexRevision,
            changes: [{ type: "reindexed" }],
          }),
        );
        expect(state().transcriptWindow.invalidated).toBe(true);
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
        expect(picture()).not.toBeNull();
        if (indexRevision === 1) {
          cb.onWindowedSnapshot(first.frame(1, 0, null));
          cb.onSkeletonChunk(first.chunk(1, 0, 2));
          expect(read(state())).toHaveLength(2);
        }
      }
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(picture()).toBeNull();
      return;
    }
    cb.onWindowedSnapshot(next.frame(2, 39, null));
    if (missing === "repeated complete" || missing === "late index") {
      for (let i = 0; i < 3; i++) {
        if (missing === "repeated complete") {
          cb.onWindowedSnapshot(next.frame(2, 39, null));
          cb.onSkeletonChunk(next.chunk(2, 0, 40));
        } else if (i === 0) cb.onSkeletonChunk(next.chunk(2, 0, 10));
        else if (i === 2) cb.onSkeletonChunk(next.chunk(2, 10, 40));
        const held = picture();
        if (!held) throw new Error("Released before the deadline");
        state().reportVisibleTranscriptRange(held.demand);
        vi.advanceTimersByTime(20_000);
      }
      expect(picture()).toBeNull();
      return;
    }
    if (missing === "trickle" || missing === "rebuild") {
      const step = HYDRATION_REQUEST_TIMEOUT_MS / 3;
      for (let i = 0; i < 6; i++) {
        expect(picture()).not.toBeNull();
        if (missing === "trickle") cb.onSkeletonChunk(next.chunk(2, i, i + 1));
        else cb.onWindowedSnapshot(next.frame(2, 39, null));
        vi.advanceTimersByTime(step);
      }
      expect(picture()).toBeNull();
      return;
    }
    checkVisibleRead();
  } finally {
    handle.dispose();
    vi.useRealTimers();
  }
});

function requestFrames(request: string) {
  const common = { blockId: "Q2", timestamp: 20 };
  const deltas: RuntimeEvent[] = [];
  if (request.endsWith("interview")) {
    deltas.push({
      ...common,
      type: "interview.requested",
      toolName: "AskUserQuestion",
      questions: [
        {
          question: "Which database?",
          questionId: null,
          header: null,
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
    });
    return {
      deltas,
      pending: { pendingInterviews: [{ blockId: "Q2", requestedAt: 20 }] },
    };
  }
  const card: ChatApprovalState = {
    kind: "tool",
    approvalId: "Q2",
    toolName: "Bash",
    description: "Use Bash?",
    input: null,
    planId: null,
    actions: [],
    requestedAt: 20,
    reason: null,
    reviewing: null,
  };
  deltas.push({
    ...common,
    type: "approval.requested",
    toolName: card.toolName,
    description: card.description,
  });
  if (request === "approval")
    return { deltas, pending: { pendingApprovals: [card] } };
  const permission = permissionRequest("permission-id", { blockId: "Q2" });
  permission.payload.approval = { kind: "tool", card };
  deltas.push({
    ...common,
    type: "request.stamped",
    blockType: "approval",
    request: stampOf(permission.id, null, null),
  });
  return {
    deltas,
    pending: {
      pendingRequests: [permission],
      pendingApprovals: request === "live approval" ? [card] : [],
    },
  };
}

const starters = [
  agentRow("agent-msg-post-reminder-R1", 10),
  ownerRow("owner", 10),
];
const arrivals = [
  outsideRow({ ...priya("E3", 30), ended: false }),
  requestRow({
    ...alert("U3", 30, null),
    bindingId: "00000000-0000-4000-8000-000000000001",
  }),
];
const requests = [
  "approval",
  "permission",
  "interview",
  "live approval",
  "live interview",
];
const cases = starters.flatMap((starter) =>
  arrivals.flatMap((incoming) =>
    requests.flatMap((request) =>
      [false, true].map((open) => ({ starter, incoming, request, open })),
    ),
  ),
);
it.each(cases)(
  "holds the $request boundary from acceptance ($starter.messageId, $incoming.messageId, open=$open)",
  ({ starter, incoming, request, open }) => {
    const session = fakeStreams(true, CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR);
    const handle = createChatSessionStore({
      ...storeOptions(session),
      transcriptViews: {
        opensIn: "focused",
        streamClientFactory: session.factory,
      },
    });
    const stream = streamAt(session, 0);
    const cb = stream.callbacks;
    const opened = new Set<string>();
    const read = reader(opened);
    const ids = {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hasBinaryPayload: false,
    } as const;

    const initial = [ownerRow("base", 1), outsideRow(priya("old", 2)), starter];
    const started = event("turn.started", "R1", starter.messageId, 11);
    const { deltas, pending } = requestFrames(request);
    const row = turn(
      "R1",
      11,
      deltas.reduce<ContentBlock[]>(
        (blocks, delta) => accumulateEvent(blocks, delta),
        [],
      ),
    );
    const historyOf = (messages: Message[], epoch: number) => {
      const input = {
        messages,
        activeTurnId: "R1",
        events: [started],
        chatId: CHAT_ID,
      };
      const rows = projectTranscriptRows(input);
      const { classes } = focusedRowClasses(rows, messages, input.events, null);
      const entries = buildRowSkeleton(input, () => "", null)
        .map((entry, i) => ({ ...entry, focusedClass: classes[i] }))
        .filter((e) => e.focusedClass !== "none");
      const base = snapshot({
        rowCount: entries.length,
        tailFromOrdinal: 0,
        tailMessages:
          entries.some((e) => e.rowId === "assistant:R1") || epoch !== 1
            ? messages
            : initial,
      });
      cb.onWindowedSnapshot(
        focusedFrame({
          ...base,
          snapshot: {
            ...base.snapshot,
            transcriptEpoch: epoch,
            runStatus: "running",
            activeTurn: {
              ...runningActiveTurn(),
              turnId: "R1",
              userMessageId: starter.messageId,
              startedAt: 11,
            },
            ...(epoch === 1 || epoch === 2 ? pending : {}),
            tail: {
              ...base.snapshot.tail,
              events: input.events,
              rowIds: entries.map((e) => e.rowId),
            },
          },
        }),
      );
      return () =>
        cb.onSkeletonChunk(
          hostSkeleton(
            {
              entries,
              rows,
              lookup: buildTranscriptRecordLookup(messages, input.events),
            },
            epoch,
            { fromOrdinal: 0, toOrdinal: entries.length },
          ),
        );
    };
    const picture = () =>
      read(handle.store.getState()).filter(
        (r) =>
          typeof r !== "string" || r.startsWith("assistant:") || r === "owner",
      );
    try {
      connect(stream);
      if (request.startsWith("live")) {
        historyOf(initial, 0)();
        for (const delta of deltas)
          cb.onBlockDelta({ ...ids, kind: "blockDelta", event: delta });
        for (const approval of pending.pendingApprovals ?? [])
          cb.onApprovalRequested({
            ...ids,
            kind: "approvalRequested",
            approval,
          });
        for (const openedRequest of pending.pendingRequests ?? [])
          cb.onRequestFrame({
            ...ids,
            kind: "requestOpened",
            request: openedRequest,
          });
        if (request === "live interview")
          cb.onInterviewRequested({
            ...ids,
            kind: "interviewRequested",
            blockId: "Q2",
            requestedAt: 20,
          });
      }
      historyOf([...initial, row], 1)();
      const before = picture();
      const old = before[0];
      if (open && typeof old !== "string") opened.add(old.key);
      picture();
      cb.onMessageAccepted({
        ...ids,
        kind: "messageAccepted",
        message: incoming,
      });
      const accepted = picture();
      const local = pendingLocalSend(
        { messageId: "unsent", timestamp: 300, text: "New" },
        false,
      );
      const state = handle.store.getState();
      const beforeSend = read(state);
      expect(read({ ...state, pendingUserMessages: [local] })).toEqual([
        ...beforeSend,
        local.messageId,
      ]);
      const continued = {
        ...turn("R1", 11, [steer(incoming.messageId, 30)]),
        messageId: "continued-E3",
        timestamp: 30,
      };
      const publish = historyOf([...initial, row, incoming, continued], 2);
      const snapshotRows = picture();
      publish();
      const indexed = picture();
      const first: unknown = expect.objectContaining({ count: 1 });
      const prefix = starter.messageId === "owner" ? [first, "owner"] : [first];
      expect(before).toEqual(prefix);
      for (const rows of [accepted, snapshotRows, indexed]) {
        expect(rows).toEqual([
          ...prefix,
          expect.stringContaining("assistant:R1"),
          first,
        ]);
        expect(rows.at(-1)).toEqual(accepted.at(-1));
      }
      const resolved: RuntimeEvent = request.endsWith("interview")
        ? {
            type: "interview.resolved",
            blockId: "Q2",
            timestamp: 40,
            answers: [
              {
                questionId: null,
                question: "Which database?",
                values: ["SQLite"],
                notes: null,
                selection: null,
              },
            ],
          }
        : {
            type: "approval.resolved",
            blockId: "Q2",
            timestamp: 40,
            decision: { approved: true },
          };
      const answered = {
        ...row,
        blocks: accumulateEvent(row.blocks, resolved),
        blocksVersion: 2,
        timestamp: 40,
      };
      historyOf([...initial, answered, incoming, continued], 3)();
      expect(picture()).toEqual(indexed);
    } finally {
      handle.dispose();
    }
  },
);
