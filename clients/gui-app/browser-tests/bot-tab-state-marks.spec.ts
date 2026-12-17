import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __setBotTabMark(
      chatId: string,
      mark: "failed" | "reply" | "approval" | "working" | null,
    ): void;
    __activateBotTab(tileInstanceId: string): void;
  }
}

const SHOTS_DIR = process.env.BOT_TAB_STATE_MARKS_SHOTS_DIR;
const LIMIT = 0.01;
test.use({ viewport: { width: 900, height: 120 } });

async function saveStrip(page: Page, filename: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  const shot = await page.getByTestId("tab-strip").screenshot();
  await writeFile(path.join(SHOTS_DIR, filename), shot);
}

function tab(strip: Locator, title: string): Locator {
  return strip.getByRole("tab", { name: title });
}

async function visit(page: Page, theme: "light" | "dark"): Promise<Locator> {
  await page.goto(`${fixture("bot-tab-state-marks")}?theme=${theme}`);
  const strip = page.getByTestId("tab-strip");
  await expect(strip).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains("dark")),
    )
    .toBe(theme === "dark");
  return strip;
}

async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

async function moveOutsideStrip(page: Page): Promise<void> {
  const height = await page.evaluate(() => window.innerHeight);
  await page.mouse.move(1, height - 10);
  await settleAnimations(page);
}

test("the bot tabs and the thread tab carry the seeded state marks", async ({
  page,
}) => {
  const strip = await visit(page, "light");
  for (const [title, mark] of [
    ["Working bot", "working"],
    ["Reply bot", "reply"],
    ["Approval bot", "approval"],
    ["Failed bot", "failed"],
  ] as const) {
    await expect(
      tab(strip, title).getByTestId("bot-tab-state-mark"),
    ).toHaveAttribute("data-mark", mark);
  }
  await expect(
    tab(strip, "Idle bot").getByTestId("bot-tab-state-mark"),
  ).toHaveCount(0);
  await expect(
    tab(strip, "Failed thread").getByTestId("bot-tab-state-mark"),
  ).toHaveAttribute("data-mark", "failed");
});

/** Clearing `chatId`'s mark moves neither the width of its tab nor its title. */
async function expectMarkKeepsLayout(
  page: Page,
  input: {
    readonly title: string;
    readonly chatId: string;
    readonly mark: "reply" | "failed";
  },
): Promise<void> {
  const strip = await visit(page, "light");
  const marked = tab(strip, input.title);
  await expect(marked.getByTestId("bot-tab-state-mark")).toHaveAttribute(
    "data-mark",
    input.mark,
  );
  const title = marked.getByText(input.title, { exact: true }).first();
  const beforeTab = await marked.boundingBox();
  const beforeTitle = await title.boundingBox();
  if (beforeTab === null || beforeTitle === null)
    throw new Error("tab did not lay out");
  await page.evaluate(
    (chatId) => window.__setBotTabMark(chatId, null),
    input.chatId,
  );
  await expect(marked.getByTestId("bot-tab-state-mark")).toHaveCount(0);
  await nextFrames(page, 2);
  const afterTab = await marked.boundingBox();
  const afterTitle = await title.boundingBox();
  if (afterTab === null || afterTitle === null)
    throw new Error("tab did not lay out after update");
  expect(Math.abs(beforeTab.width - afterTab.width)).toBeLessThan(LIMIT);
  expect(
    Math.abs(beforeTitle.x - beforeTab.x - (afterTitle.x - afterTab.x)),
  ).toBeLessThan(LIMIT);
}

test("the mark keeps the tab width and title offset", async ({ page }) => {
  await expectMarkKeepsLayout(page, {
    title: "Reply bot",
    chatId: "bot-reply",
    mark: "reply",
  });
});

test("a thread tab's mark keeps the tab width and title offset", async ({
  page,
}) => {
  await expectMarkKeepsLayout(page, {
    title: "Failed thread",
    chatId: "thread-failed",
    mark: "failed",
  });
});

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });

    test("the disc and overlay match the tab ground at rest, hover, and active", async ({
      page,
    }) => {
      const strip = await visit(page, theme);
      const replyTab = tab(strip, "Reply bot");
      const failedTab = tab(strip, "Failed bot");

      async function readColors(tabLocator: Locator): Promise<{
        readonly disc: string;
        readonly strip: string;
        readonly overlay: string;
        readonly tab: string;
      }> {
        const mark = tabLocator.getByTestId("bot-tab-state-mark");
        await expect(mark).toBeVisible();
        return mark.evaluate((disc) => {
          const stripElement = disc.closest("[data-testid='tab-strip']");
          const tabElement = disc.closest("[role='tab']");
          const overlay = disc.querySelector(
            ":scope > span[aria-hidden='true']",
          );
          if (
            !(stripElement instanceof HTMLElement) ||
            !(tabElement instanceof HTMLElement) ||
            !(overlay instanceof HTMLElement)
          ) {
            throw new Error("mark, overlay, tab, or strip is missing");
          }
          return {
            disc: getComputedStyle(disc).backgroundColor,
            strip: getComputedStyle(stripElement).backgroundColor,
            overlay: getComputedStyle(overlay).backgroundColor,
            tab: getComputedStyle(tabElement).backgroundColor,
          };
        });
      }

      await moveOutsideStrip(page);
      const rest = await readColors(replyTab);
      expect(rest.disc).toBe(rest.strip);
      expect(rest.overlay).toBe(rest.tab);

      await replyTab.hover();
      await settleAnimations(page);
      const hover = await readColors(replyTab);
      expect(hover.disc).toBe(hover.strip);
      expect(hover.overlay).toBe(hover.tab);
      expect(hover.overlay).not.toBe(rest.overlay);

      await page.mouse.move(
        1,
        await page.evaluate(() => window.innerHeight - 10),
      );
      await failedTab.click();
      await page.evaluate(() => window.__activateBotTab("bot-failed-tile"));
      await settleAnimations(page);
      await expect(failedTab).toHaveAttribute("aria-selected", "true");
      const active = await readColors(failedTab);
      expect(active.disc).toBe(active.strip);
      expect(active.overlay).toBe(active.tab);
      expect(active.overlay).not.toBe(rest.overlay);
    });

    test("captures resting, hovered, and marked active strip views", async ({
      page,
    }) => {
      test.skip(
        SHOTS_DIR === undefined,
        "set BOT_TAB_STATE_MARKS_SHOTS_DIR to write screenshots",
      );
      const strip = await visit(page, theme);
      await moveOutsideStrip(page);
      await saveStrip(page, `${theme}-resting.png`);
      await tab(strip, "Reply bot").hover();
      await settleAnimations(page);
      await saveStrip(page, `${theme}-hover.png`);
      await page.mouse.move(
        1,
        await page.evaluate(() => window.innerHeight - 10),
      );
      const failedTab = tab(strip, "Failed bot");
      await failedTab.click();
      await page.evaluate(() => window.__activateBotTab("bot-failed-tile"));
      await settleAnimations(page);
      await expect(failedTab).toHaveAttribute("aria-selected", "true");
      await expect(failedTab.getByTestId("bot-tab-state-mark")).toHaveAttribute(
        "data-mark",
        "failed",
      );
      await saveStrip(page, `${theme}-active.png`);
    });

    test.describe("3x zoom", () => {
      test.use({ deviceScaleFactor: 3 });

      test("captures resting and marked active strip views", async ({
        page,
      }) => {
        test.skip(
          SHOTS_DIR === undefined,
          "set BOT_TAB_STATE_MARKS_SHOTS_DIR to write screenshots",
        );
        const strip = await visit(page, theme);
        await moveOutsideStrip(page);
        await saveStrip(page, `${theme}-resting-zoom-3x.png`);
        const failedTab = tab(strip, "Failed bot");
        await failedTab.click();
        await page.evaluate(() => window.__activateBotTab("bot-failed-tile"));
        await settleAnimations(page);
        await expect(failedTab).toHaveAttribute("aria-selected", "true");
        await expect(
          failedTab.getByTestId("bot-tab-state-mark"),
        ).toHaveAttribute("data-mark", "failed");
        await saveStrip(page, `${theme}-active-zoom-3x.png`);
      });
    });
  });
}
