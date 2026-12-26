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

interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

const cameraText = (page: Page) => page.getByLabel("Camera");

/** The camera the canvas asked to keep, once it differs from `previous`. */
async function cameraAfter(page: Page, previous: string): Promise<Camera> {
  await expect(cameraText(page)).not.toHaveText(previous);
  return JSON.parse(await cameraText(page).innerText()) as Camera;
}

async function pointAt(page: Page, box: Box): Promise<void> {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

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

test.describe("a wheel over the office floor and its notice", () => {
  for (const { width, form } of [
    { width: 200, form: "above" },
    { width: 600, form: "on" },
  ]) {
    test(`a swipe that starts on Try again, with the notice ${form} the floor, moves the floor and is not the shell's`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("comm-graph-notice")}?mode=office&width=${String(width)}`,
      );
      const floor = canvas(page);
      const retry = page.getByRole("button", { name: "Try again" });
      const [area, button] = [await boxOf(floor), await boxOf(retry)];
      expect(button.y + button.height <= area.y).toBe(form === "above");
      // A first swipe on the floor leaves the camera in the person's hands.
      await expect(cameraText(page)).toHaveText("null");
      await pointAt(page, area);
      await page.mouse.wheel(30, 0);
      const before = await cameraAfter(page, "null");
      const beforeText = await cameraText(page).innerText();

      await pointAt(page, button);
      await page.mouse.wheel(30, 0);

      const after = await cameraAfter(page, beforeText);
      expect(after.x).not.toBeCloseTo(before.x, 0);
      expect(after.y).toBeCloseTo(before.y, 5);
      expect(after.zoom).toBe(before.zoom);
      await expect(page.getByLabel("Swipe ownership")).toHaveText(
        JSON.stringify({ back: true, forward: true }),
      );
    });
  }

  test("a ctrl+wheel keeps the point of the floor under the pointer", async ({
    page,
  }) => {
    // The notice is above the floor here, so the floor does not begin where
    // the frame around both does.
    await page.goto(`${fixture("comm-graph-notice")}?mode=office&width=200`);
    const area = await boxOf(canvas(page));
    // Whole pixels, as a wheel event reports its pointer.
    const pointer = {
      x: Math.round(area.x + area.width / 4),
      y: Math.round(area.y + area.height / 4),
    };
    const point = { x: pointer.x - area.x, y: pointer.y - area.y };
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.wheel(10, 0);
    const before = await cameraAfter(page, "null");
    const beforeText = await cameraText(page).innerText();

    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");

    const after = await cameraAfter(page, beforeText);
    expect(after.zoom).toBeGreaterThan(before.zoom);
    for (const axis of ["x", "y"] as const) {
      expect((point[axis] - after[axis]) / after.zoom).toBeCloseTo(
        (point[axis] - before[axis]) / before.zoom,
        0,
      );
    }
  });
});
