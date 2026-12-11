import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// In a bot's conversation every bubble, the person's and the bot's, shows its
// send time inside it, at the bottom-right. Whether it shares the last line of
// text or takes a line of its own, and whether anything moves when a bubble
// is hovered or the host accepts the last message, are claims about boxes,
// so a real browser decides them.

declare global {
  interface Window {
    __bubbleTime?: {
      readonly ready: true;
      readonly accept: () => void;
    };
  }
}

interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-bubble-time")}${query}`);
  await page.waitForFunction(() => window.__bubbleTime?.ready === true);
  await expect(page.getByText("Sure, on it.")).toBeVisible();
  await expect(page.getByText("A short note")).toBeVisible();
  await nextFrames(page, 3);
}

async function boxOf(target: Locator): Promise<Box> {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return {
    top: found.y,
    bottom: found.y + found.height,
    height: found.height,
  };
}

/** The bot's bubble that holds `text`. */
function bubbleHolding(page: Page, text: string): Locator {
  return page.locator("[data-courier-bubble]").filter({ hasText: text });
}

function rowHeights(page: Page): Promise<ReadonlyArray<number>> {
  return page
    .locator("[data-row-key]")
    .evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().height),
    );
}

const VIEWPORTS = [
  { name: "desktop 1280x900", use: { viewport: { width: 1280, height: 900 } } },
  {
    name: "phone 390 wide",
    use: {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    },
  },
] as const;

for (const { name, use } of VIEWPORTS) {
  test.describe(name, () => {
    test.use(use);

    test("every bubble has a stamp holding a <time datetime>", async ({
      page,
    }) => {
      await open(page, "");

      // Every bubble, the person's and the bot's, holds one stamp frame.
      const bubbles = page
        .locator("[data-courier-stamp-frame]")
        .filter({ hasNotText: "A short note" });
      const count = await bubbles.count();
      expect(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index += 1) {
        const time = bubbles
          .nth(index)
          .getByTestId("courier-bubble-stamp")
          .locator("time");
        await expect(time).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\dT/);
      }
      // The last message is not accepted, so its stamp reads its status.
      await expect(
        page
          .locator("[data-courier-stamp-frame]")
          .filter({ hasText: "A short note" })
          .getByTestId("courier-bubble-stamp"),
      ).toHaveText("Sending…");
    });

    test("a short bubble keeps its time on the text's line", async ({
      page,
    }) => {
      await open(page, "");
      const bubble = bubbleHolding(page, "Sure, on it.");
      await bubble.scrollIntoViewIfNeeded();

      // Read in one task, so a list still settling cannot move one box
      // between two reads.
      const read = await bubble.evaluate((node) => {
        const text = [...node.querySelectorAll("*")].find(
          (element) =>
            element.children.length === 0 &&
            element.textContent === "Sure, on it.",
        );
        const stamp = node.querySelector("[data-testid=courier-bubble-stamp]");
        if (text === undefined || stamp === null) throw new Error("no text");
        const style = getComputedStyle(node);
        const box = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, height: rect.height };
        };
        return {
          text: box(text),
          stamp: box(stamp),
          bubbleHeight: node.getBoundingClientRect().height,
          padding:
            parseFloat(style.paddingTop) +
            parseFloat(style.paddingBottom) +
            parseFloat(style.borderTopWidth) +
            parseFloat(style.borderBottomWidth),
        };
      });
      expect(read.stamp.top).toBeLessThan(read.text.bottom);
      expect(read.stamp.bottom).toBeGreaterThan(read.text.top);
      expect(read.bubbleHeight).toBeLessThanOrEqual(
        read.text.height + read.padding + 1,
      );
    });

    test("a bubble ending on a code block puts its time below the block", async ({
      page,
    }) => {
      await open(page, "");
      const bubble = bubbleHolding(page, "Here it is:");
      await bubble.scrollIntoViewIfNeeded();

      const read = await bubble.evaluate((node) => {
        const code = node.querySelector("pre");
        const stamp = node.querySelector("[data-testid=courier-bubble-stamp]");
        if (code === null || stamp === null) throw new Error("no code");
        return {
          codeBottom: code.getBoundingClientRect().bottom,
          stampTop: stamp.getBoundingClientRect().top,
        };
      });
      expect(read.stampTop).toBeGreaterThanOrEqual(read.codeBottom);
    });

    test("the last row keeps its height when the host accepts the message", async ({
      page,
    }) => {
      await open(page, "");
      const last = page.locator("[data-row-key]").last();
      const before = (await boxOf(last)).height;

      await page.evaluate(() => {
        window.__bubbleTime?.accept();
      });

      await expect(page.getByText("Sending…")).toHaveCount(0);
      await expect(last.locator("time")).toHaveCount(1);
      await nextFrames(page, 3);
      expect((await boxOf(last)).height).toBe(before);
    });

    test("?timestamps=hidden shows no time but still Sending…", async ({
      page,
    }) => {
      await open(page, "?timestamps=hidden");

      await expect(page.getByText("Sending…")).toBeVisible();
      await expect(page.locator("time")).toHaveCount(0);
    });
  });
}

test.describe("desktop hover", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("no row changes height when a bubble is hovered", async ({ page }) => {
    await open(page, "");
    const before = await rowHeights(page);
    const row = page
      .locator("[data-row-key]")
      .filter({ hasText: "Sure, on it." });

    await bubbleHolding(page, "Sure, on it.").hover();
    // The actions appearing prove the hover landed.
    await expect(
      row.getByRole("button", { name: "Reply" }).first(),
    ).toBeVisible();
    await nextFrames(page, 3);

    expect(await rowHeights(page)).toEqual(before);
  });
});
