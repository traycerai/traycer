import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  type RenderResult,
  screen,
} from "@testing-library/react";
import { afterEach, expect, vi } from "vitest";
import type { CommGraphAgentOpener } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphForeignEndAmong,
  commGraphPairId,
  commGraphPairRows,
  type CommGraphPairRows,
} from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphCursorForEvent,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import { useCommGraphRowOpenStore } from "@/stores/epics/comm-graph-row-open-store";
import {
  DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX,
  useCommGraphPanelStore,
} from "@/stores/epics/comm-graph-panel-store";
import type { ReactNode } from "react";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

/**
 * Every link surface of the panel reaches the external-link bridge mutation, which
 * needs a `QueryClientProvider` above it.
 */
export function render(ui: ReactNode): RenderResult {
  return renderUi(ui, { wrapper: WithTestQueryClient });
}

export function event(
  overrides: Partial<CommGraphEvent> & {
    readonly id: number;
    readonly timestamp: number;
  },
): CommGraphEvent {
  return {
    hostId: "host-a",
    kind: "a2a_message",
    senderAgentId: "a",
    receiverAgentId: "b",
    responseId: "r1",
    inReplyTo: null,
    expectReply: false,
    messageText: "hello",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    ...overrides,
  };
}

export const AGENT_NAMES: ReadonlyMap<string, string> = new Map([
  ["a", "Orchestrator"],
  ["b", "Reviewer"],
]);

export const FOREIGN_END_OF = commGraphForeignEndAmong(new Set(["a", "b"]));
export const HELD = heldFeedOf({});
export const HELD_LOADING = heldFeedOf({ state: "loading" });

/** A link for each agent that has a name here. */
export function openerTo(
  open: (agentId: string) => void,
): CommGraphAgentOpener {
  return (agentId) => (AGENT_NAMES.has(agentId) ? () => open(agentId) : null);
}

/** The rows `a` and `b` sent each other, as the panel is handed them. */
export function pairOfAB(
  events: ReadonlyArray<CommGraphEvent>,
): CommGraphPairRows {
  const pair = commGraphPairRows(
    events,
    new Set(["a", "b"]),
    commGraphPairId("a", "b"),
    commGraphForeignEndAmong(new Set(["a", "b"])),
  );
  if (pair === null) throw new Error("expected a pair");
  return pair;
}

/** Call once in each suite of the panel. */
export function cleanUpPanelAfterEach(): void {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    // Row expansion is module-global and keyed by `hostId:id`, which every test
    // here reuses - leave it set and the next test starts pre-expanded.
    useCommGraphRowOpenStore.setState({ openRowKeysByEpicId: {} });
    // The panel width is module-global and persisted; a width committed by one
    // test must not leak into the next.
    useCommGraphPanelStore.setState({
      panelWidthPx: DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX,
    });
  });
}

export function messageRows(): ReadonlyArray<HTMLElement> {
  const list = findEventList();
  if (list !== null) {
    const found: HTMLElement[] = [];
    for (const child of Array.from(list.children)) {
      if (
        child instanceof HTMLElement &&
        child.dataset.testid?.startsWith("comm-graph-detail-row-") === true
      ) {
        found.push(child);
      }
    }
    if (found.length > 0) return found;
  }
  return screen.getAllByTestId(/^comm-graph-detail-row-/u);
}

/** A pair's rows numbered `from` to `to`, oldest first. */
export function numberedEvents(from: number, to: number): CommGraphEvent[] {
  return Array.from({ length: to - from + 1 }, (_unused, index) =>
    event({ id: from + index, timestamp: from + index }),
  );
}

/** A ready feed whose rows stand at `position`. */
export function heldAt(position: CommGraphTimeCursor | null) {
  return heldFeedOf({ position });
}

/** The play position on the row numbered `id`. */
export function cursorOn(id: number): CommGraphTimeCursor {
  return commGraphCursorForEvent(event({ id, timestamp: id }));
}

/** The person's own move of the play position. */
export function jumpTo(cursor: CommGraphTimeCursor | null): void {
  act(() => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursor);
  });
}

/** Asserts the drawn rows are exactly those of `events`, in that order. */
export function expectDrawnRows(events: ReadonlyArray<CommGraphEvent>): void {
  expect(messageRows().map((row) => row.dataset.testid)).toEqual(
    events.map((row) => `comm-graph-detail-row-host-a-${row.id}`),
  );
}

/** Asserts the drawn rows are exactly `from` to `to`, in that order. */
export function expectDrawn(from: number, to: number): void {
  expectDrawnRows(numberedEvents(from, to));
}

export const LIST_HEIGHT = 400;
export const ROW_HEIGHT = 20;
const LIST_TEST_ID = "comm-graph-thread-panel-events";

let cachedEventList: HTMLElement | null = null;

export function findEventList(): HTMLElement | null {
  if (cachedEventList !== null && cachedEventList.isConnected) {
    return cachedEventList;
  }
  const panel = document.body.firstElementChild?.firstElementChild;
  if (panel instanceof HTMLElement) {
    for (const child of Array.from(panel.children)) {
      if (
        child instanceof HTMLElement &&
        child.dataset.testid === LIST_TEST_ID
      ) {
        cachedEventList = child;
        return child;
      }
    }
  }
  cachedEventList = null;
  return null;
}

export function eventList(): HTMLElement {
  const found = findEventList();
  if (found !== null) return found;
  const queried = screen.getByTestId(LIST_TEST_ID);
  cachedEventList = queried;
  return queried;
}

/** A message the layout below finds too long for its preview. */
export const WRAPPING_TEXT = "wraps past its preview";

/**
 * jsdom has no layout. This gives the list a view `LIST_HEIGHT` tall over rows
 * stacked in their order and moved by `scrollTop`, which stays in range as a
 * browser's does. A row is `ROW_HEIGHT` tall, half of that without a text and
 * twice that once it has its toggle.
 */
const ZERO_RECT = DOMRect.fromRect({ height: 0 });
const LIST_RECT = DOMRect.fromRect({ height: LIST_HEIGHT });

export function layOutList(): void {
  const scrollTops = new WeakMap<Element, number>();
  let knownList: Element | null = null;
  const isList = (element: Element): boolean => {
    if (element === knownList) return true;
    if (
      element.tagName === "DIV" &&
      element.getAttribute("data-testid") === LIST_TEST_ID
    ) {
      knownList = element;
      return true;
    }
    return false;
  };
  const heightOfRow = (row: Element): number => {
    const isCollapsible =
      row instanceof HTMLElement
        ? row.dataset.collapsible
        : row.getAttribute("data-collapsible");
    if (isCollapsible === "true") return ROW_HEIGHT * 2;
    const isBare = isCollapsible === "false" && row.childElementCount === 1;
    return isBare ? ROW_HEIGHT / 2 : ROW_HEIGHT;
  };
  const heightOfRows = (list: Element): number => {
    const { children } = list;
    let total = 0;
    for (let index = 0; index < children.length; index += 1) {
      total += heightOfRow(children[index]);
    }
    return total;
  };
  const clampScrollTop = (held: number, totalHeight: number): number => {
    const furthest = Math.max(0, totalHeight - LIST_HEIGHT);
    return Math.min(furthest, Math.max(0, held));
  };
  const scrollTopOf = (element: Element): number => {
    const held = scrollTops.get(element) ?? 0;
    if (!isList(element)) return held;
    return clampScrollTop(held, heightOfRows(element));
  };
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(
    function (this: Element) {
      return scrollTopOf(this);
    },
  );
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
    this: Element,
    value: number,
  ) {
    scrollTops.set(this, value);
    scrollTops.set(this, scrollTopOf(this));
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(
    function (this: Element) {
      return isList(this) ? LIST_HEIGHT : 0;
    },
  );
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
    function (this: Element) {
      if (isList(this)) return heightOfRows(this);
      // A message's preview, the one other element measured this way.
      return this.textContent === WRAPPING_TEXT ? ROW_HEIGHT : 0;
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const list = this.parentElement;
      if (list === null || !isList(list)) {
        return isList(this) ? LIST_RECT : ZERO_RECT;
      }
      const { children } = list;
      let yBefore = 0;
      let rowHeight = 0;
      let totalHeight = 0;
      let seen = false;
      for (let index = 0; index < children.length; index += 1) {
        const child = children[index];
        const height = heightOfRow(child);
        if (child === this) {
          yBefore = totalHeight;
          rowHeight = height;
          seen = true;
        }
        totalHeight += height;
      }
      const scrollTop = clampScrollTop(scrollTops.get(list) ?? 0, totalHeight);
      return DOMRect.fromRect({
        y: (seen ? yBefore : totalHeight) - scrollTop,
        height: rowHeight,
      });
    },
  );
}

export function scrollList(scrollTop: number): void {
  const list = eventList();
  list.scrollTop = scrollTop;
  fireEvent.scroll(list);
}

export function findRowByTestId(testId: string): HTMLElement | null {
  const list = findEventList();
  if (list === null) return null;
  for (const child of Array.from(list.children)) {
    if (child instanceof HTMLElement && child.dataset.testid === testId) {
      return child;
    }
  }
  return null;
}

export function rowNumbered(id: number): HTMLElement {
  const testId = `comm-graph-detail-row-host-a-${id}`;
  return findRowByTestId(testId) ?? screen.getByTestId(testId);
}

/** Puts the drawn row numbered `id` at the top of the view. */
export function readAt(id: number): void {
  const list = eventList();
  scrollList(Array.from(list.children).indexOf(rowNumbered(id)) * ROW_HEIGHT);
}

/** Where the row numbered `id` starts, from the top of the view. */
export function placeOf(id: number): number {
  return (
    rowNumbered(id).getBoundingClientRect().top -
    eventList().getBoundingClientRect().top
  );
}

/** The `scrollTop` of a list scrolled to its newest row. */
export function bottomScrollTop(): number {
  return eventList().scrollHeight - LIST_HEIGHT;
}
