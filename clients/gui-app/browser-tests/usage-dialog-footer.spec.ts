import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";
import { waitForFiniteAnimations } from "./support/layout-editor/waits.ts";

// The task Usage dialog's footer. Below 28rem it stacks its buttons (the two
// export buttons, then "View full dashboard") with an 8px gap. On touch each is
// finger-tall (`min-h-11`), so the touch scope's hit-slop, which would
// otherwise reach 44px around a 28px button, no longer fills that gap: a tap
// in the gap lands on neither. With a mouse, at any width, each keeps the
// small button's height. The fixture is `sandbox-usage-flow?usage=1`, whose
// host answers the usage summary so the export buttons are drawn.

const BUTTONS = [
  "epic-usage-copy-image",
  "epic-usage-download-image",
  "epic-usage-view-full-dashboard",
] as const;
const MIN_TOUCH_PX = 43.5;
const SMALL_BUTTON_PX = 28;

async function openFooter(page: Page): Promise<Locator> {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      if (url.port === "9") await route.abort();
      else await route.continue();
    } else await route.abort();
  });
  await page.goto(`${fixture("sandbox-usage-flow")}?usage=1`);
  await page.getByTestId("open-usage").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // The export buttons are drawn once the summary has loaded.
  await expect(dialog.getByTestId(BUTTONS[0])).toBeVisible();
  // The dialog zooms in from 95%: measure it at rest, not mid-zoom.
  await waitForFiniteAnimations(page);
  return dialog;
}

interface Box {
  readonly y: number;
  readonly height: number;
}

async function boxesOf(dialog: Locator): Promise<readonly Box[]> {
  const boxes: Box[] = [];
  for (const id of BUTTONS) {
    const found = await dialog.getByTestId(id).boundingBox();
    if (found === null) throw new Error(`${id} has no box`);
    boxes.push({ y: found.y, height: found.height });
  }
  return boxes.toSorted((a, b) => a.y - b.y);
}

/** Whether the element at the centre column, at `y`, is inside one of the buttons. */
async function hitsAButton(dialog: Locator, y: number): Promise<boolean> {
  return dialog.evaluate(
    (node, args) => {
      const first = node.querySelector<HTMLElement>(
        `[data-testid="${args.ids[0]}"]`,
      );
      if (first === null) throw new Error("no first button");
      const box = first.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, args.y);
      return (
        hit !== null &&
        args.ids.some((id) => hit.closest(`[data-testid="${id}"]`) !== null)
      );
    },
    { ids: [...BUTTONS], y },
  );
}

for (const width of [360, 390] as const) {
  test.describe(`touch phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 740 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("every stacked footer button is finger-tall and a point in the gap hits none", async ({
      page,
    }) => {
      const dialog = await openFooter(page);

      const boxes = await boxesOf(dialog);
      expect(boxes).toHaveLength(3);
      for (const box of boxes) {
        expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
      }
      for (let index = 1; index < boxes.length; index += 1) {
        const above = boxes[index - 1];
        const below = boxes[index];
        const gapTop = above.y + above.height;
        // Stacked: the next button starts below the previous one.
        expect(below.y).toBeGreaterThan(gapTop - 0.5);
        expect(below.y - gapTop).toBeGreaterThan(2);
        expect(await hitsAButton(dialog, (gapTop + below.y) / 2)).toBe(false);
      }
    });
  });
}

for (const [name, width, height] of [
  ["a 390 window with a mouse", 390, 740],
  ["desktop at 1280", 1280, 800],
] as const) {
  test.describe(name, () => {
    test.use({ viewport: { width, height } });

    test("each footer button keeps the small button's height", async ({
      page,
    }) => {
      const dialog = await openFooter(page);

      const boxes = await boxesOf(dialog);
      expect(boxes).toHaveLength(3);
      for (const box of boxes) {
        expect(Math.abs(box.height - SMALL_BUTTON_PX)).toBeLessThanOrEqual(1);
      }
    });
  });
}
