import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { openQueue, QUEUE_CHIP } from "./support/message-queue.ts";

// A bot's focused chat lists only people's waiting messages in the queue
// behind its chip. For shell output waiting on an open question it draws no
// queue chip. The Detailed view keeps the whole queue, including held
// rows.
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

test("a focused chat with shell output waiting on a question draws the card and no queue", async ({
  page,
}, testInfo) => {
  await open(page, "?view=focused");

  await expect(page.getByTestId("queued-message-row")).toHaveCount(0);
  await expect(page.locator(QUEUE_CHIP)).toHaveCount(0);

  await nextFrames(page, 3);
  await page.screenshot({
    path: testInfo.outputPath("focused-view-question-no-queue-dark-1280.png"),
  });
});

test("the Detailed view lists each waiting shell output as a Steer row with a cancel button", async ({
  page,
}) => {
  await open(page, "?view=detailed");

  await openQueue(page);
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

test("a paused shell notification stays out of the focused view", async ({
  page,
}) => {
  await open(page, "?view=focused&paused=1");

  await expect(page.getByText("Shell output")).toHaveCount(0);
  await expect(page.locator(QUEUE_CHIP)).toHaveCount(0);
});

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`eight long messages from people take a scrolling list, not the page, at ${String(viewport.width)} px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await open(page, "?view=focused&people=8");
    await openQueue(page);

    const rows = page.getByTestId("queued-message-row");
    await expect(rows).toHaveCount(8);
    await expect(page.getByText("Shell output")).toHaveCount(0);
    await expect(
      rows.nth(0).getByTestId("queued-message-person-badge"),
    ).toHaveCount(0);
    await expect(
      rows.nth(1).getByTestId("queued-message-person-badge"),
    ).toContainText("Priya Shah");
    // A narrow panel leaves the line to the message and draws the picture alone.
    const name = rows.nth(1).getByText("Priya Shah", { exact: true });
    const nameWidth = (await name.boundingBox())?.width ?? 0;
    if (viewport.width < 640) expect(nameWidth).toBeLessThanOrEqual(1);
    else expect(nameWidth).toBeGreaterThan(20);

    await nextFrames(page, 3);
    await page.screenshot({
      path: testInfo.outputPath(
        `focused-view-people-queue-${String(viewport.width)}.png`,
      ),
    });
    const list = await page
      .getByTestId("chat-dock-attached-panel")
      .boundingBox();
    expect(list?.height ?? Infinity).toBeLessThanOrEqual(viewport.height / 3);
    await expect(page.getByText("The tests ran.")).toBeInViewport();
  });
}
