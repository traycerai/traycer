import { accumulateTurnContent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { act, cleanup, screen, renderHook } from "@testing-library/react";
import {
  describe,
  beforeEach,
  afterEach,
  it,
  expect,
  onTestFinished,
  vi,
} from "vitest";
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
  completeActiveTurn,
  createWindowedHarness,
  windowedSnapshot,
  EPIC_ID,
  CHAT_ID,
  CONTENT,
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

describe.each(["Detailed", "worker", "Focused"])(
  "%s running pictures",
  (view) => {
    const focused = view === "Focused";
    const markdown = "Alpha chart\n\n![chart](/chart.png)";

    function openChart(stored: boolean | "split" | "streaming") {
      const h = createWindowedHarness();
      onTestFinished(() => h.handle.dispose());
      const c = h.callbacks();
      const assistant = assistantWithBlocks("Alpha", 110, "t", [
        {
          type: "text",
          status: stored === "streaming" ? "streaming" : "completed",
          timestamp: 110,
          blockId: "Alpha",
          providerNotice: null,
          text: markdown,
          ...(focused
            ? { externalReply: { sendId: "Alpha", status: "posted" as const } }
            : {}),
        },
      ]);
      if (assistant.role !== "assistant")
        throw new Error("Expected an assistant");
      const tail = stored
        ? [{ ...assistant, imageResolutions: [chart("b")] }]
        : [];
      const rowIds = stored ? ["assistant:t"] : [];
      const continuation =
        stored === "split"
          ? [
              userMessage("u", 120),
              assistantWithBlocks("B", 130, "t", [
                {
                  type: "steer",
                  blockId: "steer:queue",
                  queueItemId: "queue",
                  messageId: "u",
                  timestamp: 120,
                  status: "completed",
                  mode: "safe_point",
                  sender: null,
                  content: CONTENT,
                },
                {
                  type: "text",
                  status: "completed",
                  blockId: "Bravo",
                  timestamp: 130,
                  text: "Bravo",
                  providerNotice: null,
                },
              ]),
            ]
          : [];
      if (stored === "split") {
        rowIds.splice(
          0,
          1,
          "assistant:t:part:0",
          "steer:queue",
          "assistant:t:part:1",
        );
      }
      const frame = windowedSnapshot({
        epoch: 1,
        rowCount: rowIds.length,
        tailFromOrdinal: 0,
        tailMessages: [...tail, ...continuation],
        accumulatedFileChangeCount: 0,
      });
      c.onConnectionStatus("open", null, null, null);
      c.onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          ...(focused
            ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
            : {}),
          tail: {
            ...frame.snapshot.tail,
            rowIds,
          },
          runStatus: "running",
          activeTurn: runningTurn("t"),
        },
      });
      function text(blockId: string, delta: string, timestamp: number) {
        c.onBlockDelta({
          ...address,
          kind: "blockDelta",
          event: { type: "text.delta", blockId, timestamp, delta },
        });
        c.onBlockDelta({
          ...address,
          kind: "blockDelta",
          event: { type: "text.completed", blockId, timestamp: timestamp + 1 },
        });
      }
      function resolve(messageId: string, hash: string, timestamp: number) {
        c.onBlockDelta({
          ...address,
          kind: "blockDelta",
          event: {
            type: "image_resolution.updated",
            blockId: messageId,
            messageId,
            timestamp,
            turnId: "t",
            entry: chart(hash),
          },
        });
      }
      function draw() {
        const state = h.handle.store.getState();
        const messages = renderHook(() =>
          useRenderedMessages(
            {
              ...renderedInput([], state),
              messages: state.messages,
              liveAssistantMessage: state.liveAssistantMessage,
            },
            DISPLAY,
          ),
        ).result.current;
        mountChat(
          { ...scene(null, messages), courierSkin: focused },
          view === "worker" ? "agent" : "bot",
        );
        return messages
          .filter((m) => m.role === "assistant")
          .flatMap((m) => m.segments)
          .filter((s) => s.kind === "text");
      }
      function steer(id: string, body: string) {
        c.onBlockDelta({
          ...address,
          kind: "blockDelta",
          event: {
            type: "steer.submitted",
            timestamp: 120,
            blockId: "steer:queue" + id,
            queueItemId: "queue" + id,
            messageId: "steer" + id,
            mode: "safe_point",
            content: CONTENT,
            sender: null,
          },
        });
        text(id, body, 130);
      }
      if (stored !== "split") text("Alpha", markdown, 110);
      return {
        draw,
        steer,
        resolve,
        text,
        finish: () => completeActiveTurn(c),
      };
    }

    const bravo = "Bravo chart\n\n![chart](/chart.png)";

    it("keeps the original image through a plain continuation and finish", () => {
      const { draw, steer, resolve, finish } = openChart(false);
      resolve("A", "a", 115);
      steer("Bravo", "plain text");
      const expected = [[{ messageId: "A", entry: chart("a") }], []];
      expect(draw().map((s) => s.assistantImageContext?.resolutions)).toEqual(
        expected,
      );
      cleanup();
      finish();
      expect(draw().map((s) => s.assistantImageContext?.resolutions)).toEqual(
        expected,
      );
    });

    it("keeps a resolution after a steer off the earlier same-path image", () => {
      const { draw, steer, resolve } = openChart(false);
      steer("Bravo", bravo);
      resolve("B", "b", 140);
      const segments = draw();
      expect(segments.map((s) => s.id)).toEqual(["Alpha", "Bravo"]);
      expect(segments.map((s) => s.assistantImageContext?.resolutions)).toEqual(
        [[], [{ messageId: "B", entry: chart("b") }]],
      );
    });

    it("keeps a late watcher update with the pre-steer message", () => {
      const { draw, steer, resolve, finish } = openChart(false);
      resolve("A", "a", 115);
      steer("Bravo", bravo);
      resolve("B", "b", 140);
      resolve("A", "c", 150);
      finish();
      expect(draw().map((s) => s.assistantImageContext?.resolutions)).toEqual([
        [{ messageId: "A", entry: chart("c") }],
        [{ messageId: "B", entry: chart("b") }],
      ]);
    });

    it("keeps the same boundary until stored messages replace the finished turn", () => {
      const { draw, steer, resolve, finish } = openChart(false);
      steer("Bravo", bravo);
      resolve("B", "b", 140);
      finish();
      expect(
        draw().map((s) =>
          s.assistantImageContext?.resolutions.map((r) => r.entry),
        ),
      ).toEqual([[], [chart("b")]]);
    });

    it("shows a completed stored chart once when its text is replayed", () => {
      const { draw, resolve } = openChart(true);
      resolve("Alpha", "b", 115);
      const segments = draw();
      expect(segments.map((s) => s.markdown)).toEqual([markdown]);
      expect(segments[0].assistantImageContext?.resolutions).toEqual([
        { messageId: "Alpha", entry: chart("b") },
      ]);
    });

    it("ignores a completed chart replay routed to an earlier stored message", () => {
      const { draw, text } = openChart("split");
      const initial = draw();
      expect(initial.map((s) => s.markdown)).toEqual([markdown, "Bravo"]);
      expect(
        initial[0].assistantImageContext?.resolutions.map((r) => r.entry),
      ).toEqual([chart("b")]);
      cleanup();
      text("Alpha", markdown, 110);
      expect(draw().map((s) => s.markdown)).toEqual([markdown, "Bravo"]);
    });

    it("keeps the same-time repeat of a streaming block", () => {
      expect(
        openChart("streaming")
          .draw()
          .map((s) => s.markdown),
      ).toEqual([markdown + markdown]);
    });

    it("keeps an identical picture in a different block", () => {
      const { draw, text } = openChart(false);
      text("other", markdown, 110);
      expect(draw().map((s) => s.markdown)).toEqual([markdown, markdown]);
    });

    it("keeps three owners through a middle watcher update", () => {
      const { draw, steer, resolve } = openChart(false);
      resolve("A", "a", 115);
      steer("Bravo", bravo);
      resolve("B", "b", 140);
      steer("Charlie", markdown);
      resolve("C", "c", 145);
      resolve("B", "d", 150);
      expect(
        draw().map((s) =>
          s.assistantImageContext?.resolutions.map((r) => r.entry),
        ),
      ).toEqual([[chart("a")], [chart("d")], [chart("c")]]);
    });

    it("still accepts the same markdown in a later delta", () => {
      const { draw, text } = openChart(true);
      text("Alpha", markdown, 130);
      expect(draw().map((s) => s.markdown)).toEqual([markdown + markdown]);
    });
  },
);

const transcriptRepairCases = [
  ...["Focused", "Detailed", "worker"].map((viewKind) => ({
    viewKind,
    images: false,
    name: "shows one answer and one copy of plain text",
  })),
  ...["Detailed", "worker"].map((viewKind) => ({
    viewKind,
    images: true,
    name: "keeps split image rows after a lost watcher update",
  })),
];

it.each(transcriptRepairCases)(
  "$name in $viewKind",
  async ({ viewKind, images }) => {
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
    const first = {
      rowId: "m-1",
      role: "user" as const,
      createdAt: 2,
      byteLength: 64,
      bodyDigest: "user",
      preview: "hi",
    };
    c.onSkeletonChunk({
      ...address,
      kind: "skeletonChunk",
      chunk: { epoch: 1, fromOrdinal: 0, entries: [first], isFinal: true },
    });
    raiseActiveTurn(c, "t");
    function textDelta(blockId: string, delta: string) {
      c.onBlockDelta({
        ...address,
        kind: "blockDelta",
        event: { type: "text.delta", blockId, timestamp: 4, delta },
      });
    }
    if (images) {
      // The host drops queued deltas under pressure. B's new hash reaches
      // this client only by range. C is the last live owner of the same path.
      for (const id of ["b", "c"]) {
        textDelta(
          "chart-" + id,
          `![${id}](/chart.png)\n\n` + id.repeat(id === "b" ? 190000 : 110000),
        );
        c.onBlockDelta({
          ...address,
          kind: "blockDelta",
          event: {
            type: "image_resolution.updated",
            turnId: "t",
            blockId: id,
            messageId: id,
            timestamp: 4,
            entry: chart(id === "b" ? "f" : "b"),
          },
        });
      }
    } else textDelta("text", "Thinking.");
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
    publish(2, images ? null : 0);
    const entry = {
      rowId: "assistant:t",
      role: "assistant" as const,
      createdAt: 4,
      byteLength: 300000,
      bodyDigest: "body",
      focusedClass: "drawn" as const,
    };
    if (images)
      c.onSkeletonChunk({
        ...address,
        kind: "skeletonChunk",
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          isFinal: true,
          entries: [first, entry],
        },
      });
    else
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
            epicId: EPIC_ID,
            ownerId: CHAT_ID,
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
      const segments = messages.flatMap((m) => m.segments);
      if (images) {
        expect(
          messages.map((m) => m.id),
          step,
        ).toEqual(["m-1", "assistant:t"]);
        const charts = messages[1].segments
          .filter((s) => s.kind === "text")
          .filter((s) => s.id.startsWith("chart-"));
        // Main appends both live image blocks during the overlap. The
        // live owner supplies both contexts until the repair retires it.
        const expected = ["chart-b", "chart-c"];
        if (step === "range") expected.push("chart-b", "chart-c");
        expect(
          charts.map((s) => s.id),
          step,
        ).toEqual(expected);
        for (const [index, segment] of charts.entries()) {
          const messageId =
            step === "repair" && expected[index] === "chart-b" ? "b" : "c";
          expect(segment.assistantImageContext, step).toEqual({
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            sourceBlockId: expected[index],
            resolutions: [{ messageId, entry: chart("b") }],
            deduplicatedTargetsBySource: new Map(),
          });
        }
      } else if (!focused)
        expect.soft(screen.queryAllByText("Thinking."), step).toHaveLength(1);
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

    function respond(copy: NonNullable<typeof live>) {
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
            ...(images
              ? [
                  {
                    ...record,
                    messageId: "b",
                    blocks: record.blocks.slice(0, 1),
                    blocksVersion: 1,
                    imageResolutions: [chart("b")],
                  },
                  {
                    ...record,
                    messageId: "c",
                    blocks: record.blocks.slice(1),
                    blocksVersion: copy.blocksVersion - 1,
                    imageResolutions: [chart("b")],
                  },
                ]
              : [{ ...record, blocksVersion: copy.blocksVersion }]),
          ].slice(fromOrdinal),
          events: [],
          rowContext: {},
          reachedStart: fromOrdinal === 0,
          reachedEnd: true,
        },
      });
    }

    respond(live);
    if (images) {
      expect(get().messages.find((m) => m.messageId === "b")).toMatchObject({
        imageResolutions: [chart("b")],
      });
      expect(get().liveAssistantMessage?.imageResolutions).toContainEqual({
        messageId: "b",
        entry: chart("f"),
      });
    }
    await check("range");
    expect(get().liveAssistantMessage).not.toBeNull();
    expect(h.lastRangeRequestId()).not.toBe(requestId);
    const latest = accumulateTurnContent(
      { blocks: [...current.blocks], blocksVersion: current.blocksVersion },
      { type: "text.delta", blockId: "more", timestamp: 7, delta: "Checking." },
    );
    respond({ ...current, ...latest });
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

it.each([
  ["inline", "![chart](/chart.png)"],
  ["reference", "![chart][ref]\n\n[ref]: /chart.png"],
  ["HTML", '<IMG src="/chart.png">'],
  ["HTML alias", '<image src="/chart.png">'],
])("keeps %s images separate even before resolution", (_, markup) => {
  const image = { ...full, text: full.text + markup };
  for (const [stored, live] of [
    [image, image],
    [full, image],
    [image, full],
  ]) {
    expect(joinedSegments([stored], [live]).map((s) => s.id)).toEqual([
      "body",
      "body",
    ]);
  }
});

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
