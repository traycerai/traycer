import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  capsuleOf,
  expectActionsShown,
  settledBubble,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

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
  await bubble.hover({ position: { x: 30, y: 10 } });
  await expectActionsShown(capsule);
  await nextFrames(page, 4);
  await expect(capsule).toHaveAttribute("data-placement", "beside");
  return capsule;
}

async function expectCapsuleAtFirstRowTop(capsule: Locator): Promise<void> {
  const offset = await capsule.evaluate((element) => {
    const row = element.closest("[data-row-key]");
    if (row === null) throw new Error("the capsule has no transcript row");
    return (
      element.getBoundingClientRect().top - row.getBoundingClientRect().top
    );
  });
  expect(
    Math.abs(offset),
    "the first row has no day line above its bubble",
  ).toBeLessThanOrEqual(1);
}

async function expectPaintContained(capsule: Locator): Promise<void> {
  const violations = await capsule.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const shadows = getComputedStyle(element).boxShadow;
    let spread = 0;
    for (const shadow of shadows.split(/,(?![^()]*\))/)) {
      if (/\binset\b/.test(shadow)) continue;
      const lengths = [...shadow.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map(
        (match) => Number(match[1]),
      );
      if (
        lengths.length >= 4 &&
        lengths[0] === 0 &&
        lengths[1] === 0 &&
        lengths[2] === 0
      ) {
        spread = Math.max(spread, lengths[3]);
      }
    }
    const painted = {
      top: rect.top - spread,
      bottom: rect.bottom + spread,
      left: rect.left - spread,
      right: rect.right + spread,
    };
    const failures: string[] = [];
    for (
      let ancestor = element.parentElement;
      ancestor !== null;
      ancestor = ancestor.parentElement
    ) {
      const style = getComputedStyle(ancestor);
      const clips =
        /paint|content|strict/.test(style.contain) ||
        style.overflow !== "visible" ||
        style.overflowX !== "visible" ||
        style.overflowY !== "visible";
      if (!clips) continue;
      const bounds = ancestor.getBoundingClientRect();
      const cuts = [
        ["top", bounds.top - painted.top],
        ["bottom", painted.bottom - bounds.bottom],
        ["left", bounds.left - painted.left],
        ["right", painted.right - bounds.right],
      ] as const;
      for (const [edge, amount] of cuts) {
        if (amount > 0.01)
          failures.push(
            `${ancestor.tagName.toLowerCase()}[${ancestor.getAttribute("data-row-key") ?? ancestor.getAttribute("data-testid") ?? ""}] ${edge} clips ${amount.toFixed(2)}px`,
          );
      }
    }
    return failures;
  });
  expect(
    violations,
    `The capsule edge is clipped: ${violations.join("; ")}`,
  ).toEqual([]);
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

test("keeps the message actions capsule edge whole under another bot message", async ({
  page,
}) => {
  await openScene(page, "dark", false);
  const capsule = await showCapsule(page, "block:capsule-reacted");
  await expectPaintContained(capsule);
  await expectWholeHairline(page, capsule);
});

test("keeps the message actions capsule edge whole on the first chat row", async ({
  page,
}) => {
  await openScene(page, "dark", true);
  const capsule = await showCapsule(page, "block:capsule-long");
  await expectCapsuleAtFirstRowTop(capsule);
  await expectPaintContained(capsule);
  await expectWholeHairline(page, capsule);
});

test("keeps the message actions capsule edge whole under another bot message in light theme", async ({
  page,
}) => {
  await openScene(page, "light", false);
  const capsule = await showCapsule(page, "block:capsule-reacted");
  await expectPaintContained(capsule);
  await expectWholeHairline(page, capsule);
});
