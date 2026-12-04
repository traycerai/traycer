import { expect, test, type Page } from "@playwright/test";

import {
  canvasLoad,
  configureCanvas,
  probe,
  setThemeAndWait,
  type ThemeName,
} from "./support/layout-editor/canvas.ts";
import { layoutEditorUse, sharedPage } from "./support/layout-editor/pages.ts";
import {
  rgbText,
  samplePixelAt,
  sameRgb,
  type Rgb,
} from "./support/layout-editor/pixels.ts";
import {
  waitForFiniteAnimations,
  waitUntil,
} from "./support/layout-editor/waits.ts";

// A MODAL'S DIM REACHES THE JOINED ROW.
//
// In the desktop window (`.wco` on <html>) a modal's backdrop starts below the
// title band (`window-chrome.css`), because the native window controls in the
// band cannot be dimmed. The side strip's selected row, joined to its task's
// sheet, and the bridge that runs its fill onto the sheet sit below that band,
// so the backdrop has to darken them as it darkens the page: a row or a bridge
// painted over the backdrop would read as a lit cut-out of the dimmed task.
// The claim: with a modal open, the joined row's and the bridge's pixels are
// the task's ground dimmed exactly as the page is, under the shared dialog's
// `bg-black/10`, the modal frame's `bg-black/30` and the blocking modals'
// `bg-black/40`, and under stacked modals all of theirs (a frame under a
// dialog, and a dialog under a dialog, which is a sheet with a confirm dialog
// over it); the band itself is left as it was; and once the modal closes the
// row and the bridge are back to their own fill.
//
// What decides this is paint: the bridge is a fixed element anchored to the
// row with CSS anchor positioning, the row's fill is a theme token, and each
// backdrop is a fixed, blurred layer stacked over them, so it is read off a
// screenshot. Which backdrop a surface opens is jsdom's. The fill the row and
// the bridge take at rest is `layout-editor/shell.spec.ts`'s; the panel's own
// edge is not sampled here.
//
// The modals are the production `Dialog`, `PromotableModalFrame` and
// `MigrationBlockingModalHost`, opened through the fixture's `openBackdrop`,
// so the backdrop measured is the one the product draws.

test.use(layoutEditorUse());

const JOINED_ROW = '[data-sheet-joined="left"]';
const BRIDGE = '[data-sheet-join-bridge="left"][data-join-active]';

const getPage = sharedPage(
  canvasLoad(
    { tabs: "left", sidebar: "left", surface: "epic", wco: "win" },
    `document.querySelector(${JSON.stringify(JOINED_ROW)}) !== null`,
  ),
);

/** The task's ground: the fill a task's joined row and its bridge take. */
const TASK_GROUND = "var(--card)";
/** One fill read in two places, to rounding. */
const SAME_FILL_TOLERANCE = 1;
/**
 * One fill read in two places under a blurred backdrop: the bridge is a few
 * pixels wide, so the blur mixes a little of the panel beside it into it.
 */
const DIMMED_FILL_TOLERANCE = 2;
/** The dimmest backdrop (`bg-black/10`) darkens the darkest theme by at least this, summed over the channels. */
const MIN_DARKENING = 3;
/** A dialog's `bg-black/10` over the frame's `bg-black/30` darkens the darkest theme by at least this, summed over the channels. */
const MIN_STACKED_DARKENING = 2;

/**
 * The reference the row is compared with: a square of the task's ground
 * under the backdrops, off the dialogs and wide enough that the backdrop's
 * blur reads only its own fill at its centre.
 */
const SWATCH_ID = "joined-row-dim-swatch";
const SWATCH_SIZE = 64;
const SWATCH_INSET = 24;

/**
 * The row's words, its mark and its panel toggle, hidden while it is sampled:
 * the backdrop blurs what is under it, so a sample anywhere on the row would
 * read their ink. Hiding them leaves the row's own fill, which is what the dim
 * is measured on.
 */
const ROW_CONTENT_STYLE_ID = "joined-row-dim-hide-content";
const ROW_CONTENT_CSS = `${JOINED_ROW} * { visibility: hidden !important; }`;

/** The shared dialog's overlay is the `bg-black/10` one, the modal frame's the `bg-black/30`. */
const DIALOG_OVERLAY = '[data-slot="dialog-overlay"].bg-black\\/10';
const FRAME_OVERLAY = '[data-slot="dialog-overlay"].bg-black\\/30';
const BLOCKING_OVERLAY = '[data-testid="migration-blocking-overlay"]';

type Kind = "dialog" | "frame" | "blocking" | "frame+dialog" | "dialog+dialog";
type SingleKind = "dialog" | "frame" | "blocking";

interface ExpectedOverlays {
  readonly selector: string;
  /** How many of them the probe kind puts on screen. */
  readonly count: number;
}

/** The overlays each probe kind puts on screen. */
const OVERLAYS: Readonly<Record<Kind, readonly ExpectedOverlays[]>> = {
  dialog: [{ selector: DIALOG_OVERLAY, count: 1 }],
  frame: [{ selector: FRAME_OVERLAY, count: 1 }],
  blocking: [{ selector: BLOCKING_OVERLAY, count: 1 }],
  "frame+dialog": [
    { selector: FRAME_OVERLAY, count: 1 },
    { selector: DIALOG_OVERLAY, count: 1 },
  ],
  "dialog+dialog": [{ selector: DIALOG_OVERLAY, count: 2 }],
};

const KIND_NAME: Readonly<Record<SingleKind, string>> = {
  dialog: "a dialog",
  frame: "the modal frame",
  blocking: "a blocking modal",
};

interface Point {
  readonly x: number;
  readonly y: number;
}

interface SamplePoints {
  /** The joined row's middle. */
  readonly row: Point;
  /** The bridge's middle, between the row's end and the sheet. */
  readonly bridge: Point;
  readonly swatch: Point;
  /** The title band, clear of anything drawn in it. */
  readonly band: Point;
}

interface Samples {
  readonly row: Rgb;
  readonly bridge: Rgb;
  readonly swatch: Rgb;
  readonly band: Rgb;
}

/**
 * Puts the task's ground on the content frame's lower-left corner, under
 * where any backdrop lies and clear of the modals, which open in the middle.
 */
async function placeSwatch(page: Page): Promise<void> {
  await page.evaluate(
    ({ id, size, inset, ground }) => {
      document.getElementById(id)?.remove();
      const frame = document
        .querySelector("[data-epic-canvas-frame]")
        ?.getBoundingClientRect();
      if (frame === undefined) throw new Error("no content frame");
      const swatch = document.createElement("div");
      swatch.id = id;
      Object.assign(swatch.style, {
        position: "fixed",
        left: `${String(Math.round(frame.left + inset))}px`,
        top: `${String(Math.round(frame.bottom - inset - size))}px`,
        width: `${String(size)}px`,
        height: `${String(size)}px`,
        background: ground,
        // Over the hosted content, under every backdrop.
        zIndex: "40",
      });
      document.body.append(swatch);
    },
    {
      id: SWATCH_ID,
      size: SWATCH_SIZE,
      inset: SWATCH_INSET,
      ground: TASK_GROUND,
    },
  );
}

async function setRowContentHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate(
    ({ id, css, hidden: hide }) => {
      document.getElementById(id)?.remove();
      if (!hide) return;
      const style = document.createElement("style");
      style.id = id;
      style.textContent = css;
      document.head.append(style);
    },
    { id: ROW_CONTENT_STYLE_ID, css: ROW_CONTENT_CSS, hidden },
  );
}

/**
 * Where to read the row, the bridge, the swatch and the band, with no modal
 * open: the row and the bridge are the joined ones, the swatch is the hit at
 * its own centre (nothing of the page covers it), and the band sample is
 * inside the title band.
 */
async function locateSamplePoints(page: Page): Promise<SamplePoints> {
  const located = await page.evaluate(
    ({ joinedRow, bridge, swatchId }) => {
      const row = document.querySelector(joinedRow)?.getBoundingClientRect();
      const bridgeBox = document
        .querySelector(bridge)
        ?.getBoundingClientRect();
      const swatchNode = document.getElementById(swatchId);
      const band = document
        .querySelector('[data-testid="app-title-band"]')
        ?.getBoundingClientRect();
      if (
        row === undefined ||
        bridgeBox === undefined ||
        swatchNode === null ||
        band === undefined
      ) {
        return null;
      }
      const swatchBox = swatchNode.getBoundingClientRect();
      const swatch = {
        x: Math.round(swatchBox.left + swatchBox.width / 2),
        y: Math.round(swatchBox.top + swatchBox.height / 2),
      };
      return {
        row: {
          x: Math.round(row.left + row.width / 2),
          y: Math.round(row.top + row.height / 2),
        },
        bridge: {
          x: Math.floor(bridgeBox.left + bridgeBox.width / 2),
          y: Math.round(bridgeBox.top + bridgeBox.height / 2),
        },
        swatch,
        band: {
          x: Math.round(band.left + band.width / 2),
          y: Math.round(band.top + band.height / 2),
        },
        bridgeWidth: bridgeBox.width,
        swatchIsHit:
          document.elementFromPoint(swatch.x, swatch.y) === swatchNode,
      };
    },
    { joinedRow: JOINED_ROW, bridge: BRIDGE, swatchId: SWATCH_ID },
  );
  if (located === null) {
    throw new Error(
      "the joined row, its bridge, the swatch or the title band is missing",
    );
  }
  expect(
    located.bridgeWidth,
    "the bridge has width to sample between the row and the sheet",
  ).toBeGreaterThanOrEqual(2);
  expect(located.swatchIsHit, "nothing covers the swatch").toBe(true);
  return located;
}

async function sample(page: Page, points: SamplePoints): Promise<Samples> {
  return {
    row: await samplePixelAt(page, points.row.x, points.row.y),
    bridge: await samplePixelAt(page, points.bridge.x, points.bridge.y),
    swatch: await samplePixelAt(page, points.swatch.x, points.swatch.y),
    band: await samplePixelAt(page, points.band.x, points.band.y),
  };
}

/** Opens `kind` and resolves once every backdrop it puts up is fully faded in. */
async function openAndSettle(page: Page, kind: Kind): Promise<void> {
  await probe(page, `openBackdrop(${JSON.stringify(kind)})`);
  for (const { selector, count } of OVERLAYS[kind]) {
    await waitUntil(
      page,
      `(() => {
        const overlays = [...document.querySelectorAll(${JSON.stringify(selector)})];
        return overlays.length === ${String(count)}
          && overlays.every(
            (overlay) =>
              overlay.getAttribute("data-state") === "open"
              && getComputedStyle(overlay).opacity === "1",
          );
      })()`,
    );
  }
  await waitForFiniteAnimations(page);
}

/** Closes the modals and resolves once no backdrop is left in the document. */
async function closeAndSettle(page: Page): Promise<void> {
  await probe(page, "openBackdrop(null)");
  await waitUntil(
    page,
    `document.querySelector('[data-slot="dialog-overlay"]') === null`,
  );
  await waitForFiniteAnimations(page);
}

function darkening(before: Rgb, after: Rgb): number {
  return before.reduce(
    (sum, channel, index) => sum + channel - after[index],
    0,
  );
}

/** The row and the bridge read as the swatch beside them, within `tolerance`. */
function expectRowAndBridgeAre(
  samples: Samples,
  tolerance: number,
  state: string,
): void {
  for (const part of ["row", "bridge"] as const) {
    expect(
      sameRgb(samples[part], samples.swatch, tolerance),
      `${state}: the joined ${part} ${rgbText(samples[part])} is the task's ground ${rgbText(samples.swatch)}`,
    ).toBe(true);
  }
}

const THEMES: readonly ThemeName[] = ["dark", "light"];
const KINDS: readonly SingleKind[] = ["dialog", "frame", "blocking"];

for (const theme of THEMES) {
  test.describe(`in the ${theme} theme`, () => {
    test.beforeEach(async () => {
      const page = getPage();
      await configureCanvas(page, {
        tabs: "left",
        collapsed: false,
        dock: "right",
        session: false,
      });
      await setThemeAndWait(page, theme);
      await probe(page, "activateEpicTab('fixture-epsilon')");
      await waitUntil(
        page,
        `document.querySelector(${JSON.stringify(JOINED_ROW)}) !== null
          && document.querySelector(${JSON.stringify(BRIDGE)}) !== null`,
      );
      await placeSwatch(page);
      await setRowContentHidden(page, true);
      await waitForFiniteAnimations(page);
    });

    test.afterEach(async () => {
      const page = getPage();
      await setRowContentHidden(page, false);
      await page.evaluate(
        (id) => document.getElementById(id)?.remove(),
        SWATCH_ID,
      );
    });

    for (const kind of KINDS) {
      test(`${KIND_NAME[kind]} dims the joined row and its bridge like the page`, async () => {
        const page = getPage();

        // The premise: with no modal the row and the bridge are the task's
        // ground, so a difference under a modal can only be the modal's dim.
        const points = await locateSamplePoints(page);
        const bare = await sample(page, points);
        expectRowAndBridgeAre(bare, SAME_FILL_TOLERANCE, "no modal");

        await openAndSettle(page, kind);
        const dimmed = await sample(page, points);
        expect(
          darkening(bare.swatch, dimmed.swatch),
          `the ${kind} backdrop darkens the page (${rgbText(bare.swatch)} to ${rgbText(dimmed.swatch)})`,
        ).toBeGreaterThanOrEqual(MIN_DARKENING);
        expectRowAndBridgeAre(
          dimmed,
          DIMMED_FILL_TOLERANCE,
          `${kind} modal open`,
        );
        for (const part of ["row", "bridge"] as const) {
          expect(
            darkening(bare[part], dimmed[part]),
            `the ${kind} backdrop darkens the joined ${part} (${rgbText(bare[part])} to ${rgbText(dimmed[part])})`,
          ).toBeGreaterThanOrEqual(MIN_DARKENING);
        }
        expect(
          sameRgb(dimmed.band, bare.band, SAME_FILL_TOLERANCE),
          `the ${kind} backdrop leaves the title band alone (${rgbText(bare.band)} to ${rgbText(dimmed.band)})`,
        ).toBe(true);

        await closeAndSettle(page);
        const closed = await sample(page, points);
        for (const part of ["row", "bridge"] as const) {
          expect(
            sameRgb(closed[part], bare[part], SAME_FILL_TOLERANCE),
            `modal closed: the joined ${part} ${rgbText(closed[part])} is back to ${rgbText(bare[part])}`,
          ).toBe(true);
        }
      });
    }

    // Settings opens its add-host and danger-zone dialogs over its frame, and
    // a sheet opens a confirm dialog over itself: the page is darkened by both
    // backdrops, so the joined row is too.
    const STACKED: ReadonlyArray<{
      readonly name: string;
      readonly first: Kind;
      readonly both: Kind;
    }> = [
      {
        name: "a dialog over the modal frame",
        first: "frame",
        both: "frame+dialog",
      },
      {
        name: "a dialog over a dialog",
        first: "dialog",
        both: "dialog+dialog",
      },
    ];
    for (const { name, first, both } of STACKED) {
      test(`${name} dims the joined row and its bridge like the page under both`, async () => {
        const page = getPage();
        const points = await locateSamplePoints(page);
        const bare = await sample(page, points);
        expectRowAndBridgeAre(bare, SAME_FILL_TOLERANCE, "no modal");

        await openAndSettle(page, first);
        const firstOnly = await sample(page, points);

        await openAndSettle(page, both);
        const stacked = await sample(page, points);
        expect(
          darkening(firstOnly.swatch, stacked.swatch),
          `the second backdrop darkens the page further (${rgbText(firstOnly.swatch)} to ${rgbText(stacked.swatch)})`,
        ).toBeGreaterThanOrEqual(MIN_STACKED_DARKENING);
        expectRowAndBridgeAre(
          stacked,
          DIMMED_FILL_TOLERANCE,
          "stacked modals open",
        );
        for (const part of ["row", "bridge"] as const) {
          expect(
            darkening(firstOnly[part], stacked[part]),
            `the second backdrop darkens the joined ${part} further (${rgbText(firstOnly[part])} to ${rgbText(stacked[part])})`,
          ).toBeGreaterThanOrEqual(MIN_STACKED_DARKENING);
        }

        await closeAndSettle(page);
        const closed = await sample(page, points);
        for (const part of ["row", "bridge"] as const) {
          expect(
            sameRgb(closed[part], bare[part], SAME_FILL_TOLERANCE),
            `modals closed: the joined ${part} ${rgbText(closed[part])} is back to ${rgbText(bare[part])}`,
          ).toBe(true);
        }
      });
    }
  });
}
