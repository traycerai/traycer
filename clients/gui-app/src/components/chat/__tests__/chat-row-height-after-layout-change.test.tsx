import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import * as rowHeights from "@/components/chat/chat-transcript-row-height-memory";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  rowOf,
  scene,
  settle,
  userRow,
  type Mounted,
} from "./chat-messages-old-history-helpers";
import {
  advanceLegendListFrames,
  ITEM_HEIGHT_PX,
  setLegendListMessageRowHeightOverrides,
  setLegendListViewportSize,
} from "./legend-list-test-environment";

/**
 * The list reports only the rows whose height changed, so after a layout
 * change the transcript must still know the height of every row that kept it.
 * The list keeps one resize observer for the whole page, so whether its
 * reports come before or after the transcript's own depends on whether a chat
 * was already drawn before this one.
 */

const WIDE_PX = 800;
const NARROW_PX = 500;
const VIEWPORT_HEIGHT_PX = 700;
const OLD_HEIGHT_PX = 333;
const NEW_HEIGHT_PX = 444;

/** The observers of the transcript's own width. */
const layoutObservers = new Set<DeliverableResizeObserver>();

class TrackedResizeObserver extends DeliverableResizeObserver {
  override observe(target: Element): void {
    super.observe(target);
    if (target.hasAttribute("data-chat-transcript")) layoutObservers.add(this);
  }
}

/** Delivers sizes as the browser does, observer by observer. */
function deliverSizes(first: "layout" | "reports"): void {
  const { instances } = DeliverableResizeObserver;
  const ordered = [...instances].sort((a, b) => {
    const layoutFirst =
      Number(layoutObservers.has(b)) - Number(layoutObservers.has(a));
    return first === "layout" ? layoutFirst : -layoutFirst;
  });
  instances.clear();
  for (const observer of ordered) instances.add(observer);
  act(() => {
    DeliverableResizeObserver.deliver();
  });
}

/** What reached the height memory, in order. */
const calls: string[] = [];

function watchHeightMemory(): void {
  const create = rowHeights.createChatTranscriptRowHeightMemory;
  vi.spyOn(
    rowHeights,
    "createChatTranscriptRowHeightMemory",
  ).mockImplementation(() => {
    const memory = create();
    return {
      ...memory,
      observeLayoutBasis: (basis) => {
        calls.push(`width ${String(basis.width)}`);
        calls.push(`font size ${String(basis.fontSizePx)}`);
        return memory.observeLayoutBasis(basis);
      },
      recordMeasuredHeight: (input) => {
        calls.push(`${input.rowId} ${String(input.height)}`);
        memory.recordMeasuredHeight(input);
      },
    };
  });
}

function rowsOf(count: number): readonly ChatMessage[] {
  return Array.from({ length: count }, (_, at) =>
    proseRow(at, `Reply ${String(at)}.`, 1_000 + at, false),
  );
}

/** A reply of five texts, which the list draws as five items. */
function turnInParts(index: number): ChatMessage {
  return {
    ...proseRow(index, "", 1_000 + index, false),
    segments: Array.from({ length: 5 }, (_, at) => ({
      id: `text-${String(at)}`,
      kind: "text" as const,
      markdown: `Part ${String(at)}.`,
      isStreaming: false,
    })),
  };
}

function partKeys(rowId: string): readonly string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      `[data-message-id="${rowId}"][data-row-key]`,
    ),
    (part) => part.dataset.rowKey ?? "",
  );
}

function windowWithout(
  rows: readonly ChatMessage[],
  unloaded: string | null,
): TranscriptWindow {
  return windowOf({
    rowCount: rows.length,
    spans: rows.flatMap((row, ordinal) =>
      row.id === unloaded ? [] : [span(ordinal, [row.id])],
    ),
    skeleton: rows.map((row) => skeletonEntry(row.id)),
    skeletonComplete: true,
    invalidated: false,
  });
}

function setHeight(rowId: string, height: number): void {
  setLegendListMessageRowHeightOverrides(new Map([[rowId, height]]));
}

async function draw(rows: readonly ChatMessage[]): Promise<Mounted> {
  const mounted = mount({
    ...scene(null, rows),
    courierSkin: false,
    transcriptWindow: windowWithout(rows, null),
  });
  deliverSizes("layout");
  await settle();
  return mounted;
}

async function narrow(first: "layout" | "reports"): Promise<void> {
  calls.length = 0;
  setLegendListViewportSize(NARROW_PX, VIEWPORT_HEIGHT_PX);
  deliverSizes(first);
  await settle();
}

async function unload(
  mounted: Mounted,
  rows: readonly ChatMessage[],
  rowId: string,
): Promise<void> {
  act(() => {
    mounted.update({
      messages: rows.filter((row) => row.id !== rowId),
      transcriptWindow: windowWithout(rows, rowId),
    });
  });
  await settle();
}

/** The height of the placeholder that stands in for the unloaded row. */
function heldHeight(): string {
  return screen.getByTestId("chat-transcript-placeholder-row").style.height;
}

async function scrollTo(top: number): Promise<void> {
  const scroller = screen.getByTestId("chat-messages-scroll");
  await act(async () => {
    fireEvent.wheel(scroller, { deltaY: top === 0 ? -120 : 120 });
    scroller.scrollTop = top;
    fireEvent.scroll(scroller);
    await advanceLegendListFrames(1);
    fireEvent(scroller, new Event("scrollend"));
  });
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", TrackedResizeObserver);
  installOldHistoryEnvironment();
  setLegendListViewportSize(WIDE_PX, VIEWPORT_HEIGHT_PX);
  watchHeightMemory();
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  vi.restoreAllMocks();
  layoutObservers.clear();
  calls.length = 0;
});

describe("the room held for a row after the transcript's layout changed", () => {
  // A row unloaded on screen leaves no placeholder. The chat opens at its
  // end, so this one is above the view.
  const rows = rowsOf(12);
  const rowId = rows[1].id;

  it("is the row's height when the new width left it the same", async () => {
    setHeight(rowId, OLD_HEIGHT_PX);
    const mounted = await draw(rows);
    await narrow("layout");
    await unload(mounted, rows, rowId);
    expect(heldHeight()).toBe(`${String(OLD_HEIGHT_PX)}px`);
  });

  it("is the new height when the list reports it after the width", async () => {
    setHeight(rowId, OLD_HEIGHT_PX);
    const mounted = await draw(rows);
    setHeight(rowId, NEW_HEIGHT_PX);
    await narrow("layout");
    const width = calls.findIndex((call) => call.startsWith("width"));
    const reported = calls.lastIndexOf(`${rowId} ${String(NEW_HEIGHT_PX)}`);
    expect(width).toBeGreaterThanOrEqual(0);
    expect(reported).toBeGreaterThan(width);
    await unload(mounted, rows, rowId);
    expect(heldHeight()).toBe(`${String(NEW_HEIGHT_PX)}px`);
    act(() => {
      mounted.update({
        messages: rows,
        transcriptWindow: windowWithout(rows, null),
      });
    });
    await settle();
    expect(rowOf(rowId)).not.toBeNull();
    await unload(mounted, rows, rowId);
    expect(heldHeight()).toBe(`${String(NEW_HEIGHT_PX)}px`);
  });

  it("is the new height when the list reports it before the width", async () => {
    setHeight(rowId, OLD_HEIGHT_PX);
    const mounted = await draw(rows);
    setHeight(rowId, NEW_HEIGHT_PX);
    await narrow("reports");
    const width = calls.findIndex((call) => call.startsWith("width"));
    const reported = calls.indexOf(`${rowId} ${String(NEW_HEIGHT_PX)}`);
    expect(reported).toBeGreaterThanOrEqual(0);
    expect(width).toBeGreaterThan(reported);
    await unload(mounted, rows, rowId);
    expect(heldHeight()).toBe(`${String(NEW_HEIGHT_PX)}px`);
  });

  it("is the row's height when it was off screen during the change and drawn again the same", async () => {
    const many = rowsOf(60);
    const away = many[48].id;
    const awayTop = 48 * ITEM_HEIGHT_PX;
    setHeight(away, OLD_HEIGHT_PX);
    const mounted = await draw(many);
    await scrollTo(awayTop);
    expect(calls).toContain(`${away} ${String(OLD_HEIGHT_PX)}`);
    await scrollTo(0);
    expect(rowOf(away)).toBeNull();
    await narrow("layout");
    await scrollTo(awayTop);
    deliverSizes("layout");
    await settle();
    expect(rowOf(away)).not.toBeNull();
    expect(calls).not.toContain(`${away} ${String(OLD_HEIGHT_PX)}`);
    await scrollTo(0);
    await unload(mounted, many, away);
    await scrollTo(awayTop);
    expect(heldHeight()).toBe(`${String(OLD_HEIGHT_PX)}px`);
  });

  it("is the row's height when a new text size left it the same", async () => {
    const { uiFontSize } = useSettingsStore.getState();
    onTestFinished(() => {
      void useSettingsStore.setState({ uiFontSize });
    });
    setHeight(rowId, OLD_HEIGHT_PX);
    const mounted = await draw(rows);
    calls.length = 0;
    act(() => {
      void useSettingsStore.setState({ uiFontSize: uiFontSize + 2 });
    });
    await settle();
    expect(calls).toContain(`font size ${String(uiFontSize + 2)}`);
    await unload(mounted, rows, rowId);
    expect(heldHeight()).toBe(`${String(OLD_HEIGHT_PX)}px`);
  });

  it("is the row's height when the minimap's rail appears beside it", async () => {
    const showMinimap = (shown: "hidden" | "shown"): void => {
      useLayoutStore.getState().setRegionValues("minimap", { shown });
    };
    // The rail draws only the person's messages.
    const withQuestion = [userRow(0, "Question", 1_000), ...rows.slice(1)];
    showMinimap("hidden");
    setHeight(rowId, OLD_HEIGHT_PX);
    const mounted = await draw(withQuestion);
    calls.length = 0;
    act(() => showMinimap("shown"));
    await settle();
    const railRoomPx = 2.25 * useSettingsStore.getState().uiFontSize;
    expect(calls).toContain(`width ${String(WIDE_PX - railRoomPx)}`);
    await unload(mounted, withQuestion, rowId);
    expect(heldHeight()).toBe(`${String(OLD_HEIGHT_PX)}px`);
  });

  it("adds up the parts of a long turn when only some of them changed", async () => {
    const many = rowsOf(60).with(48, turnInParts(48));
    const turnId = many[48].id;
    const turnTop = 48 * ITEM_HEIGHT_PX;
    // The list doesn't report a first height that equals its estimate.
    const partHeight = ITEM_HEIGHT_PX + 10;
    setHeight(turnId, partHeight);
    const mounted = await draw(many);
    await scrollTo(turnTop);
    deliverSizes("layout");
    await settle();
    const keys = partKeys(turnId);
    expect(keys).toHaveLength(5);
    setLegendListMessageRowHeightOverrides(
      new Map([
        [turnId, partHeight],
        [keys[1], OLD_HEIGHT_PX],
        [keys[2], NEW_HEIGHT_PX],
      ]),
    );
    await narrow("layout");
    await scrollTo(0);
    await unload(mounted, many, turnId);
    await scrollTo(turnTop);
    const total = OLD_HEIGHT_PX + NEW_HEIGHT_PX + 3 * partHeight;
    expect(heldHeight()).toBe(`${String(total)}px`);
  });
});
