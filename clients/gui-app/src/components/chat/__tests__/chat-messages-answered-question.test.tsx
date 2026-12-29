import { accumulateTurnContent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { act, cleanup, screen, renderHook } from "@testing-library/react";
import { beforeEach, afterEach, it, expect, onTestFinished, vi } from "vitest";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { messageSchema } from "@traycer/protocol/persistence/epic/schemas";
import {
  DISPLAY,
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
  mount,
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

it.each([true, false])(
  "shows one answered question while the range catches up (Focused %s)",
  async (focused) => {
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
    publish(2, 0);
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
    const view = mount({
      ...scene(null, draw()),
      courierSkin: focused,
      transcriptWindow: get().transcriptWindow,
      onVisibleOrdinalRangeChange: (range) =>
        get().reportVisibleTranscriptRange(range),
    });
    async function check(step: string) {
      const messages = draw();
      act(() =>
        view.update({ messages, transcriptWindow: get().transcriptWindow }),
      );
      await settle();
      const cards = messages.flatMap((m) =>
        m.segments.filter((s) => s.kind === "interview"),
      );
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
            { ...record, blocksVersion: copy.blocksVersion },
          ].slice(fromOrdinal),
          events: [],
          rowContext: {},
          reachedStart: fromOrdinal === 0,
          reachedEnd: true,
        },
      });
    }

    // The first read predates the answer. Its repair covers the later text too.
    respond(live);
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

function joined(stored: InterviewBlock, live: InterviewBlock[]) {
  const activeTurn = runningTurn("t");
  const record = turn("t", 4, [stored]);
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
  return result.current.flatMap((m) =>
    m.segments.filter((s) => s.kind === "interview"),
  );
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
