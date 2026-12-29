/**
 * `StripSelectionTraveller`: the stand-in selected box that slides to the tab
 * you chose wears that tab's pane (`data-join-pane`) for the whole slide, read
 * LIVE through `useHeaderItemJoinPane`, which composes the rules the
 * destination's own resting box reads. Nothing about the pane is captured
 * when the slide starts: a draft's terminal panel can start, grow or retract
 * mid-flight, and the box it swaps for on landing must be the colour the
 * traveller already wears.
 *
 * This drives the real `useSelectionTravel` (the only thing that can start a
 * slide) and the real traveller, against stand-ins for the geometry jsdom does
 * not have: one fixed-width slot per strip item, a scroller wide enough to hold
 * them all, and animation frames the test steps by hand, so a flight stays in
 * the air for as long as a test needs it.
 */
import { Fragment, useCallback, useMemo, useRef, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  useLandingPaneAnchorStore,
  type LandingPanelCoverage,
} from "@/components/home/terminal-panel/landing-pane-anchor-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { SheetJoinBridge, SheetJoinScope } from "../sheet-join";
import { HORIZONTAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import { markClosingTabs } from "@/stores/tabs/strip-motion";
import { useStripScroller } from "../use-strip-scroller";
import { useSelectionTravel } from "../strip-selection-travel";
import { useStripExitGhosts, type StripExitGhost } from "../strip-exit-ghosts";
import { StripExitGhostSpacer } from "../strip-exit-ghost-spacer";
import { StripSelectionTraveller } from "../strip-selection-traveller";

const SLOT_WIDTH = 100;
const SLOT_HEIGHT = 36;
/** Wide enough that every slot is wholly in view. */
const SCROLLER_WIDTH = 1000;
let scrollerWidth = SCROLLER_WIDTH;
const FRAME_MS = 16;
/** A flight that has not landed after this many frames never will. */
const MAX_FRAMES = 600;
const JOIN_MEDIA_QUERY = "(min-width: 48rem)";

const TASK_A: TabRef = { kind: "epic", id: "tab-a" };
const TASK_B: TabRef = { kind: "epic", id: "tab-b" };
const TASK_C: TabRef = { kind: "epic", id: "tab-c" };
const TASK_D: TabRef = { kind: "epic", id: "tab-d" };
let selectedGeometryReads = 0;
let selectedItemToTrack: string | null = null;

function taskItem(ref: TabRef): StripItem {
  return { kind: "tab", id: tabItemId(ref), ref };
}

/** The frame the animation loop asked for and the test has not stepped yet. */
let pendingFrame: FrameRequestCallback | null = null;
let framesRequested = 0;

/**
 * jsdom measures every element at 0px, which puts every destination out of
 * view and so never starts a slide. A slot sits at its index in the strip.
 */
function measure(this: HTMLElement): DOMRect {
  if (this.dataset.stripAxis === "x") {
    return new DOMRect(0, 0, scrollerWidth, SLOT_HEIGHT);
  }
  const scroller = this.parentElement;
  if (
    scroller !== null &&
    (this.dataset.stripItemId !== undefined ||
      this.dataset.stripExitGhost !== undefined)
  ) {
    if (this.dataset.stripItemId === selectedItemToTrack) {
      selectedGeometryReads += 1;
    }
    let left = 0;
    for (const child of scroller.children) {
      if (child === this) break;
      if (!(child instanceof HTMLElement)) continue;
      if (child.dataset.stripItemId !== undefined) left += SLOT_WIDTH;
      if (child.dataset.stripExitGhost !== undefined) {
        left += Number.parseFloat(child.style.width) || 0;
      }
    }
    const width =
      this.dataset.stripExitGhost === undefined
        ? SLOT_WIDTH
        : Number.parseFloat(this.style.width) || 0;
    return new DOMRect(left - scroller.scrollLeft, 0, width, SLOT_HEIGHT);
  }
  return new DOMRect(0, 0, SCROLLER_WIDTH, SLOT_HEIGHT);
}

/** The strip's scroller, its traveller and its bridge, with the real travel hook. */
function Strip(props: {
  readonly items: ReadonlyArray<StripItem>;
  readonly activeItemId: string;
}): ReactNode {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const travellerRef = useRef<HTMLSpanElement | null>(null);
  const setScrollExtras = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node;
  }, []);
  const setScrollerRef = useStripScroller({
    axis: HORIZONTAL_STRIP_AXIS,
    activeItemId: props.activeItemId,
    itemCount: props.items.length,
    extraRef: setScrollExtras,
  });
  useSelectionTravel({
    scrollerRef,
    travellerRef,
    activeItemId: props.activeItemId,
    layoutItems: props.items,
  });
  const drawnItemsKey = useMemo(
    () => props.items.map((item) => item.id).join("\n"),
    [props.items],
  );
  const { ghosts, settleGhost } = useStripExitGhosts(
    scrollerRef,
    drawnItemsKey,
  );
  if (props.items.length === 0) return null;
  const ghostBefore = new Map<string | null, StripExitGhost>();
  for (const ghost of ghosts) ghostBefore.set(ghost.beforeAnchor, ghost);
  const renderGhost = (anchor: string | null): ReactNode => {
    const ghost = ghostBefore.get(anchor);
    return ghost === undefined ? null : (
      <StripExitGhostSpacer
        key={ghost.key}
        ghost={ghost}
        onSettled={settleGhost}
      />
    );
  };
  return (
    <SheetJoinScope>
      <div
        ref={setScrollerRef}
        data-testid="horizontal-strip-scroller"
        data-strip-axis="x"
        data-strip-edge="top"
      >
        <StripSelectionTraveller ref={travellerRef} />
        {props.items.map((item, index) => (
          <Fragment key={item.id}>
            {renderGhost(`item:${item.id}`)}
            <div
              role="tab"
              aria-selected={item.id === props.activeItemId}
              data-strip-item-id={item.id}
              data-slot-index={index}
            />
          </Fragment>
        ))}
        {renderGhost(null)}
      </div>
      <SheetJoinBridge edge="top" />
    </SheetJoinScope>
  );
}

/** The strip's items opened as tabs and the first of them active, not yet rendered. */
function seedStrip(refs: ReadonlyArray<TabRef>): ReadonlyArray<StripItem> {
  const items = refs.map(taskItem);
  act(() => {
    for (const ref of refs) {
      if (ref.kind === "epic") {
        useEpicCanvasStore
          .getState()
          .openEpicTabWithId(ref.id, `${ref.id}-epic`, ref.id);
      }
    }
    useTabsStore.setState({
      version: 2,
      items: [...items],
      activeItemId: items[0].id,
      stripOrder: [...refs],
      systemTabs: { history: null, settings: null },
    });
  });
  return items;
}

function newDraft(): TabRef {
  let id = "";
  act(() => {
    id = useLandingDraftStore.getState().createDraft(null);
  });
  return { kind: "draft", id };
}

/** Starts a slide from the first item to `destination`, and leaves it in the air. */
function startSlideTo(
  items: ReadonlyArray<StripItem>,
  destination: StripItem,
): { readonly rerender: (activeItemId: string) => void } {
  const view = render(<Strip items={items} activeItemId={items[0].id} />);
  const rerender = (activeItemId: string): void => {
    act(() => {
      view.rerender(<Strip items={items} activeItemId={activeItemId} />);
    });
  };
  rerender(destination.id);
  return { rerender };
}

function publish(draftId: string, coverage: LandingPanelCoverage | null): void {
  act(() => {
    useLandingPaneAnchorStore.getState().setPanelCoverage(draftId, coverage);
  });
}

function traveller(): HTMLElement {
  return screen.getByTestId("tab-selection-traveller");
}

function bridgePane(): string | null {
  return (
    document
      .querySelector('[data-sheet-join-bridge="top"]')
      ?.getAttribute("data-join-pane") ?? null
  );
}

/** Steps the animation loop until the flight lands, as a real run would. */
function flyUntilLanded(): void {
  act(() => {
    let now = performance.now();
    for (let frame = 0; frame < MAX_FRAMES; frame += 1) {
      const next = pendingFrame;
      if (next === null) return;
      pendingFrame = null;
      now += FRAME_MS;
      next(now);
    }
  });
}

beforeEach(() => {
  pendingFrame = null;
  framesRequested = 0;
  scrollerWidth = SCROLLER_WIDTH;
  selectedGeometryReads = 0;
  selectedItemToTrack = null;
  DeliverableResizeObserver.instances.clear();
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    measure,
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement): number {
      return this.dataset.stripAxis === "x" ? scrollerWidth : SCROLLER_WIDTH;
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function (this: HTMLElement): number {
      if (this.dataset.stripAxis !== "x") return SCROLLER_WIDTH;
      const count = this.querySelectorAll("[data-strip-item-id]").length;
      return Math.max(scrollerWidth, count * SLOT_WIDTH);
    },
  );
  // The shim answers every media query but a px width with `false`, and the
  // sheet join (so the slide) only exists from md.
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches(): boolean {
      return query === JOIN_MEDIA_QUERY;
    },
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    "requestAnimationFrame",
    (callback: FrameRequestCallback): number => {
      pendingFrame = callback;
      framesRequested += 1;
      return framesRequested;
    },
  );
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  // Unmounting the strip lands any flight still in the air.
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  DeliverableResizeObserver.instances.clear();
  useEpicDndStore.getState().dragEnded();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useLandingPaneAnchorStore.setState(
    useLandingPaneAnchorStore.getInitialState(),
    true,
  );
});

describe("the sliding selection box follows its destination's pane live", () => {
  it("is drawn joined in the destination's pane while it flies to a draft that shows no panel", () => {
    const draft = newDraft();
    const items = seedStrip([TASK_A, draft]);

    startSlideTo(items, items[1]);

    expect(framesRequested).toBe(1);
    expect(traveller().hidden).toBe(false);
    expect(traveller().getAttribute("data-sheet-joined")).toBe("top");
    expect(traveller().getAttribute("data-join-pane")).toBe("surface");
    expect(bridgePane()).toBe("surface");
  });

  it("moves to the canvas pane when the draft's panel goes full mid-flight, without restarting the flight", () => {
    const draft = newDraft();
    const items = seedStrip([TASK_A, draft]);
    startSlideTo(items, items[1]);
    const box = traveller();
    const left = box.style.left;
    expect(box.getAttribute("data-join-pane")).toBe("surface");

    publish(draft.id, "full");

    expect(traveller()).toBe(box);
    expect(box.hidden).toBe(false);
    expect(box.getAttribute("data-sheet-joined")).toBe("top");
    expect(box.getAttribute("data-join-pane")).toBe("canvas");
    expect(bridgePane()).toBe("canvas");
    // The same flight: no second one was launched and the box was not re-placed.
    expect(framesRequested).toBe(1);
    expect(box.style.left).toBe(left);
  });

  it("keeps the surface pane while the draft's panel only docks, and follows it retracting from full", () => {
    const draft = newDraft();
    const items = seedStrip([TASK_A, draft]);
    startSlideTo(items, items[1]);

    publish(draft.id, "docked");
    expect(traveller().getAttribute("data-join-pane")).toBe("surface");

    publish(draft.id, "full");
    expect(traveller().getAttribute("data-join-pane")).toBe("canvas");

    publish(draft.id, null);
    expect(traveller().getAttribute("data-join-pane")).toBe("surface");
    expect(bridgePane()).toBe("surface");
    expect(framesRequested).toBe(1);
  });

  it("is drawn in the canvas pane from its first frame when the draft's panel already covers the page", () => {
    const draft = newDraft();
    const items = seedStrip([TASK_A, draft]);
    publish(draft.id, "full");

    startSlideTo(items, items[1]);

    expect(traveller().getAttribute("data-join-pane")).toBe("canvas");
    expect(bridgePane()).toBe("canvas");
  });

  it("is not moved by another draft's panel", () => {
    const other = newDraft();
    const draft = newDraft();
    const items = seedStrip([TASK_A, draft]);
    startSlideTo(items, items[1]);

    publish(other.id, "full");

    expect(traveller().getAttribute("data-join-pane")).toBe("surface");
  });

  it("reads the pane of the destination it is retargeted to, not of the draft it left", () => {
    const draft = newDraft();
    const items = seedStrip([TASK_A, draft, TASK_B]);
    publish(draft.id, "full");
    const { rerender } = startSlideTo(items, items[1]);
    expect(traveller().getAttribute("data-join-pane")).toBe("canvas");

    // A turn mid-flight: the same traveller now flies on to the next tab.
    rerender(items[2].id);

    expect(framesRequested).toBe(1);
    expect(traveller().hidden).toBe(false);
    expect(traveller().getAttribute("data-join-pane")).toBe("task");
    expect(bridgePane()).toBe("task");
  });

  it("names no pane once it lands, and leaves the join to the destination's own box", () => {
    const draft = newDraft();
    const items = seedStrip([TASK_A, draft]);
    publish(draft.id, "full");
    startSlideTo(items, items[1]);
    expect(traveller().getAttribute("data-join-pane")).toBe("canvas");

    flyUntilLanded();

    expect(pendingFrame).toBeNull();
    expect(traveller().hidden).toBe(true);
    expect(traveller().hasAttribute("data-join-pane")).toBe(false);
    expect(traveller().hasAttribute("data-sheet-joined")).toBe(false);
    expect(
      document
        .querySelector('[data-sheet-join-bridge="top"]')
        ?.hasAttribute("data-join-active"),
    ).toBe(false);
  });

  it("is not drawn at all while nothing slides", () => {
    const draft = newDraft();
    const items = seedStrip([TASK_A, draft]);
    publish(draft.id, "full");

    render(<Strip items={items} activeItemId={items[0].id} />);

    expect(framesRequested).toBe(0);
    expect(traveller().hidden).toBe(true);
    expect(traveller().hasAttribute("data-join-pane")).toBe(false);
  });
});

describe("horizontal selection reveal ordering", () => {
  it("reveals the selected tab on resize after the strip started empty", () => {
    const view = render(<Strip items={[]} activeItemId="" />);
    const items = seedStrip([TASK_A, TASK_B, TASK_C]);
    view.rerender(<Strip items={items} activeItemId={items[2].id} />);
    const scroller = screen.getByTestId("horizontal-strip-scroller");
    act(() => DeliverableResizeObserver.deliver());
    expect(scroller.scrollLeft).toBe(0);

    scrollerWidth = SLOT_WIDTH * 2;
    act(() => DeliverableResizeObserver.deliver());
    expect(scroller.scrollLeft).toBe(SLOT_WIDTH);
  });

  it("reveals a clipped destination before the selection traveller plans its slide", () => {
    scrollerWidth = SLOT_WIDTH * 2.5;
    const items = seedStrip([TASK_A, TASK_B, TASK_C]);
    const view = render(<Strip items={items} activeItemId={items[1].id} />);
    const scroller = screen.getByTestId("horizontal-strip-scroller");

    expect(scroller.scrollLeft).toBe(0);
    expect(framesRequested).toBe(0);

    act(() => {
      view.rerender(<Strip items={items} activeItemId={items[2].id} />);
    });

    expect(scroller.scrollLeft).toBe(SLOT_WIDTH / 2);
    expect(framesRequested).toBe(1);
    expect(traveller().hidden).toBe(false);
  });

  it("does not re-reveal into a closing spacer after the count change settles", () => {
    scrollerWidth = SLOT_WIDTH * 2;
    const items = seedStrip([TASK_A, TASK_B, TASK_C, TASK_D]);
    const view = render(<Strip items={items} activeItemId={items[3].id} />);
    const scroller = screen.getByTestId("horizontal-strip-scroller");
    act(() => DeliverableResizeObserver.deliver());
    expect(scroller.scrollLeft).toBe(SLOT_WIDTH * 2);

    const remaining = [items[0], items[2], items[3]];
    act(() => {
      markClosingTabs([TASK_B]);
      view.rerender(<Strip items={remaining} activeItemId={items[3].id} />);
    });

    expect(
      scroller.querySelector("[data-strip-exit-ghost]"),
      "the closed slot is still closing",
    ).not.toBeNull();
    const settledScrollLeft = scroller.scrollLeft;
    selectedItemToTrack = items[3].id;
    selectedGeometryReads = 0;

    act(() => DeliverableResizeObserver.deliver());

    expect(selectedGeometryReads).toBe(0);
    expect(scroller.scrollLeft).toBe(settledScrollLeft);
  });
});
