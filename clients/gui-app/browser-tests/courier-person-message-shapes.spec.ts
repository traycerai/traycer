import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

const SHOTS_DIR = process.env.PERSON_MESSAGE_SHOTS_DIR;
const REPLY = "The saved reply is painted once from the stamped tool block.";

interface ShapeCase {
  readonly shape: "today" | "new" | "reactions";
  readonly mode: "focused" | "detailed";
  readonly viewport: "desktop" | "phone";
}

async function painted(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      Math.round(rect.left + rect.width / 2),
      Math.round(rect.top + rect.height / 2),
    );
    return hit !== null && (element === hit || element.contains(hit));
  });
}

async function saveShot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, name), fullPage: true });
}

async function openShape(page: Page, scenario: ShapeCase): Promise<void> {
  const width = scenario.viewport === "desktop" ? 1280 : 390;
  const height = scenario.viewport === "desktop" ? 800 : 844;
  await page.setViewportSize({ width, height });
  await page.goto(
    `${fixture("courier-person-message-shapes")}?shape=${scenario.shape}&detailed=${scenario.mode === "detailed" ? "1" : "0"}`,
  );
  await expect(
    page.locator('[data-testid="chat-messages-scroll"]'),
  ).toBeVisible();
  await nextFrames(page, 2);
}

async function paintReplyOnce(page: Page): Promise<void> {
  const reply = page.getByText(REPLY, { exact: true });
  await expect(reply).toHaveCount(1);
  expect(await painted(reply)).toBe(true);
}

const VIEWPORTS = ["desktop", "phone"] as const;
const SHAPES = ["today", "new", "reactions"] as const;
const MODES = ["focused", "detailed"] as const;

for (const viewport of VIEWPORTS) {
  test.describe(viewport, () => {
    for (const shape of SHAPES) {
      for (const mode of MODES) {
        const scenario = { shape, mode, viewport } as const;
        test(`${shape} ${mode} paints the saved message shape`, async ({
          page,
        }) => {
          await openShape(page, scenario);

          const shot = `${shape}-${mode}-${viewport}.png`;
          if (shape === "reactions") {
            if (mode === "focused") {
              const marks = page.locator(
                '[data-testid="courier-bot-reaction"]',
              );
              await expect(marks).toHaveCount(1);
              await expect(marks.first()).toHaveText("👍");
              expect(await painted(marks.first())).toBe(true);
              await expect(page.getByText(/traycer_react/u)).toHaveCount(0);
            } else {
              const summary = page.getByText("Used 6 tools", { exact: true });
              await expect(summary).toHaveCount(1);
              expect(await painted(summary)).toBe(true);
            }
          } else {
            await paintReplyOnce(page);
            if (mode === "focused") {
              await expect(
                page.getByText(/Read 1 file, ran 1 command/u),
              ).toHaveCount(0);
              await expect(page.getByText(/traycer_reply/u)).toHaveCount(0);
            } else {
              const summaryText =
                shape === "today"
                  ? "Read 1 file, ran 1 command"
                  : "Read 1 file, ran 1 command, used 1 tool";
              const summary = page.getByText(summaryText, { exact: true });
              await expect(summary).toHaveCount(1);
              expect(await painted(summary)).toBe(true);
            }
          }
          await saveShot(page, shot);
          if (mode === "detailed" && shape === "new") {
            const summary = page.getByText(
              "Read 1 file, ran 1 command, used 1 tool",
              { exact: true },
            );
            await summary.click();
            const harnessReply = page.getByText(/traycer_reply/u);
            await expect(harnessReply).toHaveCount(1);
            expect(await painted(harnessReply)).toBe(true);
            await saveShot(page, `new-detailed-${viewport}-open.png`);
          }
          if (mode === "detailed" && shape === "reactions") {
            const summary = page.getByText("Used 6 tools", { exact: true });
            await summary.click();
            const reactCalls = page.getByText(/traycer_react/u);
            await expect(reactCalls).toHaveCount(3);
            for (const call of await reactCalls.all()) {
              expect(await painted(call)).toBe(true);
            }
            const reactionLines = page.locator(
              '[data-testid="courier-reaction-line"]',
            );
            await expect(reactionLines).toHaveCount(3);
            for (const line of await reactionLines.all()) {
              expect(await painted(line)).toBe(true);
            }
            await saveShot(page, `reactions-detailed-${viewport}-open.png`);
          }
        });
      }
    }
  });
}
