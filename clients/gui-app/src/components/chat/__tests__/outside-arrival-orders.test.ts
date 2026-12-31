import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { unsentMessageRow } from "@/hooks/chats/use-unsent-messages";
import {
  CONTENT,
  SETTINGS,
  queuedPrompt,
} from "@/stores/chats/__tests__/reaction-store-harness";
import { splitWaitingPersonSends } from "../chat-queue-utils";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  Message,
  ChatEvent,
} from "@traycer/protocol/persistence/epic/schemas";
import {
  agentRow,
  ownerRow,
  outsideRow,
  priya,
  issueRow,
  turn,
  words,
  reply,
  call,
  type ContentBlock,
  type UserRow,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  event,
  steer,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import {
  DISPLAY,
  renderedInput,
} from "@/components/courier/__tests__/courier-send-fixtures";
import {
  createChatSessionStore,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  type RenderedMessagesInput,
  useRenderedMessages,
} from "@/stores/chats/rendered-messages";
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
  runningActiveTurn,
  snapshot,
} from "@/stores/chats/__tests__/held-records-host-fixture";
import type { ChatTimelineProps } from "../chat-timeline";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
} from "./chat-messages-old-history-helpers";

// Observe the exact list ChatMessages hands the virtualizer. No layout or
// scrolling is needed to check the order of the entire transcript.
const drawn = vi.hoisted((): { rows: ChatTimelineProps["rows"] } => ({
  rows: [],
}));
vi.mock("../chat-timeline", async (original) => ({
  ...(await original<typeof import("../chat-timeline")>()),
  ChatTimeline: ({ rows }: ChatTimelineProps) => {
    drawn.rows = rows;
    return null;
  },
}));
vi.mock("@/stores/epics/canvas/tile-instance-liveness", () => ({
  isEpicCanvasTileInstanceLive: () => true,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
beforeEach(() => installOldHistoryEnvironment());
afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

interface VisibleRow {
  readonly key: string;
  readonly count: number;
  readonly dismissed: boolean | undefined;
}
type LocalRows = Partial<
  Pick<
    RenderedMessagesInput,
    "pendingUserMessages" | "waitingPersonSends" | "queueItems"
  >
>;

function screenReader() {
  const input = renderHook(
    (data: RenderedMessagesInput) => useRenderedMessages(data, DISPLAY),
    {
      initialProps: renderedInput([]),
    },
  );
  const view = mount(scene(null, []));
  return (state: ChatSessionState, local: LocalRows) => {
    input.rerender({
      ...renderedInput([]),
      messages: state.messages,
      events: state.events,
      activeTurn: state.activeTurn,
      runStatus: state.runStatus,
      liveAssistantMessage: state.liveAssistantMessage,
      pendingApprovals: state.pendingApprovals,
      pendingRequests: state.pendingRequests,
      pendingInterviews: state.pendingInterviews,
      ...local,
    });
    view.update({
      messages: input.result.current,
      transcriptWindow: state.transcriptWindow,
    });
    return drawn.rows.flatMap<VisibleRow>((row) => {
      if (row.kind !== "hydrated") return [];
      if (row.activity)
        return [
          {
            key: row.activity.line.id,
            count: row.activity.line.count,
            dismissed: undefined,
          },
        ];
      // A steer splits the previous assistant row, keeping its first body.
      const proposal = row.model.segments.find(
        (s) => s.kind === "tool" && s.connectorProposal,
      );
      return [
        {
          key: row.key.replace(/:part:0$/, ""),
          count: 0,
          dismissed:
            proposal?.kind === "tool"
              ? proposal.connectorProposal?.dismissed
              : undefined,
        },
      ];
    });
  };
}

function session(): Session {
  const streams = fakeStreams(true, CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR);
  const handle = createChatSessionStore({
    ...storeOptions(streams),
    transcriptViews: {
      opensIn: "focused",
      streamClientFactory: streams.factory,
    },
  });
  const stream = streamAt(streams, 0);
  connect(stream);
  return {
    cb: stream.callbacks,
    state: handle.store.getState,
    dispose: handle.dispose,
  };
}

interface Session {
  readonly cb: ChatStreamCallbacks;
  readonly state: () => ChatSessionState;
  readonly dispose: () => void;
}
interface History {
  messages: Message[];
  events: ChatEvent[];
  active: string | null;
  pending: ChatApprovalState[];
}

// Use the same Focused publication as the host. In particular the open
// approval can be absent from both the index and the body of the tail.
function publish(chat: Session, h: History, epoch: number) {
  const input = {
    messages: h.messages,
    events: h.events,
    activeTurnId: h.active,
    chatId: CHAT_ID,
  };
  const raw = projectTranscriptRows(input);
  const { classes } = focusedRowClasses(raw, h.messages, h.events, null);
  const rows = raw.filter((_, i) => classes[i] !== "none");
  const entries = buildRowSkeleton(input, () => "", null)
    .map((entry, i) => ({ ...entry, focusedClass: classes[i] }))
    .filter((entry) => entry.focusedClass !== "none");
  const lookup = buildTranscriptRecordLookup(h.messages, h.events);
  const tail = sliceTranscriptRange(
    rows,
    lookup,
    { fromOrdinal: 0, toOrdinal: rows.length, maxBytes: 100000 },
    null,
  );
  const base = snapshot({
    rowCount: rows.length,
    tailFromOrdinal: 0,
    tailMessages: tail.messages,
  });
  const start = h.events.find(
    (e) => e.turnId === h.active && e.type === "turn.started",
  );
  chat.cb.onWindowedSnapshot(
    focusedFrame({
      ...base,
      snapshot: {
        ...base.snapshot,
        transcriptEpoch: epoch,
        runStatus: h.active ? "running" : "idle",
        pendingApprovals: [...h.pending],
        pendingInterviews: h.messages.flatMap((m) =>
          m.role === "assistant" && m.turnId === h.active
            ? m.blocks.flatMap((b) =>
                b.type === "interview" && b.status === "streaming"
                  ? [{ blockId: b.blockId, requestedAt: b.timestamp }]
                  : [],
              )
            : [],
        ),
        activeTurn: h.active
          ? {
              ...runningActiveTurn(),
              turnId: h.active,
              sameTurnSteeringSupported: true,
              userMessageId: start?.messageId ?? null,
              startedAt: start?.timestamp ?? 1,
            }
          : null,
        tail: {
          ...base.snapshot.tail,
          rowIds: entries.map((e) => e.rowId),
          events: [...tail.events],
          rowContext: tail.rowContext,
        },
      },
    }),
  );
  return (fromOrdinal: number, toOrdinal: number | null) =>
    chat.cb.onSkeletonChunk(
      hostSkeleton({ entries, rows, lookup }, epoch, {
        fromOrdinal,
        toOrdinal: toOrdinal ?? rows.length,
      }),
    );
}

function startTurn(h: History, id: string, at: number, starter: string) {
  if (h.active) finish(h, at - 1);
  h.active = id;
  h.events.push(event("turn.started", id, starter, at));
  h.messages.push(turn(id, at, []));
}

function finish(h: History, at: number) {
  if (h.active) h.events.push(event("turn.completed", h.active, null, at));
  h.active = null;
  h.pending = [];
}

function incoming(code: string, id: string, at: number): UserRow | null {
  switch (code) {
    case "P":
      return ownerRow(id, at);
    case "E":
      return outsideRow({ ...priya(id, at), ended: false });
    case "U":
      return issueRow(id, at, id);
    case "R":
      return agentRow("agent-msg-post-reminder-" + id, at);
    default:
      return null;
  }
}

function addMessage(h: History, m: UserRow, code: string, id: string) {
  const last = h.messages.at(-1);
  if (h.active && last?.role === "assistant" && code !== "R") {
    if (!last.blocks.length) h.messages.pop();
    h.messages.push(m, {
      ...turn(h.active, last.startedAt ?? last.timestamp, [
        steer(m.messageId, m.timestamp),
      ]),
      messageId: "continued-" + id,
      timestamp: m.timestamp,
    });
    return;
  }
  h.messages.push(m);
  if (code === "P" || code === "R")
    startTurn(h, "turn-" + id, m.timestamp + 1, m.messageId);
}

function blockFor(
  h: History,
  code: string,
  id: string,
  at: number,
): ContentBlock {
  if (code === "t") return words(id, at, null);
  if (code === "T") return reply(id, at, null);
  h.pending.push({
    kind: "tool",
    approvalId: id,
    toolName: "Bash",
    description: "Run Bash",
    input: null,
    planId: null,
    actions: [],
    requestedAt: at,
    reason: null,
    reviewing: null,
  });
  return {
    type: "approval",
    blockId: id,
    status: "streaming",
    timestamp: at,
    toolName: "Bash",
    description: null,
    inputSummary: null,
    inputDetail: null,
    decision: null,
    request: null,
  };
}

function proposal(dismissed: boolean, version: number): Message {
  return {
    ...turn("proposal", 4, [
      {
        ...call("choose", 5),
        toolName: "traycer_propose_connector",
        connectorProposal: {
          catalogueId: "github",
          reason: "Read issues",
          dismissed,
        },
      },
    ]),
    blocksVersion: version,
  };
}

function change(h: History, code: string, id: string, at: number) {
  if (code === "X") return finish(h, at);
  if (code === "D") {
    h.messages = h.messages.map((m) =>
      m.messageId === "proposal" ? proposal(false, at) : m,
    );
    return;
  }
  // An autonomous turn has a host-generated starter ID with no user row.
  // In QE and QU, Focused also omits the approval-only body before acceptance.
  if (!h.active) startTurn(h, id, at, "autonomous-" + id);
  const last = h.messages.at(-1);
  if (last?.role !== "assistant") throw new Error("Missing active turn");
  h.messages[h.messages.length - 1] = {
    ...last,
    blocks: [...last.blocks, blockFor(h, code, id, at)],
    blocksVersion: last.blocks.length + 1,
    timestamp: at,
  };
}

type Picture = readonly VisibleRow[];
function replay(
  order: string,
  read: (state: ChatSessionState, local: LocalRows) => Picture,
) {
  const h: History = {
    messages: [ownerRow("base", 1)],
    events: [],
    active: null,
    pending: [],
  };
  if (order.includes("D")) {
    h.messages.push(outsideRow(priya("ask", 3)), proposal(true, 1));
    h.events.push(
      event("turn.started", "proposal", "ask", 4),
      event("turn.completed", "proposal", null, 6),
    );
  }
  h.messages.push(outsideRow(priya("old", 7)));
  const chat = session();
  const trace: Picture[] = [];
  const draw = () => trace.push(read(chat.state(), {}));
  let epoch = 1;
  const deliver = () => {
    const send = publish(chat, h, ++epoch);
    draw();
    send(0, 1);
    draw();
    send(1, null);
    draw();
  };
  try {
    publish(chat, h, 1)(0, null);
    draw();
    for (const [i, code] of Array.from(order).entries()) {
      const at = (i + 1) * 10;
      const id = code + (i + 1);
      // A second reopen needs another dismissal. An end needs a running turn.
      if (code === "D" && i === 1 && order[0] === "D") {
        h.messages = h.messages.map((m) =>
          m.messageId === "proposal" ? proposal(true, at - 1) : m,
        );
        deliver();
      }
      if (code === "X" && !h.active) {
        startTurn(h, "finishing-" + id, at - 1, "autonomous-" + id);
        deliver();
      }
      if (code === "R" && h.active) {
        finish(h, at - 1);
        deliver();
      }
      const message = incoming(code, id, at);
      if (message) {
        chat.cb.onMessageAccepted({
          kind: "messageAccepted",
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hasBinaryPayload: false,
          message,
        });
        draw();
        addMessage(h, message, code, id);
      } else change(h, code, id, at);
      deliver();
    }
  } finally {
    chat.dispose();
  }
  const fresh = session();
  try {
    publish(fresh, h, 1)(0, null);
    return { trace, final: read(fresh.state(), {}) };
  } finally {
    fresh.dispose();
  }
}

// P person, E placed event, U unplaced event, R reminder, Q approval,
// t quiet text, T reply, X finish, D reopen a dismissed request.
const alphabet = Array.from("PEURQtTXD");
const pairs = alphabet.flatMap((a) => alphabet.map((b) => a + b));
const steers = ["RQE", "RQU", "PQE", "PQU"];
it("keeps accepted rows in order across snapshots and split indexes", () => {
  const read = screenReader();
  for (const order of [...pairs, ...steers]) {
    const { trace, final } = replay(order, read);
    const keys = final.map((row) => row.key);
    const counts = new Map<string, number>();
    for (const [frame, rows] of trace.entries()) {
      const where = order + " frame " + frame;
      const current = rows.map((row) => row.key);
      expect(current, where).toEqual(
        keys.filter((key) => current.includes(key)),
      );
      for (const [key, count] of counts) {
        expect(
          rows.find((row) => row.key === key)?.count,
          where + " " + key,
        ).toBeGreaterThanOrEqual(count);
      }
      for (const row of rows) counts.set(row.key, row.count);
    }
    expect(trace.at(-1), order).toEqual(final);
    if (order.includes("D")) {
      expect(
        trace[0]?.find((row) => row.key === "assistant:proposal")?.dismissed,
        order,
      ).toBe(true);
      expect(
        final.find((row) => row.key === "assistant:proposal")?.dismissed,
        order,
      ).toBe(false);
    }
    // A submitted steer can be acknowledged after the approval opens.
    // Check acceptance, snapshot, first index slice, and the completed index.
    if (steers.includes(order) || order === "QE" || order === "QU") {
      const expected = order.startsWith("P")
        ? ["base", 1, "P1", "assistant:turn-P1", 1]
        : [
            "base",
            1,
            order.startsWith("R") ? "assistant:turn-R1" : "assistant:Q1",
            1,
          ];
      for (const rows of trace.slice(-4)) {
        expect(
          rows.map((row) => row.count || row.key),
          order,
        ).toEqual(expected);
      }
    }
  }
});

const localKinds = [
  "none",
  "sending",
  "failed",
  "retry",
  "held",
  "queued",
] as const;
type LocalKind = (typeof localKinds)[number];

function localRows(kind: LocalKind): LocalRows {
  if (kind === "none") return {};
  const messageId = "local";
  const userId = "owner-1";
  if (kind === "queued") {
    const item = queuedPrompt({
      messageId,
      userId,
      content: CONTENT,
      status: "pending",
    });
    const { waiting } = splitWaitingPersonSends(
      { status: "running", items: [item] },
      true,
    );
    return { queueItems: [item], waitingPersonSends: waiting };
  }
  const kept = unsentMessageRow({
    messageId,
    userId,
    hostId: "host-viewport",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    content: CONTENT,
    restoreContent: CONTENT,
    browserAnnotations: [],
    sender: { type: "user", userId },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    deliveryPolicy: "auto",
    worktreeIntent: null,
    sentAt: 300,
    reason: kind === "failed" ? "Send refused" : null,
  });
  if (kind === "held" || kind === "failed")
    return { pendingUserMessages: [kept] };
  return {
    pendingUserMessages: [
      {
        ...kept,
        clientActionId: kind + "-action",
        restore: { content: CONTENT, browserAnnotations: [] },
      },
    ],
  };
}

function openGate(order: string, question: boolean): History {
  const h: History = {
    messages: [ownerRow("base", 1), outsideRow(priya("old", 7))],
    events: [],
    active: null,
    pending: [],
  };
  const starter = order.startsWith("P")
    ? ownerRow("P1", 10)
    : agentRow("agent-msg-post-reminder-R1", 10);
  h.messages.push(starter);
  startTurn(h, "gate", 11, starter.messageId);
  if (question) {
    const blocks = accumulateEvent([], {
      type: "interview.requested",
      blockId: "Q2",
      timestamp: 20,
      toolName: "AskUserQuestion",
      questions: [
        {
          questionId: null,
          question: "Which database?",
          header: null,
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
    });
    h.messages[h.messages.length - 1] = turn("gate", 11, blocks);
  } else change(h, "Q", "Q2", 20);
  return h;
}

// Only the external steer has been acknowledged. A local row may already
// follow it in display order, or appear before the marker snapshot arrives. A
// queued send is a row of the queue panel, so it adds none here.
it("keeps open questions and approvals when another send follows a late event", () => {
  const read = screenReader();
  function verify(
    order: string,
    question: boolean,
    kind: LocalKind,
    before: boolean,
  ) {
    const context = [
      order,
      question ? "question" : "approval",
      kind,
      before ? "before" : "after",
    ].join(" ");
    const h = openGate(order, question);
    const chat = session();
    const local = localRows(kind);
    const expected = order.startsWith("P")
      ? ["base", 1, "P1", "assistant:gate", 1]
      : ["base", 1, "assistant:gate", 1];
    const check = (rows: Picture, withLocal: boolean) => {
      expect(
        rows.map((r) => r.count || r.key),
        context,
      ).toEqual(
        withLocal && kind !== "none" && kind !== "queued"
          ? [...expected, "local"]
          : expected,
      );
    };
    try {
      publish(chat, h, 1)(0, null);
      if (kind === "held") {
        chat.cb.onConnectionStatus("reconnecting", null, null, null);
        chat.cb.onConnectionStatus("open", null, null, null);
        publish(chat, h, 2)(0, null);
      }
      read(chat.state(), before ? local : {});
      const message = order.endsWith("E")
        ? outsideRow({ ...priya("E3", 30), ended: false })
        : issueRow("U3", 30, "U3");
      chat.cb.onMessageAccepted({
        kind: "messageAccepted",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hasBinaryPayload: false,
        message,
      });
      if (!before) check(read(chat.state(), {}), false);
      check(read(chat.state(), local), true);
      addMessage(h, message, "E", "third");
      const send = publish(chat, h, 3);
      check(read(chat.state(), local), true);
      send(0, null);
      check(read(chat.state(), local), true);
    } finally {
      chat.dispose();
    }
  }

  for (const order of steers)
    for (const question of [false, true])
      for (const kind of localKinds)
        for (const before of [true, false])
          verify(order, question, kind, before);
});
