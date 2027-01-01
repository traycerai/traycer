import type { LegendListRef } from "@legendapp/list/react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useCallback, useRef, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatTimeline } from "@/components/chat/chat-timeline";
import { ChatTurnMinimap } from "@/components/chat/chat-turn-minimap";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  useTileMinimapStore,
  type TileMinimapAdapter,
} from "@/stores/tile-minimap";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  assistantModel,
  userModel,
  windowWith,
} from "@/components/chat/__tests__/chat-turn-minimap-test-fixtures";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  setLegendListMessageRowHeightOverrides,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";

const EMPTY_BACKGROUND_TOOL_BLOCK_IDS: ReadonlySet<string> = new Set();
const TILE_INSTANCE_ID = "tile-minimap-layout-refresh";

const Q1_ID = "q-1";
const R1_ID = "r-1";
const Q2_ID = "q-2";
const R2_ID = "r-2";
const R3_ID = "r-3";
const R4_ID = "r-4";

function hydratedRow(
  ordinal: number,
  model: ChatMessageModel,
): TranscriptListRow {
  return {
    kind: "hydrated",
    key: model.id,
    ordinal,
    model,
    part: null,
  };
}

function makeRows(replyOneContent: string): ReadonlyArray<TranscriptListRow> {
  return [
    hydratedRow(0, userModel(Q1_ID, "First question")),
    hydratedRow(1, assistantModel(R1_ID, replyOneContent)),
    hydratedRow(2, userModel(Q2_ID, "Second question")),
    hydratedRow(3, assistantModel(R2_ID, "Second reply")),
    hydratedRow(4, assistantModel(R3_ID, "Third reply")),
    hydratedRow(5, assistantModel(R4_ID, "Fourth reply")),
  ];
}

function activeTickMessageId(): string | null {
  return (
    document
      .querySelector(
        '[data-testid="chat-turn-minimap-tick"][data-active="true"]',
      )
      ?.getAttribute("data-message-id") ?? null
  );
}

function registeredAdapter(): TileMinimapAdapter {
  const adapter =
    useTileMinimapStore.getState().targetsByTileInstanceId[TILE_INSTANCE_ID]
      ?.adapter;
  if (adapter === undefined) throw new Error("no minimap adapter registered");
  return adapter;
}

interface HarnessProps {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly onSelect: (messageId: string) => void;
}

/**
 * Mirrors ChatMessages's wiring between ChatTimeline and ChatTurnMinimap with
 * stable ref objects across rerenders, so the post-layout refresh depends on
 * ChatTurnMinimap's own effect dependencies rather than incidental ref churn.
 */
function TimelineWithMinimap({
  rows,
  transcriptWindow,
  onSelect,
}: HarnessProps): ReactElement {
  const listRef = useRef<LegendListRef | null>(null);
  const listStartRef = useRef<number>(0);
  const atEndRef = useRef<boolean>(false);
  const topOffsetAdjustmentRef = useRef<number>(0);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const inViewRefreshRef = useRef<() => void>(() => undefined);

  const getMessageActions = useCallback(() => null, []);
  const onScroll = useCallback((): void => {
    inViewRefreshRef.current();
  }, []);
  const onItemSizeChanged = useCallback((): void => {
    inViewRefreshRef.current();
  }, []);
  const onListMetricsChange = useCallback(
    (metrics: { readonly topOffsetAdjustment: number }): void => {
      topOffsetAdjustmentRef.current = metrics.topOffsetAdjustment;
    },
    [],
  );
  const onRailDrawsChange = useCallback((): void => undefined, []);

  return (
    <TileMinimapScope tileInstanceId={TILE_INSTANCE_ID}>
      <div ref={viewportRef} className="relative h-full w-full">
        <ChatTimeline
          oldHistory={null}
          rows={rows}
          taskTitle="minimap layout refresh"
          backgroundToolBlockIds={EMPTY_BACKGROUND_TOOL_BLOCK_IDS}
          getMessageActions={getMessageActions}
          nextStepActions={null}
          listRef={listRef}
          initialScrollAtEnd={false}
          isTranscriptWindowInvalidated={false}
          className="h-full"
          onScroll={onScroll}
          onItemSizeChanged={onItemSizeChanged}
          onListMetricsChange={onListMetricsChange}
        />
        <ChatTurnMinimap
          picture={null}
          rows={rows}
          listStartRef={listStartRef}
          transcriptWindow={transcriptWindow}
          teammateChat={false}
          listRef={listRef}
          atEndRef={atEndRef}
          topOffsetAdjustmentRef={topOffsetAdjustmentRef}
          viewportRef={viewportRef}
          bottomInset={0}
          inViewRefreshRef={inViewRefreshRef}
          onSelect={onSelect}
          shown
          side="right"
          onRailDrawsChange={onRailDrawsChange}
        />
      </div>
    </TileMinimapScope>
  );
}

describe("ChatTurnMinimap post-layout refresh when a reply grows", () => {
  beforeEach(() => {
    installLegendListViewportMetrics();
    installLegendListTestClock();
  });

  afterEach(() => {
    cleanup();
    restoreLegendListTestClock();
    useTileMinimapStore.setState({ targetsByTileInstanceId: {} });
  });

  it.each([
    { name: "windowed line (new transcriptWindow)", windowed: true },
    { name: "legacy line (transcriptWindow: null)", windowed: false },
  ] as const)(
    "moves the active tick, tile-bar snapshot and Enter target to Q1 when R1 pushes Q2 offscreen ($name)",
    async ({ windowed }) => {
      setLegendListMessageRowHeightOverrides(
        new Map<string, number>([
          [Q1_ID, 40],
          [R1_ID, 90],
          [Q2_ID, 120],
          [R2_ID, 200],
          [R3_ID, 200],
          [R4_ID, 200],
        ]),
      );

      const onSelect = vi.fn<(messageId: string) => void>();
      const initialRows = makeRows("Short initial reply.");
      const view = render(
        <TimelineWithMinimap
          rows={initialRows}
          transcriptWindow={windowed ? windowWith([]) : null}
          onSelect={onSelect}
        />,
      );

      await settleLegendList();

      // At scroll 0 in a 700 px viewport, Q1 (40 px) and Q2 (120 px) are both
      // visible, so Q2 wins by overlap.
      expect(activeTickMessageId()).toBe(Q2_ID);
      expect(registeredAdapter().getSnapshot().currentIndex).toBe(1);

      // R1 grows to 800 px under a new window/rows without scrolling, pushing
      // Q2 past the 700 px viewport while every turn key and span stays fixed.
      setLegendListMessageRowHeightOverrides(
        new Map<string, number>([
          [Q1_ID, 40],
          [R1_ID, 800],
          [Q2_ID, 120],
          [R2_ID, 200],
          [R3_ID, 200],
          [R4_ID, 200],
        ]),
      );
      const tallerRows = makeRows(
        "Longer reply that pushes the second question below the 700 px viewport.",
      );
      act(() => {
        view.rerender(
          <TimelineWithMinimap
            rows={tallerRows}
            transcriptWindow={windowed ? windowWith([]) : null}
            onSelect={onSelect}
          />,
        );
      });

      await settleLegendList();

      expect(activeTickMessageId()).toBe(Q1_ID);
      expect(registeredAdapter().getSnapshot().currentIndex).toBe(0);

      const hitStrip = screen.getByTestId("chat-turn-minimap-hit-strip");
      act(() => {
        fireEvent.focus(hitStrip);
        fireEvent.keyDown(hitStrip, { key: "Enter" });
      });

      expect(onSelect).toHaveBeenCalledWith(Q1_ID);
    },
  );

  it("keeps the marker on the turn being read in the commit that lists older turns above it", async () => {
    const rows = makeRows("Short initial reply.");
    const view = render(
      <TimelineWithMinimap
        rows={rows}
        transcriptWindow={windowWith([])}
        onSelect={() => undefined}
      />,
    );
    await settleLegendList();
    const reading = activeTickMessageId();
    expect(reading).not.toBeNull();

    act(() => {
      view.rerender(
        <TimelineWithMinimap
          rows={[
            hydratedRow(0, userModel("q-older-1", "Older question")),
            hydratedRow(1, userModel("q-older-2", "Another older question")),
            ...rows,
          ]}
          transcriptWindow={windowWith([])}
          onSelect={() => undefined}
        />,
      );
    });

    // Before the next frame's refresh reads the new layout.
    expect(activeTickMessageId()).toBe(reading);
  });
});
