import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The progress window while a task's older chats are updated, and the row
// above the task, in real Chrome. What each rule says (one second, once per
// run, quiet runs, an inactive pane, the lane's snapshots) is proven in
// Vitest through the real status lane pipeline; here the claims are what only
// a browser shows: the window is a modal with its own X, closing it returns
// the page to the person, the row keeps saying the update is going, a finished
// run shows its result, and a window never takes the focus from a message box.
//
// NOT RUN where it was written (no browser there).

interface ChatMigrationWindowProbe {
  readonly ready: true;
  readonly start: (runId: number) => Promise<void>;
  readonly progress: (
    runId: number,
    done: number,
    total: number,
  ) => Promise<void>;
  readonly finish: (runId: number) => Promise<void>;
  readonly setTheme: (mode: "light" | "dark") => void;
  readonly canvasClicks: () => number;
}

declare global {
  interface Window {
    __chatMigrationWindowProbe?: ChatMigrationWindowProbe;
  }
}

test.use({ viewport: { width: 1200, height: 700 }, colorScheme: "light" });

const SENTENCE = "This task's chats are still being updated.";

function row(page: Page): Locator {
  return page.getByTestId("chat-migration-row");
}

function progressWindow(page: Page): Locator {
  return page.getByTestId("chat-migration-progress-window");
}

async function open(page: Page): Promise<void> {
  await page.goto(fixture("chat-migration-progress-window"));
  await page.waitForFunction(
    () => window.__chatMigrationWindowProbe?.ready === true,
  );
}

async function start(page: Page, runId: number): Promise<void> {
  await page.evaluate(
    (id) => window.__chatMigrationWindowProbe?.start(id),
    runId,
  );
}

async function finish(page: Page, runId: number): Promise<void> {
  await page.evaluate(
    (id) => window.__chatMigrationWindowProbe?.finish(id),
    runId,
  );
}

test("opens after a second with its title and sentences, closes with the X, and the row keeps saying the update is going until the result", async ({
  page,
}) => {
  await open(page);
  await start(page, 1);
  await expect(progressWindow(page)).toHaveCount(0);

  await expect(progressWindow(page)).toBeVisible({ timeout: 4000 });
  await expect(page.getByText("Updating this task's chats")).toBeVisible();
  await expect(progressWindow(page)).toContainText(SENTENCE);
  await expect(progressWindow(page)).toContainText("The task is still usable.");

  await page.getByRole("button", { name: "Close" }).click();
  await expect(progressWindow(page)).toHaveCount(0);
  await expect(row(page)).toHaveAttribute("data-state", "updating");
  await expect(row(page)).toContainText(SENTENCE);
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await nextFrames(page, 2);

  // The page is the person's again: a click on the canvas lands on it.
  await page
    .getByTestId("canvas-stand-in")
    .click({ position: { x: 20, y: 20 } });
  expect(
    await page.evaluate(() =>
      window.__chatMigrationWindowProbe?.canvasClicks(),
    ),
  ).toBe(1);

  await finish(page, 1);
  await expect(row(page)).toHaveAttribute("data-state", "leftovers");
  await expect(progressWindow(page)).toHaveCount(0);
});

async function progress(
  page: Page,
  runId: number,
  done: number,
  total: number,
): Promise<void> {
  await page.evaluate(
    ([id, d, t]) => window.__chatMigrationWindowProbe?.progress(id, d, t),
    [runId, done, total],
  );
}

test("says how many chats are updated, in the window and in the row, as the count moves", async ({
  page,
}) => {
  await open(page);
  await start(page, 4);
  await expect(progressWindow(page)).toBeVisible({ timeout: 4000 });
  await expect(progressWindow(page)).not.toContainText("chats updated");

  await progress(page, 4, 3, 12);
  await expect(progressWindow(page)).toContainText("3 of 12 chats updated.");

  await progress(page, 4, 9, 12);
  await expect(progressWindow(page)).toContainText("9 of 12 chats updated.");

  await page.getByRole("button", { name: "Close" }).click();
  await expect(progressWindow(page)).toHaveCount(0);
  await expect(row(page)).toHaveAttribute("data-state", "updating");
  await expect(row(page)).toContainText("9 of 12 chats updated.");
});

test("a run that ends within a second shows no window", async ({ page }) => {
  await open(page);
  await start(page, 2);
  await finish(page, 2);

  await page.waitForTimeout(1500);

  await expect(progressWindow(page)).toHaveCount(0);
});

test("never takes the focus from a message box: no window, the row says updating", async ({
  page,
}) => {
  await open(page);
  const box = page.getByTestId("message-box");
  await box.focus();
  await start(page, 3);

  await expect(row(page)).toHaveAttribute("data-state", "updating", {
    timeout: 4000,
  });
  await page.waitForTimeout(500);

  await expect(progressWindow(page)).toHaveCount(0);
  await expect(box).toBeFocused();
  await box.pressSequentially("still typing");
  await expect(box).toHaveValue("still typing");
});
