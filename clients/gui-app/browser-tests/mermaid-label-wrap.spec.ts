import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Browser regression: a mermaid label too long for one line wraps when the page
// zoom makes its box measure a fraction of a pixel off mermaid's limit.
//
// Mermaid 11 wraps a label only when its box measures exactly 200px. At 90% and
// 175% zoom in the desktop app it measures 200.00003, so the label stayed on one
// line and was cut off. `patches/mermaid@<version>.patch` allows for the
// difference, and bun drops that patch without a word when the version changes.
//
// Chrome's device-metrics emulation does not reproduce those measurements, so
// the page reports them itself. The wrapping is mermaid's own.

const SUBPIXEL_ERROR = 0.00003;

test("a long label wraps inside its box when it measures a subpixel too wide", async ({
  page,
}) => {
  await page.addInitScript((error) => {
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const [box = new DOMRect()] = this.getClientRects();
      return new DOMRect(box.x, box.y, box.width + error, box.height);
    };
  }, SUBPIXEL_ERROR);
  await page.goto(fixture("mermaid-dialog-focus"));

  const label = page
    .locator("foreignObject > div")
    .filter({ hasText: "App page" });
  await expect(label).toBeVisible();
  const { textWidth, boxWidth } = await label.evaluate((element) => ({
    textWidth: element.scrollWidth,
    boxWidth: element.clientWidth,
  }));
  expect(textWidth).toBeLessThanOrEqual(boxWidth);
});
