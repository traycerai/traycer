import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A file artifact's version picker sits beside Share link, Download and Share,
// in the image and document preview toolbars and in the file viewer's own header, and
// is touch-sized on a phone. jsdom has no boxes and evaluates no media queries,
// so only a real browser can tell whether a 360px tile still holds every
// control, and whether a 480px header still takes one row.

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
  test(`the ${toolbar} hold the version picker, Share link, Download and Share in a 360px tile on touch`, async ({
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
        "Share link",
        "Download",
        "Share",
      ]),
    );
    expect(reading.outside).toEqual([]);
    expect(reading.overflow).toBeLessThanOrEqual(0);
  });
}

test.describe("a tile wider than its file's actions", () => {
  test.use({ viewport: { width: 480, height: 740 } });

  test("the file header keeps one row, its actions beside the truncated name", async ({
    page,
  }) => {
    await page.goto(fixture("file-version-toolbar"));
    const tile = page.getByRole("region", { name: "Header tile" });
    await expect(
      tile.getByRole("button", { name: "File version history: v12 of 15" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      "premise: the phone must report a coarse pointer",
    ).toBe(true);
    await nextFrames(page, 2);
    if (SHOTS !== undefined) {
      await tile.screenshot({
        path: `${SHOTS}/file-version-toolbar-header.png`,
      });
    }

    const reading = await tile.evaluate((element) => {
      const header = element.firstElementChild;
      const name = header?.querySelector("span");
      if (!(header instanceof HTMLElement) || !(name instanceof HTMLElement)) {
        throw new Error("the header or its file name is missing");
      }
      const style = getComputedStyle(header);
      const controls = Array.from(header.querySelectorAll("button"), (button) =>
        button.getBoundingClientRect(),
      );
      const nameBox = name.getBoundingClientRect();
      const bounds = header.getBoundingClientRect();
      return {
        tileWidth: element.getBoundingClientRect().width,
        controlCount: controls.length,
        // What the header holds beyond its own padding and border.
        contentHeight:
          bounds.height -
          parseFloat(style.paddingTop) -
          parseFloat(style.paddingBottom) -
          parseFloat(style.borderTopWidth) -
          parseFloat(style.borderBottomWidth),
        tallestControl: Math.max(...controls.map((box) => box.height)),
        besideName: controls.every(
          (box) =>
            box.left >= nameBox.right &&
            box.top < nameBox.bottom &&
            box.bottom > nameBox.top,
        ),
        insideHeader: controls.every(
          (box) => box.left >= bounds.left && box.right <= bounds.right + 0.5,
        ),
        nameTruncated: name.scrollWidth > name.clientWidth,
        nameWidth: nameBox.width,
      };
    });
    expect(reading.tileWidth, "premise: a 480px tile").toBeCloseTo(480, 0);
    expect(
      reading.controlCount,
      "premise: picker, Share link, Download and Share",
    ).toBe(4);
    expect(
      reading.nameTruncated,
      "premise: the name is longer than its room",
    ).toBe(true);
    expect(reading.besideName).toBe(true);
    expect(reading.contentHeight).toBeCloseTo(reading.tallestControl, 0);
    expect(reading.insideHeader).toBe(true);
    // Enough of the name is left to read.
    expect(reading.nameWidth).toBeGreaterThanOrEqual(64);
  });
});
