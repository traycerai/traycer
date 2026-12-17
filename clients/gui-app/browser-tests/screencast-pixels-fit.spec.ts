import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A picture of another shape than the pane is drawn whole, scaled to fit and
// never enlarged past it or cut: the phone's pane is 402x691 and the picture
// the host sent first is 217x666. What the browser paints inside an
// `object-fit` box is what jsdom cannot decide, so the spec reads pixels.

const PANE = { width: 402, height: 691 };
const PICTURE = { width: 217, height: 666 };
const MARK = 12;
/** The picture scaled to fit the pane, anchored at its top left. */
const SCALE = Math.min(
  PANE.width / PICTURE.width,
  PANE.height / PICTURE.height,
);
const DRAWN_WIDTH = PICTURE.width * SCALE;

interface Extent {
  readonly count: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** The painted extent of the pixels `matches` selects in a screenshot. */
function extentOf(
  page: Page,
  screenshot: Buffer,
  colour: "red" | "blue",
): Promise<Extent> {
  return page.evaluate(
    async ({ base64, wanted }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      );
      let count = 0;
      let left = width;
      let right = -1;
      let top = height;
      let bottom = -1;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const at = (y * width + x) * 4;
          const r = data[at] ?? 0;
          const g = data[at + 1] ?? 0;
          const b = data[at + 2] ?? 0;
          const hit =
            wanted === "red"
              ? r > 200 && g < 60 && b < 60
              : b > 200 && r < 60 && g < 60;
          if (!hit) continue;
          count += 1;
          left = Math.min(left, x);
          right = Math.max(right, x + 1);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y + 1);
        }
      }
      return { count, left, right, top, bottom };
    },
    { base64: screenshot.toString("base64"), wanted: colour },
  );
}

async function paneScreenshot(page: Page, box: Locator): Promise<Buffer> {
  await nextFrames(page, 2);
  return box.screenshot();
}

test("a picture of another shape is drawn whole, scaled to fit, and neither enlarged nor cut", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto(fixture("screencast-pixels-fit"), { timeout: 280_000 });
  const box = page.getByTestId("box");
  const picture = page.getByAltText("Browser screencast");
  await expect(picture).toHaveJSProperty("naturalWidth", PICTURE.width);
  await expect(box).toBeVisible();
  const size = await box.boundingBox();
  expect(size?.width).toBe(PANE.width);
  expect(size?.height).toBe(PANE.height);

  const shot = await paneScreenshot(page, box);
  const red = await extentOf(page, shot, "red");
  const blue = await extentOf(page, shot, "blue");

  // Whole: each square keeps about its scaled area, and lies inside the pane.
  const area = (MARK * SCALE) ** 2;
  expect(red.count, "the bottom-right square is in view").toBeGreaterThan(
    area * 0.7,
  );
  expect(blue.count, "the top-right square is in view").toBeGreaterThan(
    area * 0.7,
  );
  for (const mark of [red, blue]) {
    expect(mark.left).toBeGreaterThanOrEqual(0);
    expect(mark.top).toBeGreaterThanOrEqual(0);
    expect(mark.right).toBeLessThanOrEqual(PANE.width);
    expect(mark.bottom).toBeLessThanOrEqual(PANE.height);
  }
  // Not enlarged: the picture ends at its scaled width, not the pane's.
  expect(Math.abs(red.right - DRAWN_WIDTH)).toBeLessThanOrEqual(3);
  expect(Math.abs(blue.right - DRAWN_WIDTH)).toBeLessThanOrEqual(3);
  expect(red.right).toBeLessThan(PANE.width / 1.5);
  // Not cut: its bottom row is the pane's last, its top row the pane's first.
  expect(PANE.height - red.bottom).toBeLessThanOrEqual(3);
  expect(blue.top).toBeLessThanOrEqual(3);
});
