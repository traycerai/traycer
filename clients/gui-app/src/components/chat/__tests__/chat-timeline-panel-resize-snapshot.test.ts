import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import {
  holdOffscreenRowWidths,
  releaseRowWidths,
} from "@/components/chat/chat-timeline-panel-resize-snapshot";
import {
  beginPanelResizeInteraction,
  registerPanelResizeParticipant,
} from "@/lib/layout/panel-resizing-class";

const PANEL_RESIZING_CLASS = "traycer-panel-resizing";

/** Pure DOM, no LegendList/React involved - deliberately sidesteps the
 *  shared `installLegendListViewportMetrics()` shim, which stubs every
 *  element's `getBoundingClientRect` to the SAME `(0, 0)`-origin rect (see
 *  `legend-list-test-environment.ts`), so it cannot distinguish visible from
 *  off-screen rows. Per-element rect overrides here give each row/scroller a
 *  distinct, real position instead. */
function rectOf(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 100,
    width: 100,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

/** What a style sheet gives every row: the width a row computes to on its own. */
function setListWidth(px: number): void {
  document.head.querySelector("[data-list-width]")?.remove();
  const sheet = document.createElement("style");
  sheet.setAttribute("data-list-width", "");
  sheet.textContent = `[data-row-key] { width: ${String(px)}px; }`;
  document.head.append(sheet);
}

function makeRow(id: string, top: number, height: number): HTMLElement {
  const row = document.createElement("div");
  row.setAttribute("data-message-id", id);
  row.setAttribute("data-row-key", id);
  // As React writes it, which a drag must leave alone.
  row.style.maxWidth = "900px";
  row.getBoundingClientRect = () => rectOf(top, height);
  return row;
}

function makeScroller(viewportHeight: number): HTMLElement {
  const scroller = document.createElement("div");
  scroller.getBoundingClientRect = () => rectOf(0, viewportHeight);
  document.body.appendChild(scroller);
  return scroller;
}

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelector("[data-list-width]")?.remove();
});

describe("holdOffscreenRowWidths", () => {
  it("holds only rows whose rect misses the scrollable node's viewport, boundary-inclusive", () => {
    setListWidth(640);
    const scroller = makeScroller(300); // viewport 0..300
    const above = makeRow("above", -150, 100); // -150..-50, fully above
    const straddleTop = makeRow("straddle-top", -50, 100); // -50..50, straddles top edge
    const visible = makeRow("visible", 100, 80); // 100..180, fully inside
    const straddleBottom = makeRow("straddle-bottom", 280, 100); // 280..380, straddles bottom edge
    const below = makeRow("below", 400, 100); // 400..500, fully below
    const rows = [above, straddleTop, visible, straddleBottom, below];
    for (const row of rows) scroller.appendChild(row);

    holdOffscreenRowWidths(scroller);

    expect(rows.map((row) => row.style.width)).toEqual([
      "640px",
      "",
      "",
      "",
      "640px",
    ]);
    // A list that grows no longer reaches the held rows.
    setListWidth(800);
    expect(rows.map((row) => getComputedStyle(row).width)).toEqual([
      "640px",
      "800px",
      "800px",
      "800px",
      "640px",
    ]);
    expect(rows.map((row) => row.style.maxWidth)).toEqual(
      rows.map(() => "900px"),
    );
  });

  it("reads every row before it writes the first width", () => {
    setListWidth(640);
    const scroller = makeScroller(300);
    const rows = [400, 500, 600].map((top) => makeRow(String(top), top, 100));
    const heldAtRead: number[] = [];
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      row.getBoundingClientRect = () => {
        heldAtRead.push(rows.filter((r) => r.style.width !== "").length);
        return rect;
      };
      scroller.appendChild(row);
    }

    holdOffscreenRowWidths(scroller);

    expect(heldAtRead).toEqual([0, 0, 0]);
    expect(rows.map((row) => row.style.width)).toEqual(rows.map(() => "640px"));
  });

  it("only holds rows within the given scrollable node's own subtree", () => {
    setListWidth(640);
    const scrollerA = makeScroller(300);
    const scrollerB = makeScroller(300);
    const rowA = makeRow("a", 400, 100);
    const rowB = makeRow("b", 400, 100);
    scrollerA.appendChild(rowA);
    scrollerB.appendChild(rowB);

    holdOffscreenRowWidths(scrollerA);

    expect(rowA.style.width).toBe("640px");
    expect(rowB.style.width).toBe("");
  });

  it("leaves an element that only names a message, such as the minimap's marks, alone", () => {
    const scroller = makeScroller(300);
    const mark = makeRow("mark", 400, 100);
    mark.removeAttribute("data-row-key");
    scroller.appendChild(mark);

    holdOffscreenRowWidths(scroller);

    expect(mark.style.width).toBe("");
  });

  it("is self-healing: a width left on a row is taken off before the next capture reads it", () => {
    setListWidth(640);
    const scroller = makeScroller(300); // viewport 0..300
    const nowOnScreen = makeRow("now-on-screen", 400, 100);
    const stillOffscreen = makeRow("still-off-screen", 500, 100);
    scroller.append(nowOnScreen, stillOffscreen);

    holdOffscreenRowWidths(scroller);
    expect(nowOnScreen.style.width).toBe("640px");
    expect(stillOffscreen.style.width).toBe("640px");

    // The list grew and one row scrolled in; nothing ever released the widths.
    setListWidth(800);
    nowOnScreen.getBoundingClientRect = () => rectOf(0, 100);

    holdOffscreenRowWidths(scroller);

    expect(nowOnScreen.style.width).toBe("");
    expect(stillOffscreen.style.width).toBe("800px");
  });
});

describe("releaseRowWidths", () => {
  it("releases every row within the node's subtree, and nothing but the width", () => {
    setListWidth(640);
    const scroller = makeScroller(300);
    const rows = [makeRow("r1", 400, 100), makeRow("r2", 500, 100)];
    scroller.append(...rows);
    holdOffscreenRowWidths(scroller);
    expect(rows.map((row) => row.style.width)).toEqual(["640px", "640px"]);

    releaseRowWidths(scroller);

    expect(rows.map((row) => row.style.width)).toEqual(["", ""]);
    expect(rows.map((row) => row.style.maxWidth)).toEqual(["900px", "900px"]);
  });

  it("does not touch rows outside the given scrollable node", () => {
    setListWidth(640);
    const scrollerA = makeScroller(300);
    const scrollerB = makeScroller(300);
    const rowA = makeRow("a", 400, 100);
    const rowB = makeRow("b", 400, 100);
    scrollerA.appendChild(rowA);
    scrollerB.appendChild(rowB);
    holdOffscreenRowWidths(scrollerA);
    holdOffscreenRowWidths(scrollerB);

    releaseRowWidths(scrollerA);

    expect(rowA.style.width).toBe("");
    expect(rowB.style.width).toBe("640px");
  });
});

describe("end-to-end recovery through the real registry (review F1)", () => {
  afterEach(() => {
    document.documentElement.classList.remove(PANEL_RESIZING_CLASS);
  });

  it("a width surviving a participant's thrown clear does not survive the NEXT capture", () => {
    setListWidth(640);
    const scroller = makeScroller(300); // viewport 0..300
    const row = makeRow("row", 400, 100); // starts below the viewport
    scroller.appendChild(row);

    let clearCallCount = 0;
    const unregister = registerPanelResizeParticipant({
      capture: () => holdOffscreenRowWidths(scroller),
      clear: () => {
        clearCallCount += 1;
        if (clearCallCount === 1) {
          // Simulates the exact failure the registry is designed to
          // isolate - this drag's clear never actually runs.
          throw new Error("clear boom (simulated failure)");
        }
        releaseRowWidths(scroller);
      },
    });
    onTestFinished(unregister);

    // Drag 1: row out of view -> held. Its clear() throws; the registry
    // isolates the failure (class lifecycle still completes normally, per
    // the existing isolation pins) but the width stays as a side effect.
    const stop1 = beginPanelResizeInteraction(1, () => undefined);
    expect(row.style.width).toBe("640px");
    stop1();
    expect(row.style.width).toBe("640px");

    // Row scrolls into the viewport before the next drag starts.
    row.getBoundingClientRect = () => rectOf(0, 100);

    // Drag 2: the row is on screen now and must follow the drag, even though
    // nothing ever released it.
    const stop2 = beginPanelResizeInteraction(2, () => undefined);
    expect(row.style.width).toBe("");
    stop2();
  });
});
