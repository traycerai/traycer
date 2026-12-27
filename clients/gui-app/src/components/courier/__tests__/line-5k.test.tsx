import { useMemo } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accumulateTurnContent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import * as rowProjection from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  courierRowView,
  useChatDrawing,
} from "@/components/chat/use-chat-drawing";
import { useFoldedOutsideRows } from "@/components/courier/use-folded-outside-rows";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import { outsideActivityView } from "@/stores/chats/outside-activity-view";
import { useFocusedLiveMessage } from "@/components/courier/use-focused-live-message";

import {
  ownerRow,
  outsideRow,
  priya,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  DISPLAY,
  renderedInput,
} from "@/components/courier/__tests__/courier-send-fixtures";
import {
  transcriptListRows,
  transcriptRowsForView,
} from "@/stores/chats/transcript-list-rows";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type { WorkerSkillChangesByTurn } from "@/components/chat/worker-skill-changes";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type { LiveAssistantMessage } from "@/stores/chats/chat-session-store";

const AT = new Date(2026, 11, 11, 9, 30).getTime();
const ROW_COUNTS: ReadonlyArray<number> = [300, 5_000];
const WARM_SAMPLES = 8;

type Mode = "focused-bot" | "detailed-bot" | "worker-detailed";
type History = "ordinary" | "outside";

interface ChainCase {
  readonly mode: Mode;
  readonly history: History;
  readonly rowCount: number;
  readonly persisted: boolean;
}

interface PassCounts {
  source: number;
  drawing: number;
  listRendered: number;
  listProjected: number;
  view: number;
  activity: number;
}

interface ChainState extends ChainCase {
  readonly messages: ReadonlyArray<Message>;
  readonly live: LiveAssistantMessage;
  readonly measureReads: boolean;
  readonly visit: (field: keyof PassCounts) => void;
  readonly workerChanges: WorkerSkillChangesByTurn;
}

function cases(): ReadonlyArray<ChainCase> {
  const output: ChainCase[] = [];
  const modes: ReadonlyArray<Mode> = [
    "focused-bot",
    "detailed-bot",
    "worker-detailed",
  ];
  const histories: ReadonlyArray<History> = ["ordinary", "outside"];
  for (const rowCount of ROW_COUNTS) {
    for (const mode of modes) {
      for (const history of histories) {
        for (const persisted of [false, true]) {
          output.push({ mode, history, rowCount, persisted });
        }
      }
    }
  }
  return output;
}

// A stage can return its input. Rewrap the original at the next boundary
// so one numeric access is counted at just one stage.
function useTracked<T>(
  rows: ReadonlyArray<T>,
  { visit, measureReads }: ChainState,
  field: keyof PassCounts,
): ReadonlyArray<T> {
  return useMemo(
    () =>
      !measureReads
        ? rows
        : new Proxy(rows, {
            get(target, property, receiver) {
              if (typeof property === "string" && /^\d+$/.test(property))
                visit(field);
              const value: unknown = Reflect.get(target, property, receiver);
              return value;
            },
          }),
    [rows, measureReads, visit, field],
  );
}

function liveMessage(
  blocks: ReadonlyArray<OpenContentBlock>,
  blocksVersion: number,
  timestamp: number,
): LiveAssistantMessage {
  return {
    turnId: "streaming-turn",
    sender: turn("streaming-turn", AT, []).sender,
    blocks,
    startedAt: AT,
    blocksVersion,
    imageResolutions: [],
    imageResolutionsVersion: 0,
    timestamp,
    reasoningEffort: null,
    serviceTier: null,
  };
}

function useMeasuredChain(state: ChainState) {
  const worker = state.mode === "worker-detailed";
  const focused = state.mode === "focused-bot";
  const persistedLive = state.persisted ? state.live : null;
  const records = useMemo((): readonly OpenMessage[] => {
    if (!persistedLive) return state.messages;
    return [
      ...state.messages,
      {
        ...turn("streaming-turn", AT, []),
        blocks: [...persistedLive.blocks],
        timestamp: persistedLive.timestamp,
        blocksVersion: persistedLive.blocksVersion,
      },
    ];
  }, [persistedLive, state.messages]);
  const source = useTracked(records, state, "source");
  const base = useMemo(() => renderedInput(state.messages), [state.messages]);
  const focusedLive = useFocusedLiveMessage(
    state.persisted ? null : state.live,
    focused,
  );
  const activeTurn = useMemo<ChatActiveTurn>(
    () => ({
      turnId: "streaming-turn",
      startedAt: AT,
      updatedAt: AT,
      status: "running",
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      harnessId: "claude",
      model: "claude",
      profileId: null,
      userMessageId: null,
      reasoningEffort: null,
      serviceTier: null,
    }),
    [],
  );
  const raw = useRenderedMessages(
    {
      ...base,
      activeTurn,
      runStatus: "running",
      liveAssistantMessage: focusedLive,
      messages: source,
    },
    DISPLAY,
  );
  const drawingMessages = useTracked(raw, state, "drawing");
  const judgingApprovalIds = useMemo(() => new Set<string>(), []);
  const draw = useChatDrawing({
    messages: drawingMessages,
    transcriptWindow: null,
    courierSkin: focused,
    exchangePeers: NO_EXCHANGE_PEERS,
    oldHistoryCutNow: null,
    judgingApprovalIds,
    workerChanges: state.workerChanges,
  });
  const rowView = useMemo(
    () =>
      draw.projectBotRows
        ? courierRowView({
            messages: drawingMessages,
            drawn: draw.renderedMessages,
            cut: null,
            transcript: null,
            tailStart: 0,
            fetchStart: 0,
            saved: null,
            exchangePeers: NO_EXCHANGE_PEERS,
            workerChanges: state.workerChanges,
            omittedRowMemory: draw.omittedRowMemory,
          })
        : null,
    [
      draw.omittedRowMemory,
      draw.projectBotRows,
      draw.renderedMessages,
      drawingMessages,
      state.workerChanges,
    ],
  );
  const listDrawn = useTracked(
    draw.renderedMessages === drawingMessages ? raw : draw.renderedMessages,
    state,
    "listRendered",
  );
  const listProjected = useTracked(raw, state, "listProjected");
  const list = useMemo(
    () =>
      transcriptListRows({
        window: null,
        rendered: listDrawn,
        projected: listProjected,
        splitLongTurns: true,
        oldHistory: null,
      }),
    [listDrawn, listProjected],
  );
  const listForView = useTracked(list, state, "view");
  const rows = useMemo(
    () => transcriptRowsForView(listForView, rowView),
    [listForView, rowView],
  );
  const activityRows = useTracked(
    rows === listForView ? list : rows,
    state,
    "activity",
  );
  const openStore = useMemo(() => createActivityGroupOpenStore(null), []);
  return useFoldedOutsideRows({
    enabled: outsideActivityView(worker, focused) !== undefined,
    rows: activityRows,
    turnEvents: draw.outsideEvents,
    skeleton: undefined,
    openStore,
  });
}

function historyRows(
  history: History,
  rowCount: number,
): ReadonlyArray<Message> {
  if (history === "ordinary") {
    return Array.from({ length: rowCount }, (_, index) =>
      ownerRow(`owner-${index}`, AT - rowCount + index),
    );
  }
  return Array.from({ length: rowCount }, (_, index) =>
    outsideRow(priya(`outside-${index}`, AT - rowCount + index)),
  );
}

function zeroPasses(): PassCounts {
  return {
    source: 0,
    drawing: 0,
    listRendered: 0,
    listProjected: 0,
    view: 0,
    activity: 0,
  };
}

function mountChain(input: ChainCase, measureReads: boolean) {
  let turnState = accumulateTurnContent(
    { blocks: [], blocksVersion: 0 },
    {
      type: "text.delta",
      blockId: "streaming-text",
      timestamp: AT,
      delta: "a",
    },
  );
  const pass = zeroPasses();
  const visit = (field: keyof PassCounts): void => {
    pass[field] += 1;
  };
  const state: ChainState = {
    ...input,
    messages: historyRows(input.history, input.rowCount),
    live: liveMessage(turnState.blocks, turnState.blocksVersion, AT),
    measureReads,
    visit,
    workerChanges: new Map(),
  };
  const driver = renderHook(useMeasuredChain, { initialProps: state });
  Object.assign(pass, zeroPasses());
  function next(sample: number): ChainState {
    turnState = accumulateTurnContent(turnState, {
      type: "text.delta",
      blockId: "streaming-text",
      timestamp: AT + sample,
      delta: "a",
    });
    return {
      ...state,
      live: {
        ...state.live,
        blocks: turnState.blocks,
        blocksVersion: turnState.blocksVersion,
        timestamp: AT + sample,
      },
    };
  }
  return { pass, driver, next };
}

function measureReads(input: ChainCase) {
  const { pass, driver, next } = mountChain(input, true);
  const update = next(10);
  const planning = vi.spyOn(rowProjection, "planAssistantTurnRows");
  driver.rerender(update);
  const plans = planning.mock.calls.length;
  planning.mockRestore();
  expect(driver.result.current.lines.size).toBe(
    input.history === "outside" && input.mode !== "detailed-bot" ? 1 : 0,
  );
  driver.unmount();
  return { passes: pass, plans };
}

function measureTime(input: ChainCase): number {
  const { driver, next } = mountChain(input, false);
  const durations: number[] = [];
  const samples = input.rowCount === 300 ? 120 : 30;
  for (let sample = 1; sample <= samples; sample += 1) {
    const update = next(sample);
    const start = performance.now();
    driver.rerender(update);
    if (sample > WARM_SAMPLES) durations.push(performance.now() - start);
  }
  driver.unmount();
  durations.sort((a, b) => a - b);
  const middle = durations.length / 2;
  return (durations[middle - 1] + durations[middle]) / 2;
}

describe("chat drawing per streamed token", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it.each(cases())(
    "$mode $history rows=$rowCount persisted=$persisted",
    (scenario) => {
      const { passes, plans } = measureReads(scenario);
      const medianMilliseconds = measureTime(scenario);
      process.stdout.write(
        JSON.stringify({ ...scenario, passes, plans, medianMilliseconds }) +
          "\n",
      );
      if (scenario.mode === "focused-bot" && !scenario.persisted) {
        expect(passes).toEqual(zeroPasses());
        expect(plans).toBe(0);
        return;
      }
      expect(plans).toBe(1);
      expect(passes.source).toBeLessThanOrEqual(
        scenario.persisted ? 7 * (scenario.rowCount + 1) : 0,
      );
      expect(passes.activity).toBe(
        scenario.mode === "detailed-bot"
          ? 0
          : scenario.rowCount + Number(scenario.mode === "worker-detailed"),
      );
      expect(passes.drawing).toBeLessThanOrEqual(
        (scenario.rowCount + 1) * (scenario.history === "outside" ? 9 : 5) + 2,
      );
    },
  );
});
