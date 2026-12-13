import type { Page } from "@playwright/test";

import {
  activateEpsilon,
  activateFirstSingle,
  activateFirstSplit,
  activateLastTab,
  DESKTOP_WINDOW,
  EPSILON,
  expect,
  frameOverruns,
  measureArcAntialias,
  offsetDeltas,
  prepareCanvas,
  probe,
  readRenderedJoin,
  setHomeShown,
  test,
  withEnlargedTokens,
  type EdgeSide,
  type JoinSide,
  type SheetJoinRead,
} from "./support/canvas-geometry.ts";
import { nextFrames } from "./support/fixtures.ts";

// Every test here runs in one worker, so the worker-scoped pages boot once
// per run instead of once per worker that gets a test (the config is
// `fullyParallel`).
test.describe.configure({ mode: "default" });

// The "sheet join": the concave corners (arcs) that stitch a joined tab - a
// side strip's active row/tile/split pair - onto its task's sheet. The top
// header no longer carries tabs, so the top join has nothing to anchor it.
//
// `src/index.css`'s `[data-sheet-join-bridge=...][data-join-active]`
// rules position each arc's `::before`/`::after` pseudo-element with a plain
// percentage offset. The bridge carries a 1px border, and an absolutely
// positioned pseudo's containing block is its host's PADDING box - so an
// offset of `calc(100% - 1px)` (the bug) lands the arc's edge 1 CSS px inside
// the bridge, short of the padding box's true edge; the fix is a plain `100%`.
// jsdom has no anchor positioning, no real border resolution and no pseudo
// geometry, so this renders the real fixture in Chrome and reads
// `getComputedStyle(bridge, "::before"/"::after")`, which Chrome reports as
// used-value px, against the bridge's own measured padding box.
//
// WHAT IS MEASURED HERE, AND WHAT IS NOT. The arcs' offsets are CSS `100%` of
// the same box on every variant, and the only thing a variant changes is the
// join's fill (`--join-fill`), so the offsets are read once per bridge (left,
// right) rather than once per side x strip state x panel state x split
// combination. Which join a given combination draws (edge, and which pane's
// fill) is a pure rule, `useSideTabJoin`, and its matrix is jsdom's:
// `side-strip-tab-row.test.tsx`. Each bridge still gets a presence check here,
// because "the bridge lays out with real size" is a fact only a layout engine
// can state. The fill a task's row and bridge paint is sampled in
// `layout-editor/shell.spec.ts`.

const EDGES: ReadonlyArray<EdgeSide> = ["left", "right"];

function expectArcsOnBridgeEdges(read: SheetJoinRead, side: JoinSide): void {
  for (const { what, delta } of offsetDeltas(read, side)) {
    expect(
      Math.abs(delta),
      `${side} bridge: ${what} by ${delta.toFixed(3)}px`,
    ).toBeLessThanOrEqual(EPSILON);
  }
}

function expectArcsWithinFrame(
  read: SheetJoinRead,
  side: JoinSide,
  label: string,
): void {
  const overruns = frameOverruns(read, side);
  expect(
    overruns,
    `${label}: no surface frame to bound the arcs (the join measured nothing)`,
  ).not.toBeNull();
  for (const { what, past } of overruns ?? []) {
    expect(
      past,
      `${label}: ${what} (${past.toFixed(3)}px past)`,
    ).toBeLessThanOrEqual(EPSILON);
  }
}

test.describe("offsets: the arcs meet the bridge's true inner edge", () => {
  for (const edge of EDGES) {
    test(`${edge} bridge`, async ({ sidesCanvas }) => {
      const { page, setWindow } = sidesCanvas;
      await setWindow(DESKTOP_WINDOW.width, DESKTOP_WINDOW.height, 1);
      await prepareCanvas(page, edge, edge);
      await activateEpsilon(page);

      expectArcsOnBridgeEdges(
        await readRenderedJoin(page, edge, `${edge} strip`),
        edge,
      );
    });
  }
});

test.describe("presence: the bridge lays out with real size", () => {
  for (const edge of EDGES) {
    // The expanded strip draws the joined ROW and the collapsed strip a joined
    // TILE: two different elements carrying the anchor the bridge hangs from,
    // which no jsdom test can see laid out.
    test(`${edge}: the active row joins, and so does its tile once the strip collapses`, async ({
      sidesCanvas,
    }) => {
      const { page, setWindow } = sidesCanvas;
      await setWindow(DESKTOP_WINDOW.width, DESKTOP_WINDOW.height, 1);
      await prepareCanvas(page, edge, edge);
      await activateEpsilon(page);

      await readRenderedJoin(page, edge, `${edge} strip, expanded (a row)`);

      await probe(page, "setCollapsed(true)");
      await readRenderedJoin(page, edge, `${edge} strip, collapsed (a tile)`);
    });
  }
});

test.describe("corners: an arc never extends past the surface frame", () => {
  // The frame (`[data-tab-edge]`) draws one seam line, on the edge facing the
  // tabs, with no radius left to carve a corner out of, so "past the joined
  // sheet's own corner radius" is now just "past the frame's own edge on the
  // flare axis". Each case is measured with the shipped tokens and again with
  // `--radius-lg` (the join's own radius) enlarged to 12px, which grows the
  // arcs and would expose an overshoot the default radius hides.
  async function expectWithinFrameAtBothRadii(
    page: Page,
    side: JoinSide,
    label: string,
  ): Promise<void> {
    expectArcsWithinFrame(
      await readRenderedJoin(page, side, label),
      side,
      label,
    );
    await withEnlargedTokens(page, async () => {
      const enlarged = `${label} (enlarged tokens)`;
      expectArcsWithinFrame(
        await readRenderedJoin(page, side, enlarged),
        side,
        enlarged,
      );
    });
  }

  for (const edge of EDGES) {
    test(`${edge}: the first row, a lone one`, async ({ sidesCanvas }) => {
      const { page, setWindow } = sidesCanvas;
      await setWindow(DESKTOP_WINDOW.width, DESKTOP_WINDOW.height, 1);
      await prepareCanvas(page, edge, edge);
      await activateFirstSingle(page);

      await expectWithinFrameAtBothRadii(
        page,
        edge,
        `${edge}, first single row`,
      );
    });

    test(`${edge}: the first row, a split pair`, async ({ sidesCanvas }) => {
      const { page, setWindow } = sidesCanvas;
      await setWindow(DESKTOP_WINDOW.width, DESKTOP_WINDOW.height, 1);
      await prepareCanvas(page, edge, edge);
      await activateFirstSplit(page);

      await expectWithinFrameAtBothRadii(
        page,
        edge,
        `${edge}, first split pair`,
      );
    });

    // Short window and a scrolled list: the last row is the one that can sit
    // against the strip's own far edge, where an arc has the least room.
    test(`${edge}: the last row, scrolled to the end of a short strip`, async ({
      sidesCanvas,
    }) => {
      const { page, setWindow } = sidesCanvas;
      const height = 420;
      await setWindow(900, height, 1);
      await prepareCanvas(page, edge, edge);
      await setHomeShown(page, true);
      await activateLastTab(page);
      await nextFrames(page, 2);
      const spareHeight = await page
        .getByTestId("side-strip-drag-spacer")
        .evaluate((node) => Math.ceil(node.getBoundingClientRect().height));
      await setWindow(900, height - spareHeight - 8, 1);
      const scrolled = await page
        .getByTestId("header-tab-strip-scroll")
        .evaluate((list) => {
          list.scrollTop = list.scrollHeight;
          return list.scrollTop;
        });
      expect(
        scrolled,
        "the strip must really scroll at this height, or 'the last row at the far end' is the first row",
      ).toBeGreaterThan(0);

      const label = `${edge}, last row`;
      expectArcsWithinFrame(
        await readRenderedJoin(page, edge, label),
        edge,
        label,
      );
    });
  }
});

test.describe("anti-aliasing: the arcs are rounded boxes, not hard-stop gradients", () => {
  // One bridge, one theme, two device pixel ratios: the arcs of every bridge
  // are ONE rule (`index.css`, the shared `&::before, &::after`), so another
  // side or theme repeats it. The light theme is the strict one - its
  // three flat colours sit closest together, so its blend floor is the hardest
  // to clear. DPR 1.5 is left out on purpose: there a gradient is resampled,
  // which blurs it, so it cannot tell a gradient from a rounded box.
  for (const devicePixelRatio of [1, 2]) {
    test(`left arcs, light theme, at DPR ${devicePixelRatio}`, async ({
      sidesCanvas,
    }) => {
      const { page, setWindow } = sidesCanvas;
      await prepareCanvas(page, "left", "left");
      await probe(page, 'setTheme("light")');
      await setWindow(
        DESKTOP_WINDOW.width,
        DESKTOP_WINDOW.height,
        devicePixelRatio,
      );
      await activateEpsilon(page);
      await nextFrames(page, 2);
      const read = await readRenderedJoin(page, "left", "left strip");

      const arcs = await measureArcAntialias(
        sidesCanvas,
        "left",
        read,
        devicePixelRatio,
      );

      expect(arcs, "both arcs must be measured").toHaveLength(2);
      for (const arc of arcs) {
        test.info().annotations.push({
          type: `dpr ${devicePixelRatio} ${arc.pseudo}`,
          description: `${arc.blended} blended device pixels, floor ${arc.needed}`,
        });
        expect(
          arc.blended,
          `the ${arc.pseudo} arc has ${arc.blended} blended device pixels, fewer than ${arc.needed}: its outline and fill are not anti-aliased`,
        ).toBeGreaterThanOrEqual(arc.needed);
      }
    });
  }
});
