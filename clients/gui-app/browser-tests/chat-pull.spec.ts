import { expect, test, type Locator, type Page } from "@playwright/test";

import type { RoleChangesSent } from "./support/chat-pull-globals.d.ts";
import {
  boxOf,
  centreOf,
  fixture,
  nextFrames,
  type Point,
} from "./support/fixtures.ts";

const STRIP_TEXT = "Drop here to make it a bot";
type Side = "right" | "bottom" | "left" | "top" | "rounded corner";

function strip(page: Page) {
  return page.getByText(STRIP_TEXT, { exact: true });
}

function workerRow(page: Page) {
  return page.getByRole("button", { name: "pull-worker-one", exact: true });
}

function botQuestion(page: Page): Locator {
  return page.getByRole("dialog", { name: "Make “pull-worker-one” a bot?" });
}

async function sent(page: Page): Promise<RoleChangesSent> {
  return page.evaluate(() => window.__roleChangesSent ?? []);
}

async function openWindow(page: Page): Promise<void> {
  await page.goto(fixture("chat-pull"));
  await expect(
    page.getByRole("dialog", { name: "Bots, threads and workers" }),
  ).toBeVisible();
  const workers = page.getByRole("button", { name: /workers/ });
  await expect(workers).toBeVisible();
  await workers.click();
  await expect(workerRow(page)).toBeVisible();
  await nextFrames(page, 2);
}

async function startPull(page: Page): Promise<void> {
  const row = workerRow(page);
  const start = await centreOf(row);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y + 8);
  await expect(strip(page)).toBeVisible();
}

async function isOnStrip(
  target: Locator,
  point: { readonly x: number; readonly y: number },
): Promise<boolean> {
  return target.evaluate((element, { x, y }) => {
    return element.contains(document.elementFromPoint(x, y));
  }, point);
}

async function firstOutside(
  target: Locator,
  side: Side,
  box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
): Promise<{ readonly x: number; readonly y: number }> {
  return target.evaluate(
    (element, { side, box }) => {
      for (let pixel = 0.5; pixel <= 10; pixel += 0.5) {
        const point = {
          right: { x: box.x + box.width + pixel, y: box.y + box.height / 2 },
          bottom: { x: box.x + box.width / 2, y: box.y + box.height + pixel },
          left: { x: box.x - pixel, y: box.y + box.height / 2 },
          top: { x: box.x + box.width / 2, y: box.y - pixel },
          "rounded corner": { x: box.x + pixel, y: box.y + pixel },
        }[side];
        if (!element.contains(document.elementFromPoint(point.x, point.y)))
          return point;
      }
      throw new Error(`no outside pixel found on the ${side} edge`);
    },
    { side, box },
  );
}

test("a drop inside the lit strip asks first", async ({ page }) => {
  await openWindow(page);
  await startPull(page);
  const point = await centreOf(strip(page));
  await page.mouse.move(point.x, point.y);
  await expect.poll(() => isOnStrip(strip(page), point)).toBe(true);
  await nextFrames(page, 3);
  await page.mouse.up();
  const question = botQuestion(page);
  await expect(question).toBeVisible();
  expect(await sent(page)).toEqual([]);
  await question.getByRole("button", { name: "Make bot" }).click();
  await expect.poll(() => sent(page)).toEqual(["preview", "change"]);
});

test("letting go just outside the strip asks nothing", async ({ page }) => {
  await openWindow(page);
  const target = strip(page);
  for (const side of [
    "right",
    "bottom",
    "left",
    "top",
    "rounded corner",
  ] as const) {
    await startPull(page);
    const box = await boxOf(target);
    const pointForSide = {
      right: async () =>
        [
          { x: box.x + box.width - 1, y: box.y + box.height / 2 },
          await firstOutside(target, "right", box),
        ] as const,
      bottom: async () =>
        [
          { x: box.x + box.width / 2, y: box.y + box.height - 1 },
          await firstOutside(target, "bottom", box),
        ] as const,
      left: async () =>
        [
          { x: box.x + 1, y: box.y + box.height / 2 },
          await firstOutside(target, "left", box),
        ] as const,
      top: async () =>
        [
          { x: box.x + box.width / 2, y: box.y + 1 },
          await firstOutside(target, "top", box),
        ] as const,
      "rounded corner": async () =>
        [
          { x: box.x + 8, y: box.y + 8 },
          await firstOutside(target, "rounded corner", box),
        ] as const,
    } satisfies Record<Side, () => Promise<readonly [Point, Point]>>;
    const [inside, outside] = await pointForSide[side]();
    await page.mouse.move(inside.x, inside.y);
    await expect.poll(() => isOnStrip(target, inside)).toBe(true);
    await nextFrames(page, 3);
    await expect(target).toHaveClass(/border-solid/);
    await page.mouse.move(outside.x, outside.y);
    await expect.poll(() => isOnStrip(target, outside)).toBe(false);
    await page.mouse.up();
    await expect(target).toHaveCount(0);
    await expect(botQuestion(page)).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
  }
});

test("the lesson's list stays in reach in a narrow pane", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`${fixture("chat-pull")}?lesson=160`);
  const lesson = page.getByRole("dialog", {
    name: "What changed in this task",
  });
  await expect(lesson.getByText("Drag a worker to change it")).toBeAttached();
  const first = lesson
    .getByRole("group", { name: "Now" })
    .getByRole("button", { name: "pull-bot" });
  await first.scrollIntoViewIfNeeded();
  await expect(first).toBeInViewport({ ratio: 1 });
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
});

test("a drag goes on when the pressed row held the pointer first", async ({
  page,
}) => {
  await page.addInitScript(() => {
    document.addEventListener(
      "pointerdown",
      (event) => {
        const target = event.target;
        if (target instanceof Element)
          target
            .closest("button[aria-pressed]")
            ?.setPointerCapture(event.pointerId);
      },
      true,
    );
  });
  await openWindow(page);
  await startPull(page);
  const point = await centreOf(strip(page));
  await page.mouse.move(point.x, point.y);
  await nextFrames(page, 3);
  await page.mouse.up();
  await expect(botQuestion(page)).toBeVisible();
});

test("a drag ends when the list loses the pointer", async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener(
      "pointerdown",
      (event) => {
        (window as Window & { __pointerId?: number }).__pointerId =
          event.pointerId;
      },
      true,
    );
  });
  await openWindow(page);
  await startPull(page);
  const point = await centreOf(strip(page));
  await page.mouse.move(point.x, point.y);
  await nextFrames(page, 3);
  const captured = await page.locator("div.contents").evaluate((area) => {
    const pointer = (window as Window & { __pointerId?: number }).__pointerId;
    if (pointer === undefined || !area.hasPointerCapture(pointer)) return false;
    area.releasePointerCapture(pointer);
    return true;
  });
  expect(captured).toBe(true);
  await page.mouse.move(point.x + 1, point.y + 1);
  await expect(strip(page)).toHaveCount(0);
  await page.mouse.up();
  await nextFrames(page, 2);
  await expect(botQuestion(page)).toHaveCount(0);
  expect(await sent(page)).toEqual([]);
});
