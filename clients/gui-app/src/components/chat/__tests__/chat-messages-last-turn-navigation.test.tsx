import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTileMinimapStore } from "@/stores/tile-minimap";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  enableLegendListBrowserScrollEvents,
  ITEM_HEIGHT_PX,
  setLegendListMessageRowHeightOverrides,
  setLegendListScrollContainerScrollHeightOverride,
  setLegendListSyntheticScrollEventsEnabled,
} from "./legend-list-test-environment";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  scene,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

/**
 * Integrated regression for picking a short last turn while already at the
 * strict bottom (`0 px` move) and starting or continuing a reply stream within
 * `1.5 s` (`SCROLL_END_MAX_MS`).
 */

const VIEWPORT_WIDTH_PX = 800;
const VIEWPORT_HEIGHT_PX = 700;
/** The list's header and footer, one each. */
const SPACER_PX = 40;
/** The composer overlay these scenes mount, which the list adds as end inset. */
const COMPOSER_INSET_PX = 80;
/** Everything in the scroll height that is not a row. */
const NON_ROW_PX = 2 * SPACER_PX + COMPOSER_INSET_PX;
const TURN_COUNT = 5;

interface ObservedResizeObserver extends ResizeObserver {
  readonly callback: ResizeObserverCallback;
  readonly observed: Set<Element>;
}

// Never emptied between tests: the list constructs one ResizeObserver for its
// module's lifetime, so a later test reaches it only through this record of it.
const resizeObservers: ObservedResizeObserver[] = [];

class ControllableResizeObserver implements ObservedResizeObserver {
  readonly callback: ResizeObserverCallback;
  readonly observed = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    resizeObservers.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }
}

function fireObservedResize(): void {
  for (const observer of [...resizeObservers]) {
    const entries: ResizeObserverEntry[] = [];
    for (const target of observer.observed) {
      if (!(target instanceof HTMLElement)) continue;
      const height = target.getBoundingClientRect().height;
      entries.push({
        target,
        contentRect: new DOMRectReadOnly(0, 0, VIEWPORT_WIDTH_PX, height),
        borderBoxSize: [{ inlineSize: VIEWPORT_WIDTH_PX, blockSize: height }],
        contentBoxSize: [{ inlineSize: VIEWPORT_WIDTH_PX, blockSize: height }],
        devicePixelContentBoxSize: [
          { inlineSize: VIEWPORT_WIDTH_PX, blockSize: height },
        ],
      });
    }
    observer.callback(entries, observer);
  }
}

/** The list learns its header, footer and row sizes only from these reports. */
function expectListSizesObserved(): void {
  const heights = resizeObservers.flatMap((observer) =>
    Array.from(
      observer.observed,
      (target) => target.getBoundingClientRect().height,
    ),
  );
  expect(heights).toContain(SPACER_PX);
  expect(heights).toContain(ITEM_HEIGHT_PX);
}

function clampDomScrollTop(scrollNode: HTMLElement): void {
  const maxScroll = Math.max(0, scrollNode.scrollHeight - VIEWPORT_HEIGHT_PX);
  if (scrollNode.scrollTop > maxScroll) {
    scrollNode.scrollTop = maxScroll;
  }
}

function buildTurns(lastParagraphs: number, streaming: boolean): ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let turn = 0; turn < TURN_COUNT; turn += 1) {
    const userIndex = turn * 2;
    const assistantIndex = userIndex + 1;
    const isLast = turn === TURN_COUNT - 1;
    rows.push(
      userRow(userIndex, `Question ${String(turn)}`, 1_000 + userIndex),
    );
    rows.push(
      proseRow(
        assistantIndex,
        Array.from(
          { length: isLast ? lastParagraphs : 1 },
          (_unused, line) => `Reply ${String(turn)} line ${String(line + 1)}.`,
        ).join("\n"),
        1_000 + assistantIndex,
        isLast && streaming,
      ),
    );
  }
  return rows;
}

function pickLastTurnInRail(): void {
  act(() => {
    fireEvent.mouseEnter(
      screen.getByRole("group", { name: "Message minimap controls" }),
    );
  });
  const items = screen
    .getByTestId("chat-turn-minimap-card")
    .querySelectorAll<HTMLElement>("[data-minimap-list-row]");
  const last = Array.from(items).at(-1);
  if (last === undefined) throw new Error("turn rail rendered no items");
  act(() => {
    fireEvent.click(last);
  });
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
  installOldHistoryEnvironment();
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  useTileMinimapStore.setState({ targetsByTileInstanceId: {} });
});

describe("picking a short last turn at the tail before or during streaming", () => {
  it("ends the 0 px free navigation at once and keeps following a stream that starts within 1.5 s", async () => {
    setLegendListSyntheticScrollEventsEnabled(false);
    enableLegendListBrowserScrollEvents();

    const lastMessageId = `message-${String(TURN_COUNT * 2 - 1)}`;
    const baseOtherRowsPx = (TURN_COUNT * 2 - 1) * ITEM_HEIGHT_PX;
    const applyHeight = (height: number): void => {
      setLegendListMessageRowHeightOverrides(
        new Map([[lastMessageId, height]]),
      );
      setLegendListScrollContainerScrollHeightOverride(
        NON_ROW_PX + baseOtherRowsPx + height,
      );
    };
    applyHeight(ITEM_HEIGHT_PX);

    const view = mount({
      ...scene(null, buildTurns(1, false)),
      courierSkin: false,
    });
    act(() => {
      fireObservedResize();
    });
    await settle();
    expectListSizesObserved();

    const scrollNode = screen.getByTestId("chat-messages-scroll");
    expect(scrollNode.dataset.scrollMode).toBe("following-end");
    expect(screen.queryByRole("button", { name: "Scroll to end" })).toBeNull();
    const initialMaxScroll = scrollNode.scrollHeight - VIEWPORT_HEIGHT_PX;
    expect(
      Math.abs(scrollNode.scrollTop - initialMaxScroll),
    ).toBeLessThanOrEqual(1);

    // Pick the short last turn: target is clamped to maxScroll (0 px move).
    pickLastTurnInRail();
    await advanceLegendListFrames(2);
    expect(scrollNode.dataset.scrollMode).toBe("following-end");

    // Within 1.5 s (at 400 ms), a reply starts streaming: first tick transitions
    // to streaming (-4 px clamp, as observed in CI at 641 ms), then +28 px lines
    // arrive every 40 ms with occasional 64 ms frame gaps under load.
    await advanceLegendListTime(400);

    act(() => {
      applyHeight(ITEM_HEIGHT_PX - 4);
      view.update({ messages: buildTurns(1, true) });
      fireObservedResize();
      scrollNode.scrollTop = scrollNode.scrollHeight - VIEWPORT_HEIGHT_PX;
    });
    await advanceLegendListTime(78);

    for (let step = 1; step <= 16; step += 1) {
      act(() => {
        applyHeight(ITEM_HEIGHT_PX - 4 + step * 28);
        view.update({ messages: buildTurns(1 + step, true) });
        fireObservedResize();
      });
      await advanceLegendListTime(step % 2 === 0 ? 64 : 40);
    }

    act(() => {
      view.update({ messages: buildTurns(17, false) });
      fireObservedResize();
    });
    await settle();

    const finalMaxScroll = scrollNode.scrollHeight - VIEWPORT_HEIGHT_PX;
    expect(scrollNode.dataset.scrollMode).toBe("following-end");
    expect(screen.queryByRole("button", { name: "Scroll to end" })).toBeNull();
    expect(Math.abs(scrollNode.scrollTop - finalMaxScroll)).toBeLessThanOrEqual(
      1,
    );
  });

  it("keeps following when the short last turn is picked mid-stream with nothing to scroll", async () => {
    setLegendListSyntheticScrollEventsEnabled(false);
    enableLegendListBrowserScrollEvents();

    const lastMessageId = `message-${String(TURN_COUNT * 2 - 1)}`;
    const baseOtherRowsPx = (TURN_COUNT * 2 - 1) * ITEM_HEIGHT_PX;
    const applyHeight = (height: number): void => {
      setLegendListMessageRowHeightOverrides(
        new Map([[lastMessageId, height]]),
      );
      setLegendListScrollContainerScrollHeightOverride(
        NON_ROW_PX + baseOtherRowsPx + height,
      );
    };
    applyHeight(ITEM_HEIGHT_PX);

    const view = mount({
      ...scene(null, buildTurns(1, true)),
      courierSkin: false,
    });
    act(() => {
      fireObservedResize();
    });
    await settle();
    expectListSizesObserved();

    const scrollNode = screen.getByTestId("chat-messages-scroll");
    expect(scrollNode.dataset.scrollMode).toBe("following-end");

    // Commit a streaming growth right before picking the short last turn so
    // LegendList is settling a data change and the stream keeps growing across
    // the navigation's settle and follow-up reissue window.
    act(() => {
      applyHeight(ITEM_HEIGHT_PX + 28);
      view.update({ messages: buildTurns(2, true) });
      fireObservedResize();
    });
    pickLastTurnInRail();

    for (let step = 3; step <= 12; step += 1) {
      await advanceLegendListTime(24);
      act(() => {
        applyHeight(ITEM_HEIGHT_PX + (step - 1) * 28);
        view.update({ messages: buildTurns(step, true) });
        fireObservedResize();
      });
    }

    act(() => {
      view.update({ messages: buildTurns(12, false) });
      fireObservedResize();
      clampDomScrollTop(scrollNode);
    });
    await settle();
    const finalMaxScroll = scrollNode.scrollHeight - VIEWPORT_HEIGHT_PX;
    expect(scrollNode.dataset.scrollMode).toBe("following-end");
    expect(screen.queryByRole("button", { name: "Scroll to end" })).toBeNull();
    expect(Math.abs(scrollNode.scrollTop - finalMaxScroll)).toBeLessThanOrEqual(
      1,
    );
  });
});
