import { inflateSync } from "node:zlib";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  capsuleOf,
  expectActionsShown,
  settledBubble,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __courierBubbleLineRoom?: {
      readonly ready: true;
      readonly setTheme: (mode: "light" | "dark") => void;
    };
  }
}

test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });

interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly data: Uint8Array;
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function decodePng(png: Buffer): Pixels {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const chunks: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const kind = png.toString("ascii", offset + 4, offset + 8);
    const chunk = png.subarray(offset + 8, offset + 8 + length);
    if (kind === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      colorType = chunk[9];
    } else if (kind === "IDAT") chunks.push(chunk);
    else if (kind === "IEND") break;
    offset += 12 + length;
  }
  if (colorType !== 2 && colorType !== 6) {
    throw new Error(`unsupported PNG color type ${String(colorType)}`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(chunks));
  const data = new Uint8Array(width * height * channels);
  const stride = width * channels;
  const previous = new Uint8Array(stride);
  let source = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[source];
    source += 1;
    const row = data.subarray(y * stride, (y + 1) * stride);
    row.set(raw.subarray(source, source + stride));
    source += stride;
    for (let i = 0; i < row.length; i += 1) {
      const left = i >= channels ? row[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      if (filter === 1) row[i] = (row[i] + left) & 255;
      else if (filter === 2) row[i] = (row[i] + up) & 255;
      else if (filter === 3)
        row[i] = (row[i] + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const dl = Math.abs(estimate - left);
        const du = Math.abs(estimate - up);
        const dul = Math.abs(estimate - upLeft);
        const paeth = dl <= du && dl <= dul ? left : du <= dul ? up : upLeft;
        row[i] = (row[i] + paeth) & 255;
      }
    }
    previous.set(row);
  }
  return { width, height, channels, data };
}

function pixelAt(png: Pixels, x: number, y: number): Rgb {
  const index = (y * png.width + x) * png.channels;
  return {
    r: png.data[index],
    g: png.data[index + 1],
    b: png.data[index + 2],
  };
}

function difference(a: Rgb, b: Rgb): number {
  return Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);
}

function near(a: Rgb, b: Rgb, tolerance: number): boolean {
  return (
    Math.abs(a.r - b.r) <= tolerance &&
    Math.abs(a.g - b.g) <= tolerance &&
    Math.abs(a.b - b.b) <= tolerance
  );
}

async function openScene(
  page: Page,
  theme: "dark" | "light" = "dark",
  greeted = false,
): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=capsule&react=1${greeted ? "&greeted=1" : ""}`,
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
  const left = Math.floor(box.x);
  const top = Math.floor(box.y);
  const width = Math.ceil(box.width);
  const height = Math.ceil(box.height);
  const png = decodePng(
    await page.screenshot({
      clip: { x: left - 4, y: top - 4, width: width + 8, height: height + 8 },
    }),
  );
  const middleY = Math.floor(height / 2) + 4;
  const fill = pixelAt(png, 4 + 2, middleY);
  let hairline = pixelAt(png, 4, middleY);
  for (let x = 1; x <= 6; x += 1) {
    const sample = pixelAt(png, x, middleY);
    if (difference(sample, fill) > difference(hairline, fill))
      hairline = sample;
  }
  const middleX = Math.floor(width / 2) + 4;
  const topSamples = Array.from({ length: 6 }, (_, y) =>
    pixelAt(png, middleX, y),
  );
  expect(
    topSamples.some((sample) => near(sample, hairline, 6)),
    `The top edge should show the side hairline ${JSON.stringify(hairline)}; sampled ${JSON.stringify(topSamples)}`,
  ).toBe(true);
}

test("keeps the message actions capsule edge whole under another bot message", async ({
  page,
}) => {
  await openScene(page);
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
  await openScene(page, "light");
  const capsule = await showCapsule(page, "block:capsule-reacted");
  await expectPaintContained(capsule);
  await expectWholeHairline(page, capsule);
});
