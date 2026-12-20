import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The line over a thread: the thread's bot (a button that opens the bot's
// chat) and the thread's title, with no eye: the view eye floats over the
// conversation. A bot named by its generated title can be long: its name
// truncates, capped at half the row, and the title keeps room. Widths are the
// claim, so a real browser.

const HEADER = '[data-testid="courier-thread-header"]';
const EYE = '[data-testid="courier-detailed-view-toggle"]';

async function openHeader(
  page: Page,
  name: "long" | "short",
  extra: string,
): Promise<void> {
  await page.goto(`${fixture("courier-thread-header")}?name=${name}${extra}`);
  await expect(page.locator(HEADER)).toBeVisible();
  await nextFrames(page, 3);
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

function botButton(page: Page): Locator {
  return page.locator(HEADER).getByRole("button", { name: /^Open / });
}

function titleOf(page: Page): Locator {
  return page.locator(HEADER).locator("b");
}

/** Whether the element's text is cut by an ellipsis. */
function isTruncated(target: Locator): Promise<boolean> {
  return target.evaluate((node) => node.scrollWidth > node.clientWidth);
}

async function expectNoEyeBellOrMenu(page: Page): Promise<void> {
  await expect(page.locator(EYE)).toHaveCount(0);
  await expect(page.getByTestId("courier-thread-follow")).toHaveCount(0);
  await expect(page.getByTestId("courier-thread-more")).toHaveCount(0);
}

const NOTE = "Started from a deleted message";

const STARTS = [
  { start: "present", line: /^Started by you from a message at / },
  { start: "removed", line: NOTE },
  { start: "unknown", line: "Started from a message" },
] as const;

// A thread started from a message says so in its opening line, and in its
// header only when the message is deleted, in both themes. Each state is
// attached as a screenshot.
for (const theme of ["light", "dark"] as const) {
  test.describe(`a thread started from a message, ${theme}`, () => {
    test.use({
      viewport: { width: 1280, height: 800 },
      colorScheme: theme,
    });

    for (const { start, line } of STARTS) {
      test(`the header and the opening line, ${start}`, async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("courier-thread-header")}?name=short&start=${start}&theme=${theme}`,
        );
        await expect(page.locator(HEADER)).toBeVisible();
        const opening = page
          .getByTestId("thread-opening")
          .getByText(/^Started /);
        await expect(opening).toHaveText(line);
        await expect(page.locator("html")).toHaveClass(
          theme === "dark" ? /dark/ : /^(?!.*dark)/,
        );
        if (start === "removed") {
          await expect(page.locator(HEADER).getByText(NOTE)).toBeVisible();
        } else {
          await expect(page.locator(HEADER).getByText(NOTE)).toHaveCount(0);
        }
        await nextFrames(page, 3);
        await testInfo.attach(`thread-start-${start}-${theme}`, {
          body: await page.screenshot(),
          contentType: "image/png",
        });
      });
    }
  });
}

// On a phone, with a long bot name, the notice takes a row of its own and is
// whole: not squeezed beside the name, not clipped.
for (const theme of ["light", "dark"] as const) {
  for (const width of [360, 390] as const) {
    test.describe(`a deleted-message thread, phone ${String(width)} wide, ${theme}`, () => {
      test.use({
        viewport: { width, height: 640 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 1,
        colorScheme: theme,
      });

      test("the whole notice is visible on its own row", async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("courier-thread-header")}?name=long&start=removed&theme=${theme}`,
        );
        const note = page.locator(HEADER).getByText(NOTE);
        await expect(note).toBeVisible();
        await nextFrames(page, 3);

        const header = await box(page.locator(HEADER));
        const noteBox = await box(note);
        const bot = await box(botButton(page));
        expect(noteBox.y).toBeGreaterThanOrEqual(bot.y + bot.height - 1);
        expect(noteBox.x).toBeGreaterThanOrEqual(header.x);
        expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(
          header.x + header.width + 1,
        );
        expect(await isTruncated(note)).toBe(false);
        await expect(note).toHaveText(NOTE);
        await testInfo.attach(`deleted-notice-${String(width)}-${theme}`, {
          body: await page.screenshot(),
          contentType: "image/png",
        });
      });
    });
  }
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("a long bot name truncates, the title keeps room and the row has no eye", async ({
      page,
    }) => {
      await openHeader(page, "long", "");

      await expectNoEyeBellOrMenu(page);
      const header = await box(page.locator(HEADER));
      const bot = await box(botButton(page));
      expect(bot.width).toBeLessThanOrEqual(header.width / 2 + 1);
      expect(await isTruncated(botButton(page).locator("span.truncate"))).toBe(
        true,
      );
      expect((await box(titleOf(page))).width).toBeGreaterThan(40);
    });

    test("a thread in Detailed view has no eye in its header either", async ({
      page,
    }) => {
      await openHeader(page, "long", "&detailed=1");

      await expectNoEyeBellOrMenu(page);
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the row is as tall in both views and holds no eye", async ({
    page,
  }) => {
    await openHeader(page, "short", "");
    await expectNoEyeBellOrMenu(page);
    const normal = (await box(page.locator(HEADER))).height;
    await openHeader(page, "short", "&detailed=1");
    await expectNoEyeBellOrMenu(page);
    const detailed = (await box(page.locator(HEADER))).height;

    expect(Math.abs(normal - detailed)).toBeLessThanOrEqual(1);
  });
});

test.describe("the opening path on a narrow phone", () => {
  test.use({
    viewport: { width: 320, height: 720 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("keeps every path line tall enough to tap and its title within two lines", async ({
    page,
  }) => {
    await page.goto(`${fixture("courier-thread-header")}?path=4&long=1`);
    const navigation = page.getByRole("navigation", { name: "Started from" });
    await expect(navigation).toBeVisible();
    const lines = navigation.getByRole("button");
    await expect(lines).toHaveCount(4);
    await nextFrames(page, 3);

    for (const line of await lines.all()) {
      const lineBox = await box(line);
      expect(lineBox.height).toBeGreaterThanOrEqual(44);
      const title = line.locator("span.line-clamp-2");
      const titleBox = await box(title);
      const dimensions = await title.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          lineHeight: Number.parseFloat(style.lineHeight),
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
        };
      });
      expect(titleBox.height).toBeLessThanOrEqual(
        dimensions.lineHeight * 2 + 1,
      );
      expect(dimensions.scrollWidth).toBeLessThanOrEqual(
        dimensions.clientWidth + 1,
      );
    }
  });

  test("caps the indent after the third thread level", async ({ page }) => {
    await page.goto(`${fixture("courier-thread-header")}?path=6`);
    const navigation = page.getByRole("navigation", { name: "Started from" });
    const lines = navigation.getByRole("button");
    await expect(lines).toHaveCount(6);
    const boxes = await Promise.all((await lines.all()).map(box));
    expect(boxes[5].x).toBeCloseTo(boxes[4].x, 0);
  });

  test("mirrors the indent in RTL and keeps keyboard order bot then threads", async ({
    page,
  }) => {
    await page.goto(`${fixture("courier-thread-header")}?path=4&dir=rtl`);
    const navigation = page.getByRole("navigation", { name: "Started from" });
    const lines = navigation.getByRole("button");
    await expect(lines).toHaveCount(4);
    const boxes = await Promise.all((await lines.all()).map(box));
    expect(boxes[1].x + boxes[1].width).toBeLessThan(
      boxes[0].x + boxes[0].width,
    );

    await lines.first().focus();
    await expect(lines.first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(lines.nth(1)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(lines.nth(2)).toBeFocused();
  });
});
