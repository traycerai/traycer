import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's row in the Bots panel says what the bot is doing and carries Needs
// you and Failed beside it, in dark, at the desktop column (1280 wide) and in
// the phone's drawer (390 wide). Six bots at once: Working; Waiting; Working
// with Needs you; Waiting with Failed; Replied with Needs you and Failed; Idle.
// The claims are the words on each row, the labels where they are set, no
// digit but a resting bot's time, and nothing drawn past its row's edge.
//
// Pictures, saved with the test's output path: rows-1280.png and rows-390.png.
//
// The task hover card has no fixture page, so it has no picture here.

const IDS = {
  working: "bot-state-working",
  waiting: "bot-state-waiting",
  workingAsks: "bot-state-working-asks",
  waitingFailed: "bot-state-waiting-failed",
  replied: "bot-state-replied",
  idle: "bot-state-idle",
} as const;

interface Expected {
  readonly id: string;
  readonly word: string | RegExp;
  readonly needsYou: boolean;
  readonly failed: boolean;
  readonly dots: boolean;
}

const EXPECTED: ReadonlyArray<Expected> = [
  {
    id: IDS.working,
    word: "Working",
    needsYou: false,
    failed: false,
    dots: true,
  },
  {
    id: IDS.waiting,
    word: "Waiting",
    needsYou: false,
    failed: false,
    dots: false,
  },
  {
    id: IDS.workingAsks,
    word: "Working",
    needsYou: true,
    failed: false,
    dots: true,
  },
  {
    id: IDS.waitingFailed,
    word: "Waiting",
    needsYou: false,
    failed: true,
    dots: false,
  },
  {
    id: IDS.replied,
    word: /^Replied · \S+/,
    needsYou: true,
    failed: true,
    dots: false,
  },
  {
    id: IDS.idle,
    word: /^Idle · \S+/,
    needsYou: false,
    failed: false,
    dots: false,
  },
];

const FORMS = [
  { name: "1280", width: 1280, height: 800, query: "?states&theme=dark" },
  {
    name: "390",
    width: 390,
    height: 844,
    query: "?states&theme=dark&drawer=1",
  },
] as const;

function rowOf(page: Page, chatId: string): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${chatId}"]`,
  );
}

for (const form of FORMS) {
  test.describe(`bot rows in dark at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    test.beforeEach(async ({ page }) => {
      await page.goto(`${fixture("task-panel-bot-row")}${form.query}`);
      await page.waitForFunction("window.__botRowProbe?.ready === true");
      await expect(rowOf(page, IDS.working)).toBeVisible();
      // The pointer out of the way, so no row shows its hover state.
      await page.mouse.move(1, form.height - 10);
      await nextFrames(page, 6);
    });

    test("each row says its words and carries the labels that hold", async ({
      page,
    }, testInfo) => {
      expect(
        await page.evaluate(() =>
          document.documentElement.classList.contains("dark"),
        ),
        "the page is drawn dark",
      ).toBe(true);
      await expect(page.getByTestId("task-panel-bot-row")).toHaveCount(6);

      for (const expected of EXPECTED) {
        const row = rowOf(page, expected.id);
        const word = row.getByTestId("bot-activity-word");
        await expect(word).toHaveText(expected.word);
        await expect(row.getByTestId("bot-needs-you-label")).toHaveCount(
          expected.needsYou ? 1 : 0,
        );
        await expect(row.getByTestId("side-tab-failed-chip")).toHaveCount(
          expected.failed ? 1 : 0,
        );
        await expect(row.locator(".working-dots")).toHaveCount(
          expected.dots ? 1 : 0,
        );
        // No count, and no digit on the line but a resting bot's time.
        await expect(row).not.toContainText(/workers?/i);
        const rest = await row
          .getByTestId("bot-state-marks")
          .evaluate((marks) => {
            const activity = marks.querySelector(
              '[data-testid="bot-activity-word"]',
            );
            return (marks.textContent ?? "").replace(
              activity?.textContent ?? "",
              "",
            );
          });
        expect(
          rest,
          `${expected.id} has no digit beside its words`,
        ).not.toMatch(/\d/);
        if (typeof expected.word === "string") {
          await expect(word).not.toHaveText(/\d/);
        }
      }

      await expect(
        rowOf(page, IDS.workingAsks).getByTestId("bot-needs-you-label"),
      ).toHaveAttribute("title", "Needs you: approve an action");
      await expect(
        rowOf(page, IDS.replied).getByTestId("bot-needs-you-label"),
      ).toHaveAttribute("title", "Needs you: a question");

      await page.screenshot({
        path: testInfo.outputPath(`rows-${form.name}.png`),
      });
    });

    test("nothing on a row is drawn past the row's edge, and the labels keep their words", async ({
      page,
    }) => {
      for (const expected of EXPECTED) {
        const row = rowOf(page, expected.id);
        const fit = await row.evaluate((element) => {
          const rowBox = element.getBoundingClientRect();
          const marks = element.querySelector(
            '[data-testid="bot-state-marks"]',
          );
          if (marks === null) return null;
          const parts = Array.from(marks.querySelectorAll("*"))
            .filter((part) => part.childElementCount === 0)
            .map((part) => part.getBoundingClientRect())
            .filter((box) => box.width > 0 && box.height > 0);
          const label = element.querySelector(
            '[data-testid="bot-needs-you-label"]',
          );
          return {
            rowRight: rowBox.right,
            rowScrolls: element.scrollWidth > element.clientWidth + 1,
            marksScroll:
              marks instanceof HTMLElement &&
              marks.scrollWidth > marks.clientWidth + 1,
            farthest: Math.max(...parts.map((box) => box.right)),
            labelClipped:
              label instanceof HTMLElement &&
              label.scrollWidth > label.clientWidth + 1,
          };
        });
        expect(fit, `${expected.id} draws its marks`).not.toBeNull();
        expect(fit?.rowScrolls, `${expected.id} does not scroll sideways`).toBe(
          false,
        );
        expect(
          fit?.marksScroll,
          `${expected.id}'s marks stay in their box`,
        ).toBe(false);
        expect(
          fit?.farthest ?? Infinity,
          `${expected.id}'s marks end inside the row`,
        ).toBeLessThanOrEqual((fit?.rowRight ?? 0) + 0.5);
        expect(
          fit?.labelClipped,
          `${expected.id}'s label keeps its words`,
        ).toBe(false);
      }
    });
  });
}
