import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import * as rowHeights from "@/components/chat/chat-transcript-row-height-memory";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  rowOf,
  scene,
  settle,
  type Mounted,
} from "./chat-messages-old-history-helpers";
import {
  advanceLegendListFrames,
  setLegendListMessageRowHeightOverrides,
  setLegendListViewportSize,
} from "./legend-list-test-environment";

/**
 * A width change makes the transcript forget its row heights, while the list
 * reports only the rows whose height changed. A mounted row must still be
 * remembered at its real height, whichever of the two comes first: the list
 * keeps one resize observer for the whole page, so the order depends on
 * whether a chat was already drawn before this one.
 */

const WIDE_PX = 800;
const NARROW_PX = 500;
const VIEWPORT_HEIGHT_PX = 700;
const OLD_HEIGHT_PX = 333;
const NEW_HEIGHT_PX = 444;

/** The observers of the transcript's own width, which clear the heights. */
const layoutObservers = new Set<DeliverableResizeObserver>();

class TrackedResizeObserver extends DeliverableResizeObserver {
  override observe(target: Element): void {
    super.observe(target);
    if (target.hasAttribute("data-chat-transcript")) layoutObservers.add(this);
  }
}

/** Delivers sizes as the browser does, observer by observer. */
function deliverSizes(first: "clear" | "reports"): void {
  const { instances } = DeliverableResizeObserver;
  const ordered = [...instances].sort((a, b) => {
    const clears =
      Number(layoutObservers.has(b)) - Number(layoutObservers.has(a));
    return first === "clear" ? clears : -clears;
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
  deliverSizes("clear");
  await settle();
  return mounted;
}

async function narrow(first: "clear" | "reports"): Promise<void> {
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

describe("the room held for a row after the transcript's width changed", () => {
  // In a much shorter chat the unloaded row leaves no placeholder behind.
  const rows = rowsOf(12);
  const rowId = rows[1].id;

  it("is the row's height when the new width left it the same", async () => {
    setHeight(rowId, OLD_HEIGHT_PX);
    const mounted = await draw(rows);
    await narrow("clear");
    await unload(mounted, rows, rowId);
    expect(heldHeight()).toBe(`${String(OLD_HEIGHT_PX)}px`);
  });

  it("is the new height when the list reports it after the heights are cleared", async () => {
    setHeight(rowId, OLD_HEIGHT_PX);
    const mounted = await draw(rows);
    setHeight(rowId, NEW_HEIGHT_PX);
    await narrow("clear");
    const cleared = calls.findIndex((call) => call.startsWith("width"));
    const reported = calls.lastIndexOf(`${rowId} ${String(NEW_HEIGHT_PX)}`);
    expect(cleared).toBeGreaterThanOrEqual(0);
    expect(reported).toBeGreaterThan(cleared);
    await unload(mounted, rows, rowId);
    expect(heldHeight()).toBe(`${String(NEW_HEIGHT_PX)}px`);
  });

  it("is the new height when the list reports it before the heights are cleared", async () => {
    setHeight(rowId, OLD_HEIGHT_PX);
    const mounted = await draw(rows);
    setHeight(rowId, NEW_HEIGHT_PX);
    await narrow("reports");
    const cleared = calls.findIndex((call) => call.startsWith("width"));
    const reported = calls.indexOf(`${rowId} ${String(NEW_HEIGHT_PX)}`);
    expect(reported).toBeGreaterThanOrEqual(0);
    expect(cleared).toBeGreaterThan(reported);
    await unload(mounted, rows, rowId);
    expect(heldHeight()).toBe(`${String(NEW_HEIGHT_PX)}px`);
  });

  it("is not the old height of a row that was not drawn during the change", async () => {
    const many = rowsOf(60);
    const last = many[many.length - 1].id;
    setHeight(last, OLD_HEIGHT_PX);
    const mounted = await draw(many);
    expect(calls).toContain(`${last} ${String(OLD_HEIGHT_PX)}`);
    await scrollTo(0);
    expect(rowOf(last)).toBeNull();
    await narrow("clear");
    expect(calls).not.toContain(`${last} ${String(OLD_HEIGHT_PX)}`);
    await unload(mounted, many, last);
    await scrollTo(60 * 90);
    expect(heldHeight()).not.toBe(`${String(OLD_HEIGHT_PX)}px`);
  });
});
