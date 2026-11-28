import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A file artifact's version picker sits in the image and document preview
// toolbars beside Download and Share, and is touch-sized on a phone. jsdom has
// no boxes and evaluates no media queries, so only a real browser can tell
// whether a 360px tile still holds every control.

const SHOTS = process.env.FILE_VERSION_TOOLBAR_SHOTS;

test.use({
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
});

const TOOLBARS = [
  { toolbar: "Image preview controls", tile: "Image tile", shot: "image" },
  { toolbar: "PDF preview controls", tile: "Document tile", shot: "document" },
] as const;

interface ToolbarReading {
  readonly overflow: number;
  /** Shown controls whose box leaves the toolbar's. */
  readonly outside: readonly string[];
  readonly shown: readonly string[];
}

function readToolbar(page: Page, name: string): Promise<ToolbarReading> {
  return page.getByRole("toolbar", { name }).evaluate((toolbar) => {
    const bounds = toolbar.getBoundingClientRect();
    // Subpixel layout, not an overflow.
    const slack = 0.5;
    const outside: string[] = [];
    const shown: string[] = [];
    for (const control of toolbar.querySelectorAll("button, input")) {
      const box = control.getBoundingClientRect();
      // Folded away by the toolbar's own container query.
      if (box.width === 0 && box.height === 0) continue;
      const label =
        control.getAttribute("aria-label") ?? String(control.textContent);
      shown.push(label);
      if (
        box.left < bounds.left - slack ||
        box.right > bounds.right + slack ||
        box.top < bounds.top - slack ||
        box.bottom > bounds.bottom + slack
      ) {
        outside.push(
          `${label} [${box.left.toFixed(1)}, ${box.right.toFixed(1)}] x [${box.top.toFixed(1)}, ${box.bottom.toFixed(1)}]`,
        );
      }
    }
    return {
      overflow: toolbar.scrollWidth - toolbar.clientWidth,
      outside,
      shown,
    };
  });
}

for (const { toolbar, tile, shot } of TOOLBARS) {
  test(`the ${toolbar} hold the version picker, Download and Share in a 360px tile on touch`, async ({
    page,
  }) => {
    await page.goto(fixture("file-version-toolbar"));
    const bar = page.getByRole("toolbar", { name: toolbar });
    const picker = bar.getByRole("button", {
      name: "File version history: v12 of 15",
    });
    await expect(picker).toBeVisible();
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      "premise: the phone must report a coarse pointer",
    ).toBe(true);
    await nextFrames(page, 2);
    if (SHOTS !== undefined) {
      await page
        .getByRole("region", { name: tile })
        .screenshot({ path: `${SHOTS}/file-version-toolbar-${shot}.png` });
    }

    const width = await page
      .getByRole("region", { name: tile })
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(width, "premise: a phone-width tile").toBe(360);
    const pickerBox = await picker.boundingBox();
    expect(
      pickerBox?.height,
      "premise: the picker is touch-sized",
    ).toBeGreaterThanOrEqual(40);

    const reading = await readToolbar(page, toolbar);
    expect(reading.shown).toEqual(
      expect.arrayContaining([
        "File version history: v12 of 15",
        "Download",
        "Share",
      ]),
    );
    expect(reading.outside).toEqual([]);
    expect(reading.overflow).toBeLessThanOrEqual(0);
  });
}
