import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// The question before the bot changes something in a service: the real card,
// drawn at a desktop column and a phone's, in both themes. Layout, focus and
// input only; the words are the unit test's. One picture per scene, width and
// theme goes under SHOTS (outside the repository).

interface ChangeQuestionShow {
  readonly scene: string;
  readonly theme: "dark" | "light";
}

declare global {
  interface Window {
    __changeQuestion?: {
      readonly ready: true;
      readonly show: (next: ChangeQuestionShow) => number;
      readonly sent: () => ReadonlyArray<string>;
      readonly answerHeld: () => void;
    };
  }
}

const SHOTS = process.env.CHANGE_QUESTION_SHOTS_DIR;
const WIDTHS = [1152, 390] as const;
const THEMES = ["dark", "light"] as const;
const PHONE_WIDTH = 390;
const PHONE_TARGET = 44;
const SCENES = [
  { scene: "change-ask", buttons: ["No", "Always resolve", "Yes"] },
  { scene: "change-done", buttons: ["Open"] },
  { scene: "change-always", buttons: ["Ask again"] },
  { scene: "change-no", buttons: [] },
  { scene: "answer-posted", buttons: ["Open"] },
  { scene: "phone-change", buttons: ["No", "Always resolve", "Yes"] },
  { scene: "change-failed", buttons: [] },
] as const;

async function openPage(
  page: Page,
  scene: string,
  width: number,
  theme: "dark" | "light",
): Promise<Locator> {
  await page.setViewportSize({ width, height: 720 });
  await page.goto(
    `${fixture("change-question")}?scene=${scene}&theme=${theme}`,
  );
  await page.waitForFunction(() => window.__changeQuestion?.ready === true);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const card = page.locator("[data-request-card]");
  await expect(card).toBeVisible();
  await nextFrames(page, 2);
  return card;
}

async function showScene(
  page: Page,
  scene: string,
  theme: "dark" | "light",
): Promise<Locator> {
  const revision = await page.evaluate(
    (next) => window.__changeQuestion?.show(next) ?? -1,
    { scene, theme },
  );
  await expect(page.getByTestId("change-column")).toHaveAttribute(
    "data-revision",
    String(revision),
  );
  const card = page.locator("[data-request-card]");
  await expect(card).toBeVisible();
  return card;
}

async function sent(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => window.__changeQuestion?.sent() ?? []);
}

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`every change scene fits at ${String(width)}px, ${theme}`, async ({
      page,
    }, testInfo) => {
      await openPage(page, SCENES[0].scene, width, theme);
      if (SHOTS !== undefined) {
        await mkdir(SHOTS, { recursive: true });
      }

      for (const { scene, buttons } of SCENES) {
        const card = await showScene(page, scene, theme);
        const found = card.getByRole("button");
        await expect(found).toHaveText(buttons.slice());
        await nextFrames(page, 2);

        expect(
          await page.evaluate(() =>
            document.documentElement.classList.contains("dark"),
          ),
        ).toBe(theme === "dark");

        // The card is the bubble itself, inside its column.
        const column = await boxOf(page.getByTestId("change-column"));
        const bubble = await boxOf(card);
        expect(bubble.x, scene).toBeGreaterThanOrEqual(column.x);
        expect(bubble.x + bubble.width, scene).toBeLessThanOrEqual(
          column.x + column.width,
        );
        const pageOverflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        expect(pageOverflow, scene).toBeLessThanOrEqual(0);
        expect(
          await card.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
          scene,
        ).toBeLessThanOrEqual(0);
        const boxes = await Promise.all(
          (await found.all()).map((button) => boxOf(button)),
        );
        for (const [index, box] of boxes.entries()) {
          if (index > 0 && bubble.width < 448) {
            const before = boxes[index - 1];
            expect(box.y, scene).toBeGreaterThanOrEqual(
              before.y + before.height,
            );
            expect(box.x, scene).toBeCloseTo(before.x, 0);
            expect(box.width, scene).toBeCloseTo(before.width, 0);
          } else if (index > 0) {
            expect(box.x, scene).toBeGreaterThan(
              boxes[index - 1].x + boxes[index - 1].width - 1,
            );
          }
          if (width === PHONE_WIDTH) {
            expect(box.height, scene).toBeGreaterThanOrEqual(PHONE_TARGET);
          }
        }
        if (boxes.length > 0) {
          const last = boxes[boxes.length - 1];
          // The last button ends where the bubble's border and padding begin.
          const inset = await card.evaluate((element) => {
            const style = getComputedStyle(element);
            return (
              parseFloat(style.paddingRight) +
              parseFloat(style.borderRightWidth)
            );
          });
          expect(
            bubble.x + bubble.width - (last.x + last.width),
            scene,
          ).toBeCloseTo(inset, 0);
        }

        const file = `${scene}-${String(width)}-${theme}.png`;
        await page.screenshot({
          path:
            SHOTS === undefined
              ? testInfo.outputPath(file)
              : path.join(SHOTS, file),
          animations: "disabled",
        });
      }
    });
  }
}

for (const width of WIDTHS) {
  test.describe(`at ${String(width)}px`, () => {
    test("the full Jira project and site fit on Always", async ({ page }) => {
      const card = await openPage(page, "jira-post", width, "dark");
      await expect(card.locator("pre")).toHaveText(
        "x".repeat(1_100) + " last line",
      );
      expect(
        await card.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      const always = card.getByRole("button", { name: /^Always post/ });
      await expect(always).toBeVisible();
      const fits = await always.evaluate((button) =>
        [button, ...button.querySelectorAll("span")].every(
          (node) =>
            node.scrollWidth <= node.clientWidth &&
            node.scrollHeight <= node.clientHeight,
        ),
      );
      expect(fits).toBe(true);
      if (width === PHONE_WIDTH)
        expect((await boxOf(always)).height).toBeGreaterThanOrEqual(
          PHONE_TARGET,
        );
      await always.click();
      await expect
        .poll(() => sent(page))
        .toEqual(["allowOnce", `allow:public:12345:${"a".repeat(64)}`]);
    });

    test("Tab reaches No, Always and Yes in that order", async ({ page }) => {
      const card = await openPage(page, "change-ask", width, "dark");
      const order: string[] = [];
      for (let press = 0; press < 3; press += 1) {
        await page.keyboard.press("Tab");
        order.push(
          await card.evaluate(
            () => document.activeElement?.textContent.trim() ?? "",
          ),
        );
      }
      expect(order).toEqual(["No", "Always resolve", "Yes"]);
    });

    test("focus stays on Always while it saves and after it could not", async ({
      page,
    }) => {
      const card = await openPage(page, "change-unsaved", width, "dark");
      const always = card.getByRole("button", { name: "Always resolve" });
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");

      await expect.poll(() => sent(page)).toEqual(["allow:resolve"]);
      await expect(always).toHaveAttribute("aria-busy", "true");
      await expect(always).toBeFocused();
      await page.keyboard.press("Enter");
      expect(await sent(page)).toEqual(["allow:resolve"]);

      await page.evaluate(() => window.__changeQuestion?.answerHeld());
      await expect(card.getByText("Couldn't save")).toBeVisible();
      await expect(always).toHaveAttribute("aria-disabled", "false");
      await expect(always).toBeFocused();
      await page.keyboard.press("Enter");

      await expect
        .poll(() => sent(page))
        .toEqual(["allow:resolve", "allow:resolve"]);
      await expect(always).toBeFocused();
    });

    for (const { presses, answer, name } of [
      { presses: 1, answer: ["deny"], name: "No" },
      { presses: 3, answer: ["allowOnce"], name: "Yes" },
      { presses: 2, answer: ["allow:resolve", "allowOnce"], name: "Always" },
    ]) {
      test(`Enter on ${name} sends ${answer.join(", then ")}`, async ({
        page,
      }) => {
        await openPage(page, "change-ask", width, "dark");
        for (let press = 0; press < presses; press += 1) {
          await page.keyboard.press("Tab");
        }
        await page.keyboard.press("Enter");

        await expect.poll(() => sent(page)).toEqual(answer);
      });
    }
  });
}

test("focus stays on Ask again while it is sent, and on the Open it becomes", async ({
  page,
}) => {
  const card = await openPage(page, "change-always", 1152, "dark");
  const askAgain = card.getByRole("button", { name: "Ask again" });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");

  await expect(askAgain).toHaveAttribute("aria-busy", "true");
  await expect(askAgain).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await sent(page)).toEqual(["remove"]);

  await page.evaluate(() => window.__changeQuestion?.answerHeld());
  await expect(card.getByRole("button", { name: "Open" })).toBeFocused();
});

test("answers stack when both side panels leave a 158px chat at 800px", async ({
  page,
}) => {
  const card = await openPage(page, "change-ask", 800, "dark");
  await page.getByTestId("change-column").evaluate((column) => {
    column.style.width = "158px";
  });
  await nextFrames(page, 2);
  const boxes = await Promise.all(
    (await card.getByRole("button").all()).map((button) => boxOf(button)),
  );
  expect(boxes).toHaveLength(3);
  const frame = await boxOf(card);
  for (const [index, box] of boxes.entries()) {
    expect(box.x).toBeGreaterThanOrEqual(frame.x);
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(box.width).toBeCloseTo(boxes[0].width, 0);
    expect(box.height).toBeGreaterThanOrEqual(PHONE_TARGET);
    if (index > 0) {
      const previous = boxes[index - 1];
      expect(box.y).toBeGreaterThanOrEqual(previous.y + previous.height);
    }
  }
});
