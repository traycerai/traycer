import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames, type Box } from "./support/fixtures.ts";
import {
  findBar,
  findBox,
  openFindFixture,
  reading,
} from "./support/page-find.ts";

// The app's find bar over a PDF, a Word and a PowerPoint file, each in its
// real viewer with its real finder: what gets painted, where the bar lies, and
// real typing while the viewer is still on its way.

declare global {
  interface Window {
    /** `document-find.tsx`'s probe. */
    __documentFind?: {
      readonly showViewer: () => void;
      readonly replaceFile: () => void;
    };
  }
}

test.use({ viewport: { width: 1000, height: 700 } });

const VIEWERS = [
  {
    kind: "pdf",
    name: "a PDF file",
    search: "Search document",
    pageField: "Page number",
  },
  {
    kind: "docx",
    name: "a Word file",
    search: "Search document",
    pageField: "Page number",
  },
  {
    kind: "pptx",
    name: "a PowerPoint file",
    search: "Search slides",
    pageField: "Slide number",
  },
];

/** A phone's width, the narrowest the bar is promised one row at. */
const PHONE_WIDTH = 360;

async function open(page: Page, query: string): Promise<void> {
  await openFindFixture(page, `${fixture("document-find")}?${query}`, {});
}

/**
 * The boxes of the hits on screen: a PDF's are spans over its pages, a Word or
 * PowerPoint file's are ranges in the highlight registry.
 */
function hits(page: Page): Promise<{ current: Box[]; others: Box[] }> {
  return page.evaluate(() => {
    const current: Box[] = [];
    const others: Box[] = [];
    const add = (into: Box[], { x, y, width, height }: DOMRect): void => {
      into.push({ x, y, width, height });
    };
    for (const span of document.querySelectorAll(".textLayer .highlight"))
      add(
        span.classList.contains("selected") ? current : others,
        span.getBoundingClientRect(),
      );
    for (const [name, highlight] of CSS.highlights)
      for (const range of highlight)
        if (range instanceof Range)
          add(
            name.startsWith("traycer-find-active") ? current : others,
            range.getBoundingClientRect(),
          );
    return { current, others };
  });
}

async function paintedCount(page: Page): Promise<number> {
  const { current, others } = await hits(page);
  return current.length + others.length;
}

/** How much of a box on screen is the current hit's orange, amber, or ink. */
async function colours(
  page: Page,
  box: Box,
): Promise<{ orange: number; amber: number; ink: number }> {
  const png = await page.screenshot({ clip: box });
  return page.evaluate(async (data) => {
    const response = await fetch(`data:image/png;base64,${data}`);
    const image = await createImageBitmap(await response.blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext(
      "2d",
    );
    if (context === null) throw new Error("no canvas context");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const count = { orange: 0, amber: 0, ink: 0 };
    for (let at = 0; at < pixels.length; at += 4) {
      const [r = 0, g = 0, b = 0] = pixels.subarray(at, at + 3);
      if (r > 225 && g > 90 && g < 145 && b < 60) count.orange += 1;
      if (r > 240 && g > 215 && g < 245 && b > 110 && b < 185) count.amber += 1;
      if (r + g + b < 180) count.ink += 1;
    }
    const total = pixels.length / 4;
    return {
      orange: count.orange / total,
      amber: count.amber / total,
      ink: count.ink / total,
    };
  }, png.toString("base64"));
}

function selectionIn(page: Page): Promise<Array<number | null> | null> {
  return findBox(page).evaluate((element) =>
    element instanceof HTMLInputElement
      ? [element.selectionStart, element.selectionEnd]
      : null,
  );
}

/** How far down the document the reader is. */
function scrolledBy(page: Page): Promise<number> {
  return page.evaluate(() =>
    Math.max(
      ...Array.from(document.querySelectorAll("*"), (node) => node.scrollTop),
    ),
  );
}

/** The current hit, once it is wholly inside the window. */
async function expectCurrentHitInView(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const box = (await hits(page)).current.at(0);
      return box !== undefined && box.y >= 0 && box.y + box.height <= 700;
    })
    .toBe(true);
}

/**
 * The open bar, just under the viewer's toolbar at the right edge and all on
 * one row, reading a count and then the widest thing it says here.
 */
async function expectBarBelowToolbarOnOneRow(
  page: Page,
  width: number,
): Promise<void> {
  await expect(findBox(page)).toBeFocused();
  for (const [words, count] of [
    ["harbour", "1 of 3"],
    ["zzz", "No matches"],
  ]) {
    await findBox(page).fill(words);
    await expect(reading(page)).toHaveText(count);
    const toolbar = await boxOf(page.getByRole("toolbar"));
    const bar = await boxOf(findBar(page));
    const gap = bar.y - (toolbar.y + toolbar.height);
    expect(gap, `gap under the toolbar at ${width}`).toBeGreaterThanOrEqual(0);
    expect(gap, `gap under the toolbar at ${width}`).toBeLessThan(16);
    expect(bar.x, `left edge at ${width}`).toBeGreaterThanOrEqual(0);
    const fromRight = width - (bar.x + bar.width);
    expect(fromRight, `right edge at ${width}`).toBeGreaterThanOrEqual(0);
    expect(fromRight, `right edge at ${width}`).toBeLessThan(16);

    const box = await boxOf(findBox(page));
    const middle = box.y + box.height / 2;
    for (const part of [
      reading(page),
      ...(await findBar(page).getByRole("button").all()),
    ]) {
      const { y, height } = await boxOf(part);
      expect(
        Math.abs(y + height / 2 - middle),
        `${part.toString()} off the row at ${width}`,
      ).toBeLessThan(4);
    }
  }
}

for (const viewer of VIEWERS) {
  test(`${viewer.name}: the bar counts, steps, paints and clears its hits, and opens again without searching`, async ({
    page,
  }) => {
    // The clock the quiet after reopening is measured on. It runs on its own
    // until then, so the file loads as it would.
    await page.clock.install();
    await open(page, `viewer=${viewer.kind}`);
    const searchButton = page.getByRole("button", { name: viewer.search });
    await expect(searchButton).toBeEnabled();
    await searchButton.click();
    await expect(findBox(page)).toBeFocused();
    await page.keyboard.type("harbour");
    await expect(reading(page)).toHaveText("1 of 3");

    // Every hit amber, the current one solid orange with its letters in ink.
    await expect
      .poll(async () => {
        const { current, others } = await hits(page);
        if (current.length === 0 || others.length === 0) return null;
        const now = await colours(page, current[0]);
        const next = await colours(page, others[0]);
        return {
          currentIsOrange: now.orange > 0.4,
          currentHasInk: now.ink > 0.03,
          otherIsAmber: next.amber > 0.4,
        };
      })
      .toEqual({
        currentIsOrange: true,
        currentHasInk: true,
        otherIsAmber: true,
      });

    await page.keyboard.press("Enter");
    await expect(reading(page)).toHaveText("2 of 3");
    await page.keyboard.press("ControlOrMeta+g");
    await expect(reading(page)).toHaveText("3 of 3");
    // The last hit is on the third page, which was below the window.
    await expectCurrentHitInView(page);
    await expect(
      page.getByRole("textbox", { name: viewer.pageField }),
    ).toHaveValue("3");

    await page.keyboard.press("Enter");
    await expect(reading(page)).toHaveText("1 of 3");
    await page.keyboard.press("Shift+Enter");
    await expect(reading(page)).toHaveText("3 of 3");
    await findBar(page).getByRole("button", { name: "Next match" }).click();
    await expect(reading(page)).toHaveText("1 of 3");
    await findBar(page).getByRole("button", { name: "Previous match" }).click();
    await expect(reading(page)).toHaveText("3 of 3");
    await page.keyboard.press("Enter");
    await expect(reading(page)).toHaveText("1 of 3");

    await findBar(page).getByRole("button", { name: "Match case" }).click();
    await expect(reading(page)).toHaveText("1 of 2");
    await expect.poll(() => paintedCount(page)).toBeGreaterThan(0);

    await page.keyboard.press("Escape");
    await expect(findBar(page)).toHaveCount(0);
    await expect.poll(() => paintedCount(page)).toBe(0);

    // The reader goes on to a page with no hit, then asks for the bar again.
    const pageField = page.getByRole("textbox", { name: viewer.pageField });
    await pageField.fill("2");
    await pageField.press("Enter");
    await expect(pageField).toHaveValue("2");
    const readTo = await scrolledBy(page);
    expect(readTo).toBeGreaterThan(0);

    await page.keyboard.press("ControlOrMeta+f");
    await expect(findBox(page)).toHaveValue("harbour");
    await expect.poll(() => selectionIn(page)).toEqual([0, 7]);
    // Nothing is searched until a key is typed. The PDF library starts a search
    // 250 ms after it is asked, so the clock is taken past that.
    await page.clock.runFor(500);
    await nextFrames(page, 2);
    await expect(reading(page)).toHaveCount(0);
    expect(await paintedCount(page)).toBe(0);
    expect(await scrolledBy(page)).toBe(readTo);

    await page.keyboard.type("last");
    await expect(reading(page)).toHaveText("1 of 1");
    await expectCurrentHitInView(page);
  });

  test(`${viewer.name}: words typed while it loads are all searched, and again in a new version, which leaves the cursor alone`, async ({
    page,
  }) => {
    await open(page, `viewer=${viewer.kind}&held`);
    await page.keyboard.press("ControlOrMeta+f");
    await expect(findBox(page)).toBeFocused();
    await page.keyboard.type("harb");

    // The bar moves below the viewer's toolbar in the middle of the word.
    await page.evaluate(() => window.__documentFind?.showViewer());
    await expect(
      page.getByRole("button", { name: viewer.search }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(findBox(page)).toBeFocused();
    await page.keyboard.type("our");
    await expect(findBox(page)).toHaveValue("harbour");
    await expect(reading(page)).toHaveText("1 of 3");

    await page.keyboard.press("ControlOrMeta+f");
    await expect.poll(() => selectionIn(page)).toEqual([0, 7]);

    // The person has gone elsewhere, say to the bot that rewrites the file.
    await page.locator("#outside").focus();
    await page.evaluate(() => window.__documentFind?.replaceFile());
    await expect(reading(page)).toHaveText("1 of 1");
    await expect(findBox(page)).toHaveValue("harbour");
    await expect.poll(() => paintedCount(page)).toBe(1);
    await expect(page.locator("#outside")).toBeFocused();
  });

  test(`${viewer.name}: the bar lies below the toolbar, on one row on a phone too`, async ({
    page,
  }) => {
    await open(page, `viewer=${viewer.kind}`);
    const searchButton = page.getByRole("button", { name: viewer.search });
    await expect(searchButton).toBeEnabled();
    await searchButton.click();
    await expectBarBelowToolbarOnOneRow(page, 1000);

    // The narrow toolbar keeps search under "More actions".
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: PHONE_WIDTH, height: 700 });
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitemcheckbox", { name: viewer.search }).click();
    await expectBarBelowToolbarOnOneRow(page, PHONE_WIDTH);
  });
}

test("a Markdown document's bar stays over its top right corner and selects the old words", async ({
  page,
}) => {
  await open(page, "viewer=markdown");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findBox(page)).toBeFocused();
  await page.keyboard.type("harbour");

  const tile = await boxOf(page.getByTestId("tile-find-scope"));
  const bar = await boxOf(findBar(page));
  // 0.75rem at the app's 15px text.
  expect(bar.y - tile.y).toBeCloseTo(11.25, 0);
  expect(tile.x + tile.width - (bar.x + bar.width)).toBeCloseTo(11.25, 0);

  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findBox(page)).toHaveValue("harbour");
  await expect.poll(() => selectionIn(page)).toEqual([0, 7]);
});
