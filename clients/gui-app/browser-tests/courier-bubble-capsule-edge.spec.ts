import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  capsuleOf,
  expectActionsShown,
  settledBubble,
  tabUntilFocused,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames, pinFixtureDate } from "./support/fixtures.ts";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });

type Rgb = readonly [number, number, number];

function pixelAt(
  pixels: readonly number[],
  width: number,
  x: number,
  y: number,
): Rgb {
  const index = (y * width + x) * 3;
  return [pixels[index], pixels[index + 1], pixels[index + 2]];
}

function difference(a: Rgb, b: Rgb): number {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

function near(a: Rgb, b: Rgb, tolerance: number): boolean {
  return a.every((channel, index) => Math.abs(channel - b[index]) <= tolerance);
}

function average(samples: readonly Rgb[]): Rgb {
  return [
    Math.round(
      samples.reduce((sum, sample) => sum + sample[0], 0) / samples.length,
    ),
    Math.round(
      samples.reduce((sum, sample) => sum + sample[1], 0) / samples.length,
    ),
    Math.round(
      samples.reduce((sum, sample) => sum + sample[2], 0) / samples.length,
    ),
  ];
}

async function screenshotPixels(
  page: Page,
  clip: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
): Promise<readonly number[]> {
  const screenshot = await page.screenshot({ clip });
  return page.evaluate(async (base64) => {
    const response = await fetch(`data:image/png;base64,${base64}`);
    const image = await createImageBitmap(await response.blob());
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("could not read screenshot pixels");
    context.drawImage(image, 0, 0);
    const rgba = context.getImageData(0, 0, image.width, image.height).data;
    const pixels: number[] = [];
    for (let index = 0; index < rgba.length; index += 4) {
      pixels.push(rgba[index], rgba[index + 1], rgba[index + 2]);
    }
    image.close();
    return pixels;
  }, screenshot.toString("base64"));
}

async function openScene(
  page: Page,
  theme: "dark" | "light",
  greeted: boolean,
): Promise<void> {
  let greeting = "";
  if (greeted) greeting = "&greeted=1";
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=capsule&react=1${greeting}`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await page.evaluate(
    (mode) => window.__courierBubbleLineRoom?.setTheme(mode),
    theme,
  );
  await nextFrames(page, 4);
}

async function showCapsule(page: Page, text: string): Promise<Locator> {
  const { bubble, group } = await settledBubble(page, text);
  const capsule = capsuleOf(group);
  await bubble.hover({ position: { x: 30, y: 20 } });
  await expectActionsShown(capsule);
  await nextFrames(page, 4);
  return capsule;
}

async function expectCapsuleInItsRail(capsule: Locator): Promise<void> {
  const geometry = await capsule.evaluate((element) => {
    const group = element.closest("[data-courier-bubble-group]");
    const bubble = group?.querySelector("[data-courier-bubble-box]") ?? null;
    const scroller = document.querySelector(
      "[data-testid='chat-messages-scroll']",
    );
    if (bubble === null || scroller === null)
      throw new Error("the bubble or transcript list is missing");
    const pillRect = element.getBoundingClientRect();
    const bubbleRect = bubble.getBoundingClientRect();
    const listRect = scroller.getBoundingClientRect();
    return {
      capsuleTop: pillRect.top,
      expectedTop: Math.max(bubbleRect.top - 19, listRect.top),
      capsuleBottom: pillRect.bottom,
      bubbleBottom: bubbleRect.bottom,
    };
  });
  expect(
    Math.abs(geometry.capsuleTop - geometry.expectedTop),
  ).toBeLessThanOrEqual(1);
  expect(geometry.capsuleBottom).toBeLessThanOrEqual(geometry.bubbleBottom);
}

async function expectUpperKeyHit(capsule: Locator): Promise<void> {
  const keyHit = await capsule.evaluate((line) => {
    const button = line.querySelector<HTMLElement>("button");
    if (button === null) throw new Error("the pill has no key");
    const buttonRect = button.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    const hit = document.elementFromPoint(
      (buttonRect.left + buttonRect.right) / 2,
      lineRect.top + 6,
    );
    return hit !== null && button.contains(hit);
  });
  expect(keyHit).toBe(true);
}

async function expectWholeHairline(
  page: Page,
  capsule: Locator,
): Promise<void> {
  const box = await capsule.boundingBox();
  if (box === null) throw new Error("the shown capsule has no box");
  const left = Math.round(box.x);
  const top = Math.round(box.y);
  const width = Math.ceil(box.width);
  const height = Math.ceil(box.height);
  const pixels = await screenshotPixels(page, {
    x: left - 4,
    y: top - 4,
    width: width + 8,
    height: height + 8,
  });
  const shotWidth = width + 8;
  const middleY = Math.floor(height / 2) + 4;
  const middleX = Math.floor(width / 2) + 4;
  const fill = pixelAt(pixels, shotWidth, 10, middleY);
  const sideProfile = [-2, -1, 0, 1, 2].map((offset) =>
    average(
      [-1, 0, 1].map((row) =>
        pixelAt(pixels, shotWidth, 4 + offset, middleY + row),
      ),
    ),
  );
  const topProfile = [-2, -1, 0, 1, 2].map((offset) =>
    average(
      [-1, 0, 1].map((column) =>
        pixelAt(pixels, shotWidth, middleX + column, 4 + offset),
      ),
    ),
  );
  const profilesMatch = topProfile.every((sample, index) => {
    let tolerance = 8;
    if (index < 2) tolerance = 16;
    return near(sample, sideProfile[index], tolerance);
  });
  const sideHasEdge = sideProfile.some(
    (sample) => difference(sample, fill) > 8,
  );
  expect(
    profilesMatch && sideHasEdge,
    `Top profile ${JSON.stringify(topProfile)} should match side profile ${JSON.stringify(sideProfile)}; fill ${JSON.stringify(fill)}`,
  ).toBe(true);
}

test("the top pill paints fully over the previous bot row", async ({
  page,
}) => {
  await openScene(page, "dark", false);
  const capsule = await showCapsule(page, "block:capsule-reacted");
  await expectUpperKeyHit(capsule);
  await expectWholeHairline(page, capsule);
});

test("the first row's pill stays in its rail near the list top, and Tab reaches it", async ({
  page,
}) => {
  await openScene(page, "dark", true);
  const { bubble, group } = await settledBubble(page, "block:capsule-long");
  const capsule = capsuleOf(group);
  await bubble.hover({ position: { x: 30, y: 20 } });
  await expectActionsShown(capsule);
  await expectCapsuleInItsRail(capsule);
  await expectUpperKeyHit(capsule);
  await bubble.focus();
  await tabUntilFocused(page, "Reply");
  const reply = capsule.getByRole("button", { name: "Reply" });
  await expect(reply).toBeFocused();
  const keyHit = await reply.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const line = button.closest<HTMLElement>(
      "[data-testid='courier-bubble-line']",
    );
    if (line === null) throw new Error("the pill is missing");
    const hit = document.elementFromPoint(
      (rect.left + rect.right) / 2,
      line.getBoundingClientRect().top + 6,
    );
    return hit !== null && button.contains(hit);
  });
  expect(keyHit).toBe(true);
});

test("the top pill stays visible in light theme", async ({ page }) => {
  await openScene(page, "light", false);
  const capsule = await showCapsule(page, "block:capsule-reacted");
  await expectUpperKeyHit(capsule);
  await expectWholeHairline(page, capsule);
});
