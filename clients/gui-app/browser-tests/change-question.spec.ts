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
    };
  }
}

const SHOTS = process.env.CHANGE_QUESTION_SHOTS_DIR;
const WIDTHS = [1152, 390] as const;
const THEMES = ["dark", "light"] as const;
const FRAME_MAX = 400;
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

        const frame = card.locator("> div");
        const frameBox = await boxOf(frame);
        expect(frameBox.x, scene).toBeGreaterThanOrEqual(0);
        expect(frameBox.x + frameBox.width, scene).toBeLessThanOrEqual(width);
        expect(frameBox.width, scene).toBeLessThanOrEqual(FRAME_MAX);
        if (width < FRAME_MAX) {
          expect(frameBox.width, scene).toBeCloseTo(width, 0);
        }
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
        expect(
          await frame.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
          scene,
        ).toBeLessThanOrEqual(0);

        const boxes = await Promise.all(
          (await found.all()).map((button) => boxOf(button)),
        );
        for (const [index, box] of boxes.entries()) {
          if (index > 0) {
            expect(box.x, scene).toBeGreaterThan(
              boxes[index - 1].x + boxes[index - 1].width - 1,
            );
          }
          if (width < FRAME_MAX) {
            expect(box.height, scene).toBeGreaterThanOrEqual(PHONE_TARGET);
          }
        }
        if (boxes.length > 0) {
          const last = boxes[boxes.length - 1];
          // The last button ends where the frame's border and padding begin.
          const inset = await frame.evaluate((element) => {
            const style = getComputedStyle(element);
            return (
              parseFloat(style.paddingRight) +
              parseFloat(style.borderRightWidth)
            );
          });
          expect(
            frameBox.x + frameBox.width - (last.x + last.width),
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
