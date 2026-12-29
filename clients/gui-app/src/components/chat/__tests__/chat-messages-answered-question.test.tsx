import { accumulateTurnContent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { act, cleanup, screen, renderHook } from "@testing-library/react";
import { beforeEach, afterEach, it, expect, onTestFinished, vi } from "vitest";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { ImageResolutionEntry } from "@traycer/protocol/persistence/epic/messages";
import { messageSchema } from "@traycer/protocol/persistence/epic/schemas";
import {
  DISPLAY,
  call,
  renderedInput,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  type InterviewBlock,
  runningTurn,
  createWindowedHarness,
  windowedSnapshot,
  EPIC_ID,
  CHAT_ID,
  raiseActiveTurn,
  userMessage,
  assistantWithBlocks,
  waitingInterview,
} from "@/stores/chats/__tests__/windowed-session-fixtures";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import {
  installOldHistoryEnvironment,
  cleanUpOldHistoryEnvironment,
  scene,
  mountChat,
  settle,
} from "./chat-messages-old-history-helpers";

vi.mock("@/stores/epics/canvas/tile-instance-liveness", () => ({
  isEpicCanvasTileInstanceLive: () => true,
}));
beforeEach(installOldHistoryEnvironment);
afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const address = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hasBinaryPayload: false,
} as const;
const { blockId, questions } = waitingInterview;
const answers = [
  {
    questionId: null,
    question: "Which database?",
    notes: null,
    selection: null,
    values: ["PostgreSQL"],
  },
];

const chartSource = {
  source: "/chart.png",
  canonicalSource: "/chart.png",
  width: null,
  height: null,
};

function chart(hash: string): ImageResolutionEntry {
  return {
    ...chartSource,
    state: "resolved",
    mediaType: "image/png",
    attachmentHash: hash.repeat(64),
  };
}

const missingChart: ImageResolutionEntry = {
  ...chartSource,
  state: "not-found",
  attachmentHash: null,
  mediaType: null,
};

const imageCases = [
  ...["Focused", "Detailed", "worker"].map((viewKind) => ({
    name: "keeps image owners and one answer during repair",
    viewKind,
    timing: "repair",
    initial: chart("b"),
    served: {
      ...chartSource,
      state: "consent-required" as const,
      attachmentHash: null,
      mediaType: null,
    },
  })),
  ...["before snapshot", "before index", "after request", "older range"].map(
    (name) => ({
      name: `keeps the watcher update (${name})`,
      viewKind: "Detailed",
      timing: name === "older range" ? "after request" : name,
      initial: chart("f"),
      served: name === "older range" ? chart("f") : chart("b"),
    }),
  ),
  {
    name: "refreshes a buffered image after a file change",
    viewKind: "Detailed",
    timing: "seated",
    served: chart("b"),
    initial: chart("f"),
  },
  {
    name: "shows a previously missing buffered image",
    viewKind: "Detailed",
    timing: "seated",
    served: chart("b"),
    initial: missingChart,
  },
  {
    name: "leaves unbuffered images out of the live copy",
    viewKind: "Detailed",
    timing: "seated",
    served: chart("b"),
    initial: null,
  },
];

it.each(imageCases)(
  "$name in $viewKind",
  async ({ viewKind, timing, initial, served }) => {
    const focused = viewKind === "Focused";
    const h = createWindowedHarness();
    onTestFinished(() => h.handle.dispose());
    const c = h.callbacks();
    const get = h.handle.store.getState;
    function publish(count: number, rev: number | null) {
      const frame = windowedSnapshot({
        epoch: 1,
        rowCount: count,
        indexRevision: rev,
        tailFromOrdinal: count === 1 ? 0 : count,
        tailMessages: count === 1 ? [userMessage("m-1", 2)] : [],
        accumulatedFileChangeCount: 0,
      });
      c.onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          ...(focused
            ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
            : {}),
          pendingInterviews: [...get().pendingInterviews],
          activeTurn: get().activeTurn,
          runStatus: count === 1 ? "idle" : "running",
          tail: { ...frame.snapshot.tail, rowIds: count === 1 ? ["m-1"] : [] },
        },
      });
    }
    c.onConnectionStatus("open", null, null, null);
    publish(1, null);
    c.onSkeletonChunk({
      ...address,
      kind: "skeletonChunk",
      chunk: {
        epoch: 1,
        fromOrdinal: 0,
        entries: [
          {
            rowId: "m-1",
            role: "user",
            createdAt: 2,
            byteLength: 64,
            bodyDigest: "user",
            preview: "hi",
          },
        ],
        isFinal: true,
      },
    });
    raiseActiveTurn(c, "t");
    function updateImage(
      id: string,
      entry: ImageResolutionEntry,
      timestamp: number,
    ) {
      c.onBlockDelta({
        ...address,
        kind: "blockDelta",
        event: {
          type: "image_resolution.updated",
          turnId: "t",
          blockId: id,
          messageId: id,
          timestamp,
          entry,
        },
      });
    }
    // Three records mention the same path. C is always the last buffered owner.
    for (const id of ["a", "b", "c"]) {
      c.onBlockDelta({
        ...address,
        kind: "blockDelta",
        event: {
          type: "text.delta",
          blockId: "chart-" + id,
          timestamp: 4,
          delta:
            `![${id}](/chart.png)` +
            (id === "c" && !initial ? " ![other](/other.png)" : ""),
        },
      });
      if (id === "b" && initial) updateImage(id, initial, 4);
      if (id === "c") updateImage(id, chart("c"), 4);
    }
    c.onBlockDelta({
      ...address,
      kind: "blockDelta",
      event: {
        type: "text.delta",
        blockId: "text",
        timestamp: 4,
        delta: "Thinking.",
      },
    });
    c.onBlockDelta({
      ...address,
      kind: "blockDelta",
      event: {
        type: "interview.requested",
        blockId,
        timestamp: 5,
        toolName: "AskUserQuestion",
        questions,
      },
    });
    c.onInterviewRequested({
      ...address,
      kind: "interviewRequested",
      blockId,
      requestedAt: 5,
    });
    const live = get().liveAssistantMessage;
    if (!live) throw new Error("Expected a live question");
    // The host can omit a large running record. Keep the text short in the fixture.
    // With just the index append, watcher deltas apply immediately.
    function publishTail() {
      if (timing === "before snapshot") updateImage("b", chart("b"), 5);
      if (timing !== "seated") publish(2, 0);
      if (timing === "before index") updateImage("b", chart("b"), 5);
    }
    publishTail();
    const entry = {
      rowId: "assistant:t",
      role: "assistant" as const,
      createdAt: 4,
      byteLength: 300000,
      bodyDigest: "body",
      focusedClass: "drawn" as const,
    };
    c.onIndexChanged({
      ...address,
      kind: "indexChanged",
      epoch: 1,
      rowCount: 2,
      indexRevision: 1,
      changes: [{ type: "appended", entries: [entry] }],
    });
    function draw() {
      const state = get();
      return renderHook(() =>
        useRenderedMessages(
          {
            ...renderedInput(
              state.messages.map((m) => messageSchema.parse(m)),
              state,
            ),
            liveAssistantMessage: state.liveAssistantMessage,
            pendingInterviews: state.pendingInterviews,
            skeleton: state.transcriptWindow.skeleton,
          },
          DISPLAY,
        ),
      ).result.current;
    }
    const view = mountChat(
      {
        ...scene(null, draw()),
        courierSkin: focused,
        transcriptWindow: get().transcriptWindow,
        onVisibleOrdinalRangeChange: (range) =>
          get().reportVisibleTranscriptRange(range),
      },
      viewKind === "worker" ? "agent" : "bot",
    );
    async function check(step: string) {
      const messages = draw();
      act(() =>
        view.update({ messages, transcriptWindow: get().transcriptWindow }),
      );
      await settle();
      if (!focused)
        expect.soft(screen.queryAllByText("Thinking."), step).toHaveLength(1);
      const segments = messages.flatMap((m) => m.segments);
      if (step !== "live") {
        const expected = step === "range" ? initial : chart("b");
        const charts = segments
          .filter((s) => s.kind === "text")
          .filter((s) => s.id.startsWith("chart-"));
        expect
          .soft(
            charts.map((s) => [s.id, s.assistantImageContext?.resolutions]),
            step,
          )
          .toEqual([
            ["chart-a", []],
            ["chart-b", expected ? [{ messageId: "b", entry: expected }] : []],
            ["chart-c", [{ messageId: "c", entry: chart("c") }]],
          ]);
      }
      const cards = segments.filter((s) => s.kind === "interview");
      expect
        .soft(
          cards.map((c) => c.status),
          step,
        )
        .toEqual(["completed"]);
      expect
        .soft(
          screen.queryAllByText(
            focused ? "You answered" : "Answered 1 question",
          ),
          step,
        )
        .toHaveLength(1);
    }
    const requestId = h.lastRangeRequestId();
    expect(h.rangeRequests.at(-1)).toMatchObject({
      fromOrdinal: 1,
      toOrdinal: 1,
    });
    if (timing === "after request") updateImage("b", chart("b"), 5);
    c.onInterviewAnswered({
      ...address,
      kind: "interviewAnswered",
      blockId,
      resolvedAt: 6,
      settlementId: "answer",
      settlementSource: "gui",
      delivery: null,
      answers,
    });
    c.onBlockDelta({
      ...address,
      kind: "blockDelta",
      event: {
        type: "text.delta",
        blockId: "more",
        timestamp: 7,
        delta: "Checking.",
      },
    });
    const current = get().liveAssistantMessage;
    if (!current) throw new Error("Expected an answer");
    await check("live");

    function respond(
      copy: NonNullable<typeof live>,
      middle: ImageResolutionEntry | null,
    ) {
      const request = h.rangeRequests.at(-1);
      if (!request) throw new Error("Expected a range request");
      const { fromOrdinal, requestId } = request;
      const record = assistantWithBlocks("assistant", 4, "t", [...copy.blocks]);
      if (record.role !== "assistant") throw new Error("Expected an assistant");
      c.onRange({
        ...address,
        kind: "range",
        range: {
          requestId,
          epoch: 1,
          fromOrdinal,
          rowIds: ["m-1", entry.rowId].slice(fromOrdinal),
          incompleteRowIds: [],
          messages: [
            userMessage("m-1", 2),
            {
              ...record,
              messageId: "a",
              blocks: record.blocks.slice(0, 1),
              blocksVersion: 1,
            },
            {
              ...record,
              messageId: "b",
              blocks: record.blocks.slice(1, 2),
              blocksVersion: 1,
              imageResolutions: middle ? [middle] : [],
            },
            {
              ...record,
              messageId: "c",
              blocks: record.blocks.slice(2),
              blocksVersion: copy.blocksVersion - 2,
              imageResolutions: [chart("c")],
            },
          ].slice(fromOrdinal),
          events: [],
          rowContext: {},
          reachedStart: fromOrdinal === 0,
          reachedEnd: true,
        },
      });
    }

    if (timing === "seated") {
      respond(live, initial);
      await check("range");
      const before = get().liveAssistantMessage;
      if (!before) throw new Error("Expected overlapping live text");
      updateImage("b", served, 8);
      expect(get().messages.find((m) => m.messageId === "b")).toMatchObject({
        imageResolutions: [chart("b")],
      });
      await check("watcher");
      const after = get().liveAssistantMessage;
      if (initial) {
        expect(after).toMatchObject({
          imageResolutionOwnerMessageId: "c",
          imageResolutionsVersion: before.imageResolutionsVersion + 1,
          imageResolutions: [
            { messageId: "b", entry: chart("b") },
            { messageId: "c", entry: chart("c") },
          ],
        });
      } else {
        expect(after).toBe(before);
        // Same owner as a buffered image, but a different source.
        const other = {
          ...chart("d"),
          source: "/other.png",
          canonicalSource: "/other.png",
        };
        updateImage("c", other, 9);
        expect(get().messages.find((m) => m.messageId === "c")).toMatchObject({
          imageResolutions: [chart("c"), other],
        });
        expect(get().liveAssistantMessage).toBe(before);
      }
      return;
    }
    // The first read predates the answer. Its repair covers the later text too.
    respond(live, served);
    expect(get().messages.find((m) => m.messageId === "b")).toMatchObject({
      imageResolutions: [served],
    });
    await check("overlap");
    expect(get().liveAssistantMessage).toMatchObject({
      imageResolutionOwnerMessageId: "c",
      imageResolutionsVersion:
        live.imageResolutionsVersion + (timing === "repair" ? 0 : 1),
    });
    expect(h.lastRangeRequestId()).not.toBe(requestId);
    const latest = accumulateTurnContent(
      { blocks: [...current.blocks], blocksVersion: current.blocksVersion },
      { type: "text.delta", blockId: "more", timestamp: 7, delta: "Checking." },
    );
    respond({ ...current, ...latest }, chart("b"));
    await check("repair");
    expect(draw().flatMap((m) => m.segments)).toContainEqual(
      expect.objectContaining({
        kind: "text",
        id: "more",
        markdown: "Checking.",
      }),
    );
    expect(get().liveAssistantMessage).toBeNull();
  },
);

const answered: InterviewBlock = {
  ...waitingInterview,
  status: "completed",
  outcome: "answered",
  settlement: { settlementId: "answer", source: "gui" },
  answers,
};

type Blocks = Parameters<typeof turn>[2];

function joinedSegments(stored: Blocks, live: Blocks) {
  const activeTurn = runningTurn("t");
  const record = turn("t", 4, stored);
  const input = renderedInput([record], { events: [], activeTurn });
  const { result } = renderHook(() =>
    useRenderedMessages(
      {
        ...input,
        liveAssistantMessage: {
          ...record,
          blocks: live,
          turnId: "t",
          startedAt: 4,
          blocksVersion: 3,
          imageResolutions: [],
          imageResolutionsVersion: 0,
        },
      },
      DISPLAY,
    ),
  );
  return result.current.flatMap((m) => m.segments);
}

function joined(stored: InterviewBlock, live: InterviewBlock[]) {
  return joinedSegments([stored], live).filter((s) => s.kind === "interview");
}

it.each(["live", "stored"])(
  "keeps the %s answer in the stored position above a different question",
  (where) => {
    const other = {
      ...waitingInterview,
      blockId: "other",
      questions: [{ ...questions[0], question: "Which region?" }],
    };
    const cards = joined(where === "live" ? waitingInterview : answered, [
      other,
      where === "live" ? answered : waitingInterview,
    ]);
    expect(cards.map((c) => [c.id, c.status, c.answers])).toEqual([
      [blockId, "completed", answers],
      ["other", "streaming", []],
    ]);
  },
);

it("keeps the person's correction over an earlier runtime answer", () => {
  const old: InterviewBlock = {
    ...answered,
    settlement: { settlementId: "provider", source: "runtime" },
    answers: [{ ...answers[0], values: ["SQLite"] }],
  };
  expect(joined(answered, [old]).map((c) => c.answers)).toEqual([answers]);
});

it("does not restore a runtime answer after the person skipped the question", () => {
  const skipped: InterviewBlock = {
    ...answered,
    status: "errored",
    error: "Skipped by user",
    outcome: "skipped",
    settlement: { settlementId: "skip", source: "gui" },
    answers: [],
  };
  const old: InterviewBlock = {
    ...answered,
    settlement: { settlementId: "provider", source: "runtime" },
  };
  expect(joined(skipped, [old]).map((c) => [c.outcome, c.answers])).toEqual([
    ["skipped", []],
  ]);
});

const prefix = {
  type: "text",
  blockId: "body",
  text: "The",
  providerNotice: null,
  timestamp: 4,
  status: "streaming",
} as const;
const full = { ...prefix, text: "The answer", timestamp: 5 };

it.each(["live", "stored"])(
  "draws the longer %s text once at its stored position",
  (longer) => {
    const tail = { ...prefix, blockId: "tail", text: "Next" };
    const segments = joinedSegments(
      [longer === "stored" ? full : prefix, tail],
      [longer === "live" ? full : prefix],
    );
    expect(segments.map((s) => s.id)).toEqual(["body", "tail"]);
    expect(segments[0]).toMatchObject({
      markdown: "The answer",
      isStreaming: true,
    });
  },
);

it("keeps the completion when the live text is still streaming", () => {
  const segments = joinedSegments(
    [{ ...full, status: "completed", timestamp: 6 }],
    [full],
  );
  expect(segments).toMatchObject([
    { markdown: "The answer", isStreaming: false },
  ]);
});

it("keeps the longer reasoning with its completed duration", () => {
  const short = {
    type: "reasoning",
    blockId: "r",
    status: "streaming",
    timestamp: 4,
    startedAt: 4,
    content: "Check",
  } as const;
  const segments = joinedSegments(
    [short],
    [{ ...short, status: "completed", timestamp: 104, content: "Check both" }],
  );
  expect(segments).toMatchObject([
    {
      kind: "reasoning",
      markdown: "Check both",
      isStreaming: false,
      durationMs: 100,
    },
  ]);
});

it("keeps identical words under different ids and divergent text under one id", () => {
  const segments = joinedSegments(
    [prefix],
    [
      { ...prefix, blockId: "other" },
      { ...prefix, text: "Other" },
    ],
  );
  expect(segments.map((s) => s.id)).toEqual(["body", "other", "body"]);
});

it("keeps an identical call in place and leaves different calls to the request fold", () => {
  const read = call("read", 4);
  const ids = (live: typeof read) =>
    joinedSegments([read, prefix], [live]).map((s) => s.id);
  expect(ids({ ...read })).toEqual(["read", "body"]);
  expect(ids({ ...read, status: "streaming" })).toEqual(["body", "read"]);
});

it("matches a command and its approval separately even when they share an id", () => {
  const common = {
    blockId: "shell",
    status: "completed",
    timestamp: 5,
  } as const;
  const blocks: Blocks = [
    {
      ...common,
      type: "approval",
      toolName: "Shell",
      description: "Run pwd",
      inputSummary: null,
      inputDetail: null,
      decision: null,
      request: null,
    },
    {
      ...common,
      type: "command",
      command: "pwd",
      cwd: null,
      exitCode: 0,
      backgroundTask: false,
      stopped: false,
    },
  ];
  expect(joinedSegments(blocks, blocks).map((s) => s.kind)).toEqual([
    "approval",
    "command",
  ]);
});
