import { expect, test as base, type Page } from "@playwright/test";

import {
  ELECTRON_STARTUP_TIMEOUT_MS,
  launchElectronPageApp,
  type ElectronPageApp,
} from "./support/electron-app.ts";
import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A long chat while the divider beside it is dragged
// (`chat-timeline-panel-resize-snapshot.ts`).
//
// Only the rows on screen follow the pointer. The rows out of view keep the
// width they had, so a pointer move lays out none of them, and they stay drawn.
//
// They must stay drawn: until December 2026 they were skipped with
// `content-visibility: hidden`, and Chromium 156, which the desktop app ships
// from Electron 45.8.1 on, stops the whole page when a skipped box holds a size
// container and its content changes. Every assistant row holds one. Playwright's
// Chrome doesn't stop, so that claim runs in the desktop package's Electron.

const ROW = "[data-message-id][data-row-key]";

const test = base.extend<
  Record<never, never>,
  { electronApp: ElectronPageApp }
>({
  electronApp: [
    async ({ playwright }, use, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL;
      if (baseURL === undefined) {
        throw new Error("playwright.config.ts sets no baseURL");
      }
      const app = await launchElectronPageApp({
        chromium: playwright.chromium,
        pageUrl: new URL(fixture("chat-panel-drag"), baseURL).href,
        isReady: (page) => page.locator(ROW).first().waitFor(),
      });
      await use(app);
      await app.close();
    },
    { scope: "worker", timeout: ELECTRON_STARTUP_TIMEOUT_MS * 2 },
  ],
});

/** Scrolls to the first message, so that whole answers lie below the view. */
async function openAtTheTop(page: Page): Promise<void> {
  await expect(page.locator(ROW).first()).toBeVisible();
  await page.getByTestId("chat-messages-scroll").evaluate((list) => {
    list.scrollTop = 0;
  });
  await expect(page.locator('[data-row-key="message-0"]')).toBeVisible();
  await nextFrames(page, 5);
}

/** Presses the divider and pulls it `by` px to the left; the button stays down. */
async function pullTheDivider(page: Page, by: number): Promise<void> {
  const { x, y } = await centreOf(
    page.getByRole("slider", { name: "Resize pane" }),
  );
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - by, y, { steps: 10 });
  await nextFrames(page, 2);
  await expect(page.locator("html")).toHaveClass(/traycer-panel-resizing/);
}

interface RowReading {
  readonly id: string;
  readonly onScreen: boolean;
  readonly drawn: boolean;
  readonly width: number;
  readonly height: number;
}

async function readRows(page: Page): Promise<RowReading[]> {
  return page.getByTestId("chat-messages-scroll").evaluate((list, selector) => {
    const view = list.getBoundingClientRect();
    return [...list.querySelectorAll<HTMLElement>(selector)].map((row) => {
      const { top, bottom, width, height } = row.getBoundingClientRect();
      return {
        id: row.dataset.messageId ?? "",
        onScreen: bottom >= view.top && top <= view.bottom,
        drawn: row.firstElementChild?.checkVisibility() === true,
        width,
        height,
      };
    });
  }, ROW);
}

test("rows out of view keep their size while the divider moves, and take the new width on release", async ({
  page,
}) => {
  await page.goto(fixture("chat-panel-drag"));
  await openAtTheTop(page);
  const before = await readRows(page);
  const outOfView = before.filter((row) => !row.onScreen);
  expect(outOfView.length).toBeGreaterThan(2);

  await pullTheDivider(page, 200);

  const during = new Map((await readRows(page)).map((row) => [row.id, row]));
  for (const row of outOfView) {
    expect(during.get(row.id), row.id).toMatchObject({
      drawn: true,
      width: row.width,
      height: row.height,
    });
  }
  for (const row of before.filter((each) => each.onScreen)) {
    expect(during.get(row.id)?.width, row.id).toBeLessThan(row.width - 190);
  }

  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/traycer-panel-resizing/);
  await nextFrames(page, 5);
  const after = await readRows(page);
  expect(new Set(after.map((row) => row.width)).size).toBe(1);
  expect(after[0].width).toBeLessThan(before[0].width - 190);
});

test("the desktop app's engine survives an answer that grows out of view during a drag", async ({
  electronApp: { page },
}) => {
  await openAtTheTop(page);
  // The caret matters: with it in an editable box the engine brings styles up
  // to date once more in every frame, and that is where it stopped.
  await page.getByRole("textbox", { name: "Message" }).click();

  // All of it in one call: a call over DevTools in the middle of the drag hides
  // the fault, so the drag is pressed from inside the page as well.
  const outcome = await page
    .evaluate(async (selector) => {
      const frames = async (count: number): Promise<void> => {
        for (let i = 0; i < count; i += 1) {
          await new Promise(requestAnimationFrame);
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        }
      };
      const list = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      const divider = document.querySelector('[aria-label="Resize pane"]');
      if (list === null || divider === null) throw new Error("no chat pane");
      const view = list.getBoundingClientRect();
      const answer = [...list.querySelectorAll(selector)]
        .find(
          (row) =>
            row.getBoundingClientRect().top > view.bottom &&
            row.querySelector("[data-assistant-turn]") !== null,
        )
        ?.querySelector("[data-assistant-turn]");
      const text = answer?.querySelector("p")?.firstChild;
      if (!answer || !(text instanceof Text)) {
        throw new Error("no answer below the view");
      }

      const { x, y } = divider.getBoundingClientRect();
      const point = (type: string, pulled: number): void => {
        divider.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            isPrimary: true,
            buttons: type === "pointerup" ? 0 : 1,
            clientX: x - pulled,
            clientY: y,
          }),
        );
      };
      point("pointerdown", 0);
      point("pointermove", 100);
      await frames(2);
      if (!document.documentElement.matches(".traycer-panel-resizing")) {
        throw new Error("the divider isn't dragged");
      }
      // A text of the answer changes, a frame later a piece is added to it, and
      // one size is read. A second read would hide the fault.
      text.data = "A shorter text";
      await frames(1);
      const piece = document.createElement("div");
      piece.textContent = "A new piece";
      answer.append(piece);
      const { height } = piece.getBoundingClientRect();
      await frames(5);
      point("pointerup", 100);
      await frames(5);
      return height > 0 ? "the page answers" : "the piece has no size";
    }, ROW)
    .catch((error: unknown) => String(error));

  expect(outcome).toBe("the page answers");
});
