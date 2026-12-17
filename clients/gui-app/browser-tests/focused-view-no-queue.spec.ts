import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's focused chat draws no Message queue block for shell output waiting
// on an open question: the question card sits over the message box with
// nothing between it and the conversation. The Detailed view keeps the whole
// queue, and a paused queue keeps its rows so the hold remains visible.
//
// Drives `src/__tests__/browser/focused-view-no-queue.html`: the queue goes
// through the real `splitWaitingPersonSends` into the real `ChatLowerDock`
// over a real question card and composer shell, in the dark theme.

test.use({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  colorScheme: "dark",
});

async function open(page: Page, search: string): Promise<void> {
  await page.goto(`${fixture("focused-view-no-queue")}${search}`);
  await page.waitForFunction("window.__probeReady === true");
  await expect(
    page.getByText("Which of these should the bot work on first?"),
  ).toBeVisible();
}

test("a focused chat with shell output waiting on a question draws the card and no queue block", async ({
  page,
}, testInfo) => {
  await open(page, "?view=focused");

  await expect(page.getByTestId("queued-message-rows")).toHaveCount(0);
  await expect(page.getByTestId("queued-message-row")).toHaveCount(0);
  await expect(page.getByText("Message queue")).toHaveCount(0);

  await nextFrames(page, 3);
  await page.screenshot({
    path: testInfo.outputPath("focused-view-question-no-queue-dark-1280.png"),
  });
});

test("the Detailed view lists each waiting shell output as a Steer row with a cancel button", async ({
  page,
}) => {
  await open(page, "?view=detailed");

  await expect(page.getByTestId("queued-message-rows")).toBeVisible();
  const rows = page.getByTestId("queued-message-row");
  await expect(rows).toHaveCount(2);
  for (let index = 0; index < 2; index += 1) {
    const row = rows.nth(index);
    await expect(row.getByText("Shell output")).toBeVisible();
    await expect(row.getByText("Steer", { exact: true })).toBeVisible();
    await expect(
      row.getByRole("button", { name: "Cancel queued command output" }),
    ).toBeVisible();
  }
});

test("a paused queue keeps its shell output row in the focused view without manual playback controls", async ({
  page,
}) => {
  await open(page, "?view=focused&paused=1");

  await expect(page.getByTestId("queued-message-rows")).toBeVisible();
  const rows = page.getByTestId("queued-message-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByText("Shell output")).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: /^(Pause|Resume(?: queue)?|Keep paused)$/,
    }),
  ).toHaveCount(0);
});
