import { expect, test, type Locator, type Page } from "@playwright/test";

import type {
  DragStep,
  DragStepResult,
} from "./support/chat-tree-drag-globals.d.ts";
import { centreOf, fixture, type Point } from "./support/fixtures.ts";

// The virtualised sidebar chat tree under the real `RootDndProvider`
// (`chat-tree-drag.html`): a real pointer drag over a few hundred chats, so
// most rows are not mounted when the drag starts. What is claimed here is what
// jsdom cannot decide: the source row and the overlay surviving a far
// auto-scroll. A chat is never nested by a drag, so no drop is made here.

test.use({ viewport: { width: 1200, height: 800 }, colorScheme: "light" });

const SCROLLER = '[data-sidebar="content"]';
const ROW_PREFIX = "epic-sidebar-item-";
const FAR_SCROLL_PX = 700;
/** Neither the first nor the last row, so only the drag keeps it mounted. */
const SOURCE = "chat-005";
const CHAT_COUNT = 300;

async function openTreeAt(page: Page, search: string): Promise<void> {
  await page.goto(`${fixture("chat-tree-drag")}?${search}`);
  await page.waitForFunction("window.__chatTreeDragProbe?.ready === true");
  await expect(page.getByTestId(`${ROW_PREFIX}chat-000`)).toBeVisible();
}

async function openTree(page: Page, chats: number): Promise<void> {
  await openTreeAt(page, `chats=${String(chats)}`);
}

function scroller(page: Page): Locator {
  return page
    .locator(SCROLLER)
    .filter({ has: page.locator("ul[role=tree]") })
    .last();
}

function row(page: Page, id: string): Locator {
  return page.getByTestId(`${ROW_PREFIX}${id}`);
}

async function mountedIds(page: Page): Promise<string[]> {
  return page.evaluate(
    (prefix) =>
      [...document.querySelectorAll(`[data-testid^="${prefix}"]`)].map(
        (element) =>
          (element.getAttribute("data-testid") ?? "").slice(prefix.length),
      ),
    ROW_PREFIX,
  );
}

async function scrollTop(page: Page): Promise<number> {
  return scroller(page).evaluate((node) => node.scrollTop);
}

async function scrollStep(
  page: Page,
  input: { readonly kind: DragStep; readonly y: number | null },
  action: () => Promise<void>,
  timeout: number,
): Promise<DragStepResult> {
  await page.evaluate(
    ({ step, pointerY }) => window.__chatTreeDragProbe.armStep(step, pointerY),
    { step: input.kind, pointerY: input.y },
  );
  try {
    await action();
    await page.evaluate(() => window.__chatTreeDragProbe.finishInput());
    const result = await page.waitForFunction(
      () => window.__chatTreeDragProbe.stepResult(),
      undefined,
      { timeout },
    );
    return await result.jsonValue();
  } finally {
    await page.evaluate(() => window.__chatTreeDragProbe.stopStep());
  }
}

/** A real pointer press on the row, then enough movement to pass the activation distance. */
async function startDrag(page: Page, id: string): Promise<Point> {
  const at = await centreOf(row(page, id));
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 12, at.y + 12, { steps: 4 });
  await expect(overlay(page)).toHaveCount(1);
  return { x: at.x + 12, y: at.y + 12 };
}

function overlay(page: Page): Locator {
  return page.locator('div[style*="position: fixed"][style*="touch-action"]');
}

/**
 * dnd-kit scrolls a list while the pointer is inside the strip along its edge
 * this share of the list's height deep (its default threshold).
 */
const AUTO_SCROLL_STRIP = 0.2;

/** A tagged row's box in the viewport and its nearest transform. */
interface TaggedRowBox {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
  readonly transform: string;
}

interface StripGeometry {
  readonly x: number;
  readonly heldY: number | null;
  readonly scrollTop: number;
  readonly scrollGeneration: number;
  readonly clientHeight: number;
  readonly stripTop: number;
  readonly stripBottom: number;
  /** End of the last mounted virtual item shell in scroller coordinates. */
  readonly lastVirtualItemEnd: number | null;
  readonly rows: readonly TaggedRowBox[];
}

type StripRead =
  | { readonly kind: "aim"; readonly y: number }
  | { readonly kind: "no-hit"; readonly geometry: StripGeometry }
  | {
      readonly kind: "held-point";
      readonly rowId: string | null;
      readonly geometry: StripGeometry;
    };

/**
 * Picks a point inside the bottom strip that hits a non-dragged row. When
 * checking a held point, captures the hit and the scroller generation together.
 */
async function readStrip(
  page: Page,
  x: number,
  input: {
    readonly held: number | null;
    readonly dragged: string;
    readonly previousAim: number | null;
  },
): Promise<StripRead> {
  return scroller(page).evaluate(
    (list, { prefix, share, at, heldY, skip, priorAim }): StripRead => {
      const box = list.getBoundingClientRect();
      const { clientHeight, scrollTop } = list;
      const stripTop = box.bottom - share * clientHeight;
      const stripBottom = box.bottom - 1;
      const rowSelector = `[data-testid^="${prefix}"]`;
      const rowId = (element: Element): string =>
        (element.getAttribute("data-testid") ?? "").slice(prefix.length);

      function hitRow(y: number): string | null {
        // The drag overlay can be above the tree in the hit stack.
        const element = document
          .elementsFromPoint(at, y)
          .find((hit) => list.contains(hit) && hit.matches(rowSelector));
        if (element === undefined) return null;
        const id = rowId(element);
        return id === skip ? null : id;
      }

      function transformOf(element: Element): string {
        for (
          let node: Element | null = element;
          node !== null && node !== list;
          node = node.parentElement
        ) {
          const transform = getComputedStyle(node).transform;
          if (transform !== "none") return transform;
        }
        return "none";
      }

      function geometry(): StripGeometry {
        const rows = [...list.querySelectorAll(rowSelector)].map((element) => {
          const { top, bottom } = element.getBoundingClientRect();
          return {
            id: rowId(element),
            top,
            bottom,
            transform: transformOf(element),
          };
        });
        let lastVirtualItemEnd: number | null = null;
        for (const item of list.querySelectorAll(
          'ul[role="tree"] > li[data-index][data-row-key]',
        )) {
          const end = item.getBoundingClientRect().bottom - box.top + scrollTop;
          lastVirtualItemEnd = Math.max(lastVirtualItemEnd ?? end, end);
        }
        return {
          x: at,
          heldY,
          scrollTop,
          scrollGeneration: window.__chatTreeDragProbe.scrollGeneration(),
          clientHeight,
          stripTop,
          stripBottom,
          lastVirtualItemEnd,
          rows,
        };
      }

      if (heldY === null) {
        for (let y = Math.floor(stripBottom); y >= stripTop; y -= 1) {
          // A fresh coordinate produces a new sensor action even when the
          // deepest hit is the point that was already held.
          if (y !== priorAim && hitRow(y) !== null) return { kind: "aim", y };
        }
        return { kind: "no-hit", geometry: geometry() };
      }

      const heldOn =
        heldY >= stripTop && heldY <= stripBottom ? hitRow(heldY) : null;
      return { kind: "held-point", rowId: heldOn, geometry: geometry() };
    },
    {
      prefix: ROW_PREFIX,
      share: AUTO_SCROLL_STRIP,
      at: x,
      heldY: input.held,
      skip: input.dragged,
      priorAim: input.previousAim,
    },
  );
}

async function attachJson(name: string, value: unknown): Promise<void> {
  const testInfo = test.info();
  await testInfo.attach(name, {
    body: JSON.stringify(value),
    contentType: "application/json",
  });
}

/**
 * Holds the pointer at the deepest point of dnd-kit's bottom auto-scroll strip
 * that lies on a mounted row other than `dragged`, re-aiming after every move
 * of the list, until the list has scrolled `px`. A point between rows is over
 * the panel's un-nest zone, whose ancestors do not include the scroller, and a
 * point above the strip asks for no scroll. A wait only succeeds on a
 * scroll offset change or a committed loss of the scroll ancestor.
 */
async function autoScrollBy(
  page: Page,
  x: number,
  px: number,
  dragged: string,
): Promise<{ readonly reaims: number; readonly y: number }> {
  let reaims = 0;
  let y = 0;
  const deadline = Date.now() + 90_000;
  while ((await scrollTop(page)) <= px) {
    if (Date.now() > deadline) {
      throw new Error(
        `auto-scroll never passed ${String(px)}px (${String(reaims)} re-aims)`,
      );
    }
    const read = await readStrip(page, x, {
      held: null,
      dragged,
      previousAim: y,
    });
    if (read.kind === "no-hit") {
      await attachJson("strip", read.geometry);
      throw new Error(
        `no fresh mounted-row aim at this x in the activation strip\n${JSON.stringify(read.geometry)}`,
      );
    }
    if (read.kind !== "aim") throw new Error("no auto-scroll aim");
    y = read.y;
    let outcome: DragStepResult;
    try {
      outcome = await scrollStep(
        page,
        { kind: "edge", y: y },
        () => page.mouse.move(x, y, { steps: 2 }),
        Math.max(1, Math.min(5_000, deadline - Date.now())),
      );
    } catch (error) {
      const frames = await page.evaluate(() =>
        window.__chatTreeDragProbe.frames(60),
      );
      await attachJson("stall-frames", frames);
      const held = await readStrip(page, x, {
        held: y,
        dragged,
        previousAim: null,
      });
      await attachJson("strip", held);
      throw error;
    }
    if (outcome.outcome === "advanced") continue;
    const held = await readStrip(page, x, {
      held: y,
      dragged,
      previousAim: null,
    });
    if (held.kind !== "held-point") throw new Error("no held-point geometry");
    // The viewport may have moved between the committed target observation
    // and this hit test. Diagnose only observations of the same offset.
    if (
      held.geometry.scrollTop !== outcome.scrollTop ||
      held.geometry.scrollGeneration !== outcome.scrollGeneration
    ) {
      continue;
    }
    if (outcome.outcome === "panel-gap" && held.rowId === null) {
      reaims += 1;
      continue;
    }
    await attachJson("strip", held.geometry);
    await attachJson("dnd-target", outcome);
    throw new Error("the committed drop target and the current hit disagree");
  }
  return { reaims, y };
}

test("D: the dragged row stays mounted through a far scroll, the overlay stays under the pointer and auto-scroll keeps going", async ({
  page,
}) => {
  await openTree(page, CHAT_COUNT);
  const start = await startDrag(page, SOURCE);
  // A press focuses the row, and a focused row is kept mounted by its own pin:
  // blurred, only the drag holds it.
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  expect(
    await page.evaluate(
      (id) =>
        document.activeElement?.getAttribute("data-testid") ===
        `epic-sidebar-item-${id}`,
      SOURCE,
    ),
    "the source row must no longer be focused",
  ).toBe(false);
  const scrolled = await autoScrollBy(page, start.x, FAR_SCROLL_PX, SOURCE);
  test
    .info()
    .annotations.push({ type: "reaims", description: String(scrolled.reaims) });
  const first = await scrollTop(page);
  const ids = await mountedIds(page);
  expect(ids, "the source row must stay mounted").toContain(SOURCE);
  expect(
    ids,
    "an equally distant row that is not dragged must have unmounted",
  ).not.toContain("chat-001");
  const box = await overlay(page).boundingBox();
  if (box === null) throw new Error("no overlay box");
  const held = { x: start.x, y: scrolled.y };
  expect(held.x, "overlay must be under the pointer (x)").toBeGreaterThan(
    box.x - 5,
  );
  expect(held.x).toBeLessThan(box.x + box.width + 5);
  expect(
    held.y,
    "overlay must be under the pointer (y), not jumped to the corner",
  ).toBeGreaterThan(box.y - 5);
  expect(held.y).toBeLessThan(box.y + box.height + 5);
  await expect
    .poll(() => scrollTop(page), { message: "auto-scroll must keep going" })
    .toBeGreaterThan(first + 200);
  // Cancelled rather than dropped over a sidebar row.
  await page.keyboard.press("Escape");
  await expect(overlay(page)).toHaveCount(0);
  await page.mouse.up();
});
