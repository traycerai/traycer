import { expect, test, type Locator } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

/**
 * A frozen sandbox's tile says what its kept files cost between why it is
 * frozen and when it is removed, at the narrow tile and a wide window: the
 * line keeps its place, stays on one line, and leaves the removal date on
 * the tile.
 */
async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (result === null) throw new Error("Expected an element box");
  return result;
}

const TILES = [
  { name: "tile-personal", kept: "Kept files $1.23." },
  { name: "tile-team", kept: "Kept files $2.05." },
] as const;

for (const width of [390, 1280] as const) {
  test(`at ${String(width)}px a frozen tile's kept files sit between its cause and its removal date`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture("sandbox-kept-files"));
    await expect(page.locator("html")).toHaveCSS("font-size", "16px");
    for (const tile of TILES) {
      await expect(
        page
          .getByTestId(`shot-${tile.name}`)
          .getByTestId("sandbox-tile-overlay-kept-files"),
      ).toBeVisible();
    }
    await nextFrames(page, 2);
    for (const tile of TILES) {
      const frame = page
        .getByTestId(`shot-${tile.name}`)
        .getByTestId("fixture-tile");
      const overlay = frame.getByTestId("sandbox-tile-overlay");
      const lines = overlay.locator("p");
      await expect(lines).toHaveCount(3);
      await expect(lines.nth(1)).toHaveText(tile.kept);
      await expect(lines.nth(2)).toHaveText(/^Will be removed on /);
      const [cause, kept, removal] = await Promise.all(
        [0, 1, 2].map((index) => box(lines.nth(index))),
      );
      expect(cause.y + cause.height).toBeLessThanOrEqual(kept.y);
      expect(kept.y + kept.height).toBeLessThanOrEqual(removal.y);
      expect(
        await lines.nth(1).evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getClientRects().length;
        }),
      ).toBe(1);
      const tileBox = await box(frame);
      expect(removal.y + removal.height).toBeLessThanOrEqual(
        tileBox.y + tileBox.height,
      );
      expect(
        await overlay.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
    }
  });
}
