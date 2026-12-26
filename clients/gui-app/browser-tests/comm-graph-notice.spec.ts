import { expect, test, type Page } from "@playwright/test";
import { boxOf, fixture, type Box } from "./support/fixtures.ts";

/**
 * What a person presses on the canvas. The agents are left out: they are its
 * picture, and move with its camera.
 */
const CONTROLS =
  'button:not([data-testid^="comm-graph-node-"], [aria-label^="Open "])';

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

function expectInside(inner: Box, outer: Box): void {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
}

/** The graph's or the office's own area, which the notice is on or above. */
const canvas = (page: Page) => page.locator('[role="status"] + *');

test.describe("communication graph notice on its canvas", () => {
  for (const { mode, width, font, above, controls } of [
    { mode: "office", width: 120, font: 16, above: true, controls: 7 },
    { mode: "office", width: 240, font: 16, above: false, controls: 7 },
    { mode: "graph", width: 120, font: 16, above: true, controls: 5 },
    { mode: "graph", width: 240, font: 16, above: false, controls: 5 },
    // The graph's own controls do not shrink with the text.
    { mode: "graph", width: 240, font: 10, above: false, controls: 5 },
    // Too narrow by the limit in pixels alone, then by the one in rem alone.
    { mode: "graph", width: 200, font: 10, above: true, controls: 5 },
    { mode: "office", width: 240, font: 20, above: true, controls: 7 },
  ]) {
    test(`on a ${String(width)}px ${mode} with a ${String(font)}px font lies ${above ? "above" : "on"} the canvas, clear of its controls`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("comm-graph-notice")}?mode=${mode}&width=${String(width)}&font=${String(font)}`,
      );
      const tile = page.getByTestId("tile");
      const notice = page.getByTestId("comm-graph-notice");
      const retry = page.getByRole("button", { name: "Try again" });
      const others = tile.locator(CONTROLS).filter({ hasNotText: "Try again" });
      await expect(others).toHaveCount(controls);
      await expect(page.locator("html")).toHaveCSS(
        "font-size",
        `${String(font)}px`,
      );

      const [outer, area, line, button] = [
        await boxOf(tile),
        await boxOf(canvas(page)),
        await boxOf(notice),
        await boxOf(retry),
      ];
      expectInside(line, outer);
      expectInside(button, outer);
      if (above) {
        expect(line.y + line.height).toBeLessThanOrEqual(area.y);
      } else {
        expectInside(line, area);
      }
      for (const control of await others.all()) {
        const box = await boxOf(control);
        expect(overlaps(line, box), control.toString()).toBe(false);
        expect(overlaps(button, box), control.toString()).toBe(false);
      }

      await retry.click();

      await expect(page.getByLabel("Retries")).toHaveText("1");
    });
  }
});
