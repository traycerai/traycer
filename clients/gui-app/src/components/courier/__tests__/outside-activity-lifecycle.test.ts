import { detailedMessageRow } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { renderHook } from "@testing-library/react";
import { useMemo } from "react";
import { describe, expect, it } from "vitest";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  TRANSCRIPT_TAIL_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { WorkerSkillChangesByTurn } from "@/components/chat/worker-skill-changes";
import {
  courierRowView,
  useChatDrawing,
} from "@/components/chat/use-chat-drawing";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import type { SavedChatTabScrollState } from "@/stores/chats/chat-tab-state-cache";
import { outsideActivityView } from "@/stores/chats/outside-activity-view";
import {
  useRenderedMessages,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import {
  transcriptListRows,
  transcriptRowsForView,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  applySkeletonChunk,
  applyWindowedSnapshot,
  hydratedRecords,
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { runningActiveTurn } from "@/stores/chats/__tests__/held-records-host-fixture";
import { queuedPrompt } from "@/stores/chats/__tests__/reaction-store-harness";
import { persistedCompaction } from "@/stores/chats/__tests__/rendered-compaction-fixture";
import {
  choiceField,
  questionInput,
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import { NO_EXCHANGE_PEERS } from "../courier-bot-exchanges";
import { createActivityProjection } from "../courier-outside-folds";
import {
  DAY_ONE,
  DAY_TWO,
  call,
  outsideRow,
  ownerRow,
  post,
  priya,
  reply,
  turn,
  words,
  type ContentBlock,
  type UserRow,
} from "./courier-outside-folds-support";
import { DISPLAY, renderedInput } from "./courier-send-fixtures";
import {
  alert,
  event,
  requestRow,
  steer,
} from "./courier-webhook-folds-support";

const at = DAY_ONE + 10;
const person = ownerRow("person", at);
const queue = {
  ...queuedPrompt({
    messageId: person.messageId,
    content: person.message.content,
    userId: "owner-1",
    status: "pending",
  }),
  createdAt: at + 4,
  updatedAt: at + 4,
};
const small: ContentBlock = {
  ...reply("small", at + 3, null),
  reading: "skippable",
};
const ask = outsideRow({ ...priya("ask", at), ended: false });
const before = outsideRow(priya("before", DAY_ONE));
const after = outsideRow(priya("after", at + 8));

function question(done: boolean): ContentBlock {
  return {
    ...call("question", at + 2),
    status: done ? "completed" : "streaming",
    request: stampOf(
      "question",
      questionInput("Which?", [choiceField("colour", {})]),
      done ? settlement({ at: at + 4 }) : null,
    ),
  };
}

function approval(done: boolean): ContentBlock {
  return contentBlockSchema.parse({
    type: "approval",
    blockId: "approval",
    timestamp: at + 2,
    status: done ? "completed" : "streaming",
    toolName: "Bash",
    description: null,
    decision: done ? { approved: true, reason: null } : null,
    request: stampOf(
      "approval",
      null,
      done ? settlement({ at: at + 4 }) : null,
    ),
  });
}

// Numbers are line totals. Strings name the rows or individual blocks that
// must remain visible between those lines, in reading order.
type List = readonly (number | string)[];
interface Case {
  name: string;
  starter?: UserRow;
  running: readonly ContentBlock[];
  ended: readonly ContentBlock[];
  arrives: List;
  runs: List;
  ends: List;
}

const outside = { arrives: [2], runs: [2], ends: [3] };
const note = { running: [small], ended: [small] };
const important: ContentBlock = {
  ...reply("important", at + 2, null),
  reading: "must_read",
};
const legacy = reply("legacy", at + 3, null);
const failure: ContentBlock = {
  type: "error",
  blockId: "failure",
  status: "errored",
  timestamp: at + 4,
  message: "Turn failed",
  recoverable: false,
  code: "provider_error",
  failure: null,
};
const early: ContentBlock = {
  ...reply("early", at + 1, null),
  reading: "skippable",
};
const correction = steer("person", at + 2);
const tomorrowSend: ContentBlock = {
  ...reply("tomorrow-note", DAY_TWO + 2, null),
  reading: "skippable",
};

const cases: Case[] = [
  {
    name: "person",
    starter: person,
    ...note,
    arrives: [1, "person"],
    runs: [1, "person", "small"],
    ends: [1, "person", "small", 1],
  },
  {
    name: "queued",
    ...note,
    arrives: [2, "person"],
    runs: [2, "person"],
    ends: [2, "person", 1],
  },
  { name: "skippable", ...note, ...outside },
  {
    name: "important and unmarked sends",
    running: [important],
    ended: [important, legacy],
    arrives: [2],
    runs: [2, "important"],
    ends: [2, "important", "legacy", 1],
  },
  {
    name: "an outside note between a required and an unmarked send",
    running: [important],
    ended: [important, small, legacy],
    arrives: [2],
    runs: [2, "important"],
    ends: [2, "important", 0, "legacy", 1],
  },
  {
    name: "steer",
    running: [early, correction, small],
    ended: [early, correction, small],
    arrives: [2],
    runs: [2, "person", "small"],
    ends: [2, "person", "small", 1],
  },
  {
    name: "question",
    running: [question(false)],
    ended: [question(true)],
    arrives: [2],
    runs: [2, "question"],
    ends: [2, "question", 1],
  },
  {
    name: "approval",
    running: [approval(false)],
    ended: [approval(true)],
    arrives: [2],
    runs: [2, "approval"],
    ends: [2, "approval", 1],
  },
  { name: "stopped", ...note, ...outside, ends: [2, "stopped", 1] },
  {
    name: "failed",
    ...outside,
    running: [small],
    ended: [small, failure],
    ends: [2, "failure", 1],
  },
  {
    name: "failed post",
    ...outside,
    running: [
      post("post", at + 2, "ask", {
        status: "checking",
        cause: null,
        dismissed: false,
      }),
    ],
    ended: [
      post("post", at + 2, "ask", {
        status: "failed",
        cause: "no_answer",
        dismissed: false,
      }),
    ],
  },
  {
    name: "webhook",
    starter: requestRow(alert("webhook", at, "Alert")),
    ...outside,
    ...note,
  },
  {
    name: "compaction",
    ...outside,
    running: [
      contentBlockSchema.parse(
        persistedCompaction({
          timestamp: at + 2,
          status: "streaming",
          error: null,
        }),
      ),
    ],
    ended: [
      contentBlockSchema.parse(
        persistedCompaction({
          timestamp: at + 2,
          status: "completed",
          error: null,
        }),
      ),
    ],
  },
  {
    name: "day change",
    starter: outsideRow(priya("tomorrow", DAY_TWO)),
    running: [tomorrowSend],
    ended: [tomorrowSend],
    arrives: [1, 1],
    runs: [1, 1],
    ends: [1, 2],
  },
];
type Step = "arrives" | "runs" | "ends" | "index replaced" | "reloaded";
const steps: readonly Step[] = [
  "arrives",
  "runs",
  "ends",
  "index replaced",
  "reloaded",
];

function frame(
  test: Pick<Case, "name" | "starter" | "running" | "ended">,
  step: Step,
): RenderedMessagesInput {
  const starter = test.starter ?? ask;
  const start = starter.timestamp + 1;
  const messages: Message[] = [before, starter];
  const events: ChatEvent[] = [];
  const running = step === "runs";
  const done = !running && step !== "arrives";
  // Backfill an older message so the new index shifts every previous ordinal.
  if (step === "index replaced" || step === "reloaded")
    messages.unshift(outsideRow(priya("older", DAY_ONE - 1)));
  if (step !== "arrives") {
    events.push(event("turn.started", "turn", starter.messageId, start));
    if (test.name === "steer") messages.push({ ...person, timestamp: at + 2 });
    messages.push(turn("turn", start, running ? test.running : test.ended));
  }
  if (done) {
    events.push(
      event(
        test.name === "stopped" ? "turn.stopped" : "turn.completed",
        "turn",
        null,
        start + 5,
      ),
    );
    if (test.name === "queued") messages.push({ ...person, timestamp: at + 7 });
    messages.push({ ...after, timestamp: start + 8 });
  }
  const input: RenderedMessagesInput = {
    ...renderedInput(messages),
    events,
    waitingPersonSends: test.name === "queued" && !done ? [queue] : [],
    activeTurn: running
      ? {
          ...runningActiveTurn(),
          turnId: "turn",
          userMessageId: starter.messageId,
          startedAt: start,
          updatedAt: start + 3,
        }
      : null,
    runStatus: running ? "running" : "idle",
  };
  return step === "reloaded" ? structuredClone(input) : input;
}

// An open chat keeps the preceding snapshot. A cold one loads only the tail
// from the first visible or mixed row (and always the running turn).
function indexed(
  input: RenderedMessagesInput,
  previous: TranscriptWindow | null,
) {
  const source = {
    messages: input.messages,
    events: input.events,
    activeTurnId: input.activeTurn?.turnId ?? null,
    chatId: input.ownerId,
  };
  const entries = buildRowSkeleton(source, transcriptPreviewProjection, null);
  const first = entries.findIndex(
    ({ outside }) =>
      outside?.kind !== "arrival" &&
      (outside?.kind !== "work" || input.activeTurn !== null),
  );
  const coldStart = first === -1 ? entries.length - 1 : first;
  const fromOrdinal = previous === null ? coldStart : 0;
  const tail = sliceTranscriptRange(
    projectTranscriptRows(source),
    buildTranscriptRecordLookup(input.messages, input.events),
    {
      fromOrdinal,
      toOrdinal: entries.length,
      maxBytes: TRANSCRIPT_TAIL_MAX_BYTES,
    },
    null,
  );
  const epoch = (previous?.epoch ?? 0) + 1;
  const snapshot = applyWindowedSnapshot(
    previous ?? emptyTranscriptWindow(),
    {
      epoch,
      rowCount: entries.length,
      indexRevision: null,
      tail: {
        fromOrdinal: tail.fromOrdinal,
        rowIds: [...tail.rowIds],
        messages: [...tail.messages],
        events: [...tail.events],
        rowContext: tail.rowContext,
      },
    },
    source.activeTurnId,
    null,
  );
  const window = applySkeletonChunk(snapshot, {
    epoch,
    fromOrdinal: 0,
    entries: [...entries],
    isFinal: true,
  });
  return { window, input: { ...input, ...hydratedRecords(window) } };
}

function visible(row: TranscriptListRow): List {
  if (row.kind !== "hydrated") return [row.kind + row.key];
  if (row.activity) return [row.activity.line.count];
  if (row.model.role === "user") return [row.model.id];
  return [
    ...assistantTurnPartSegments(row.model.segments, row.part).map(
      (segment) => segment.id,
    ),
    ...(row.model.stopped ? ["stopped"] : []),
  ];
}

function useView({
  window,
  input,
  focused,
  saved,
}: {
  window: TranscriptWindow | null;
  input: RenderedMessagesInput;
  focused: boolean;
  saved?: SavedChatTabScrollState | null;
}) {
  const messages = useRenderedMessages(input, DISPLAY);
  const workerChanges = useMemo<WorkerSkillChangesByTurn>(() => new Map(), []);
  const drawing = useChatDrawing({
    messages,
    transcriptWindow: window,
    courierSkin: focused,
    exchangePeers: NO_EXCHANGE_PEERS,
    oldHistoryCutNow: null,
    judgingApprovalIds: useMemo(() => new Set<string>(), []),
    workerChanges,
  });
  const view = drawing.projectBotRows
    ? courierRowView({
        messages,
        drawn: drawing.renderedMessages,
        cut: null,
        transcript: window,
        tailStart: 0,
        fetchStart: 0,
        saved: saved ?? null,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges,
        omittedRowMemory: drawing.omittedRowMemory,
      })
    : null;
  const rows = transcriptRowsForView(
    transcriptListRows({
      window,
      rendered: drawing.renderedMessages,
      projected: messages,
      splitLongTurns: true,
      oldHistory: null,
    }),
    view,
  );
  const project = useMemo(() => createActivityProjection(), []);
  const folded = project({
    rows,
    turnEvents: drawing.outsideEvents,
    skeleton: window?.skeleton ?? [],
    opened: new Set(),
  });
  return {
    mode: outsideActivityView(!focused, drawing.projectBotRows),
    list: folded.rows.flatMap(visible),
    visible: folded.rows.flatMap((row) =>
      row.kind === "hydrated" && !row.activity
        ? [
            {
              id: row.model.id,
              content: row.model.content,
              status: row.model.statusLabel,
              segments: assistantTurnPartSegments(row.model.segments, row.part),
              stopped: row.model.stopped,
            },
          ]
        : [],
    ),
    lines: [...folded.lines.values()].map(({ conversations, ...line }) => ({
      ...line,
      groups: conversations.map(({ parts, ...group }) => ({
        ...group,
        arrivals: parts.flatMap((p) =>
          p.arrival ? [p.arrival.messageId] : [],
        ),
        posts: parts.flatMap((p) => (p.post ? [p.post] : [])),
      })),
    })),
  };
}

function expected(test: Case, step: Step): List {
  if (step === "arrives" || step === "runs" || step === "ends")
    return test[step];
  const [first, ...rest] = test.ends;
  if (typeof first !== "number")
    throw new Error("Expected the initial outside line");
  return [first + 1, ...rest];
}

it.each(["before", "after"])(
  "orders a same-millisecond arrival %s the person starting a turn",
  (order) => {
    const arrival = outsideRow(
      priya(order === "before" ? "a-prior" : "z-later", at),
    );
    const assistant = turn("turn", at, [{ ...approval(false), timestamp: at }]);
    const messages =
      order === "before"
        ? [arrival, person, assistant]
        : [person, assistant, arrival];
    const input: RenderedMessagesInput = {
      ...renderedInput(messages),
      events: [event("turn.started", "turn", person.messageId, at)],
      activeTurn: {
        ...runningActiveTurn(),
        turnId: "turn",
        userMessageId: person.messageId,
        startedAt: at,
        updatedAt: at,
      },
      runStatus: "running",
    };
    for (const view of [{ input, window: null }, indexed(input, null)]) {
      const hook = renderHook(useView, {
        initialProps: { ...view, focused: true },
      });
      expect(hook.result.current.list).toEqual(
        order === "before" ? [1, "person"] : ["person", "approval", 1],
      );
      hook.unmount();
    }
  },
);

it("leaves an ordinary approval at the composer even after outside activity", () => {
  const input = frame(
    {
      name: "approval",
      starter: person,
      running: [approval(false)],
      ended: [],
    },
    "runs",
  );
  for (const view of [{ input, window: null }, indexed(input, null)]) {
    const hook = renderHook(useView, {
      initialProps: { ...view, focused: true },
    });
    expect(hook.result.current.list).toEqual([1, "person"]);
    hook.unmount();
  }
});

describe.each(["focused", "worker"])("%s chat", (mode) => {
  it.each(cases)("$name", (test) => {
    const focused = mode === "focused";
    const warm = renderHook(useView, {
      initialProps: {
        input: renderedInput([]),
        window: emptyTranscriptWindow(),
        focused,
      },
    });
    let held = emptyTranscriptWindow();
    for (const step of steps) {
      const input = frame(test, step);
      if (step === "reloaded") held = emptyTranscriptWindow();
      const update = indexed(input, held);
      held = update.window;
      warm.rerender({ ...update, focused });
      const fresh = renderHook(useView, {
        initialProps: { input, window: null, focused },
      });
      const partial = indexed(input, null);
      expect(
        partial.input.messages.some(
          (message) => message.messageId === "before",
        ),
        step,
      ).toBe(false);
      const cold = renderHook(useView, {
        initialProps: { ...partial, focused },
      });
      const current = warm.result.current;
      expect(current.mode).toBe(mode);
      expect(current.lines).toHaveLength(
        current.list.filter((item) => typeof item === "number").length,
      );
      expect(current.list, step).toEqual(expected(test, step));
      if (test.name === "queued" && (step === "arrives" || step === "runs")) {
        expect(current.visible, step).toContainEqual(
          expect.objectContaining({ id: "person", status: "Sent" }),
        );
      }
      if (test.name === "failed post") {
        const finished = step !== "arrives" && step !== "runs";
        expect(current.lines[0], step).toMatchObject({
          active: step === "runs" ? 1 : 0,
          failed: finished ? 1 : 0,
        });
      }
      expect(current, step + " warm").toEqual(fresh.result.current);
      expect(cold.result.current, step + " cold").toEqual(fresh.result.current);
      cold.unmount();
      fresh.unmount();
    }
    warm.unmount();
  });
});

function documentChange(
  operation: "create" | "delete",
  timestamp: number,
): ContentBlock {
  return contentBlockSchema.parse({
    type: "artifact_operation",
    blockId: operation,
    status: "completed",
    timestamp,
    operation,
    kind: "spec",
    artifactId: "draft-doc",
    title: "Draft",
    beforeHash: null,
    afterHash: null,
  });
}

// A row that drew nothing is not loaded again, unless the outside message its
// words answer turns up after it.
it.each([
  {
    name: "words that name it",
    blocks: [words("draft", at, "before")],
    events: [],
  },
  {
    // A document made and deleted again draws nothing, but the index cannot
    // fold its turn.
    name: "words in the turn it started",
    blocks: [
      documentChange("create", at),
      documentChange("delete", at + 1),
      words("draft", at + 2, null),
    ],
    events: [
      event("turn.started", "turn", "before", at),
      event("turn.completed", "turn", null, at + 3),
    ],
  },
])(
  "reloads a silent reply once its outside message loads: $name",
  ({ blocks, events }) => {
    const input: RenderedMessagesInput = {
      ...renderedInput([
        before,
        turn("turn", at, blocks),
        ownerRow("tail", at + 4),
      ]),
      events,
    };
    const { window } = indexed(input, emptyTranscriptWindow());
    const holding = (...held: ReadonlyArray<readonly [number, string]>) => {
      const loaded: TranscriptWindow = {
        ...window,
        passiveFollowBodyFences: new Map(),
        spans: held.map(([fromOrdinal, id]) => ({
          ...window.spans[0],
          fromOrdinal,
          rowIds: [id === "turn" ? "assistant:turn" : id],
          messageIds: [id],
        })),
      };
      const ids = new Set(held.map(([, id]) => id));
      return {
        window: loaded,
        input: {
          ...input,
          messages: input.messages.filter(({ messageId }) =>
            ids.has(messageId),
          ),
        },
        focused: true,
        saved: {
          mode: "free-scrolling",
          anchorMessageId: "tail",
          anchorIndex: 2,
          offset: 0,
          readerAnchorFallbacks: [{ key: "assistant:turn", offset: 0 }],
        } satisfies SavedChatTabScrollState,
      };
    };
    const asked = "placeholderassistant:turn";
    // Its message was loaded before the reply ever was.
    const hook = renderHook(useView, {
      initialProps: holding([0, "before"], [2, "tail"]),
    });
    hook.rerender(holding([1, "turn"], [2, "tail"]));
    hook.rerender(holding([2, "tail"]));
    expect(hook.result.current.list).not.toContain(asked);
    // Never loaded together, the two do not take turns forever.
    for (let reload = 0; reload < 3; reload += 1) {
      hook.rerender(holding([0, "before"], [2, "tail"]));
      expect(hook.result.current.list).toContain(asked);
      hook.rerender(holding([1, "turn"], [2, "tail"]));
    }
    hook.rerender(holding([0, "before"], [2, "tail"]));
    expect(hook.result.current.list).not.toContain(asked);
  },
);

describe("message links in Focused", () => {
  function destination(
    input: RenderedMessagesInput,
    rowId: string,
    transcriptWindow: TranscriptWindow | null,
  ) {
    const hook = renderHook(() => useRenderedMessages(input, DISPLAY));
    const messages = hook.result.current;
    const loaded = messages.some((row) => row.id === rowId);
    const detail = detailedMessageRow({
      focused: true,
      messages,
      exchangePeers: NO_EXCHANGE_PEERS,
      judgingApprovalIds: new Set(),
      transcriptWindow,
      target: { kind: "message", messageId: rowId },
      landing: loaded ? { rowId, blockId: null } : null,
      oldHistory: null,
      located: { status: "waiting" },
    });
    hook.unmount();
    return { loaded, detail };
  }

  it("stays in Focused for a stop following a private tool on an outside turn", () => {
    const input = frame(
      { name: "stopped", running: [], ended: [call("private", at + 2)] },
      "ends",
    );
    expect(destination(input, "assistant:turn", null)).toEqual({
      loaded: true,
      detail: null,
    });
  });

  it.each([
    ["question", question(false)],
    ["approval", approval(false)],
  ] as const)(
    "stays in Focused for a waiting %s that splits a line",
    (name, block) => {
      const input = frame({ name, running: [block], ended: [] }, "runs");
      expect(destination(input, "assistant:turn", null)).toEqual({
        loaded: true,
        detail: null,
      });
    },
  );

  it("opens Detailed for a private tool without a visible row", () => {
    const input = frame(
      {
        name: "private",
        starter: person,
        running: [],
        ended: [call("private", at + 2)],
      },
      "ends",
    );
    expect(destination(input, "assistant:turn", null)).toEqual({
      loaded: true,
      detail: "assistant:turn",
    });
  });

  it("waits for a cold arrival on 1.75 before deciding where to land", () => {
    const input = frame({ name: "arrival", ...note }, "ends");
    const cold = indexed(input, null);
    const legacy = {
      ...cold.window,
      outsideView: undefined,
      skeleton: cold.window.skeleton.map((row) =>
        row ? { ...row, outside: undefined } : row,
      ),
    };
    expect(destination(cold.input, "before", legacy)).toEqual({
      loaded: false,
      detail: null,
    });
    expect(destination(input, "before", legacy)).toEqual({
      loaded: true,
      detail: null,
    });
  });
  it("opens Detailed if the Focused index retired a still loaded row", () => {
    const input = frame(
      { name: "stopped", running: [], ended: [call("private", at + 2)] },
      "ends",
    );
    const { window } = indexed(input, emptyTranscriptWindow());
    const retired = window.skeleton.map((row) =>
      row?.rowId === "assistant:turn"
        ? { ...row, focusedClass: "none" as const }
        : row,
    );
    for (const carried of [false, true]) {
      expect(
        destination(input, "assistant:turn", {
          ...window,
          focused: { ruleVersion: 1 },
          skeleton: carried ? [] : retired,
          carriedSkeleton: carried ? retired : [],
        }),
      ).toEqual({ loaded: true, detail: "assistant:turn" });
    }
  });
});
