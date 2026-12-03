import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's chat answers approvals in the classic approval queue, as every chat
// does: one card for all of them with Approve all and Deny all, never a card
// per approval. Approve all leaves out the cautious row and the one still
// with the judge; the conversation's settled approvals read Approved and
// Denied.
//
// The fixture is the real queue and settled cards under the real Courier
// skin. Pictures: each test attaches its page at desktop and phone width.
// BOT_CHAT_APPROVAL_SHOTS_DIR=<dir> also writes them into <dir>.

const DESKTOP = { width: 1000, height: 700 };
const PHONE = { width: 390, height: 844 };
const SHOTS_DIR = process.env.BOT_CHAT_APPROVAL_SHOTS_DIR;

declare global {
  interface Window {
    __botChatApprovals?: {
      readonly ready: true;
      readonly decisions: () => ReadonlyArray<readonly [string, boolean]>;
    };
  }
}

async function open(page: Page): Promise<void> {
  await page.goto(fixture("bot-chat-approval-card"));
  await page.waitForFunction(() => window.__botChatApprovals?.ready === true);
  await expect(page.getByTestId("approval-prompt")).toBeVisible();
}

async function pictures(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  for (const [form, size] of [
    ["desktop", DESKTOP],
    ["phone", PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await nextFrames(page, 2);
    const shot = await page.screenshot({ fullPage: true });
    await testInfo.attach(`${name}-${form}`, {
      body: shot,
      contentType: "image/png",
    });
    if (SHOTS_DIR !== undefined) {
      await mkdir(SHOTS_DIR, { recursive: true });
      await writeFile(path.join(SHOTS_DIR, `${name}-${form}.png`), shot);
    }
  }
  await page.setViewportSize(DESKTOP);
}

test.use({ viewport: DESKTOP, deviceScaleFactor: 1 });

test("a bot's chat shows the classic queue and its settled cards read Approved and Denied", async ({
  page,
}, testInfo) => {
  await open(page);
  const queue = page.getByTestId("approval-prompt");
  await expect(
    queue.getByRole("button", { name: /Approve all/ }),
  ).toBeVisible();
  await expect(queue.getByRole("button", { name: /Deny all/ })).toBeVisible();
  await expect(queue.getByTestId("approval-individual-count")).toBeVisible();
  await expect(page.getByTestId("courier-pending-approval")).toHaveCount(0);

  const conversation = page.getByTestId("conversation");
  const settledCards = conversation.getByTestId("courier-settled-approval");
  await expect(settledCards).toHaveCount(2);
  await expect(settledCards.nth(0)).toContainText("Approved");
  await expect(settledCards.nth(1)).toContainText("Denied");
  await expect(conversation).not.toContainText("Allowed once");
  await expect(conversation).not.toContainText("Ran a command");
  await pictures(page, testInfo, "bot-chat-approvals-pending");
});

test("at phone width the queue's header wraps inside its card with a mixed batch", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await open(page);
  const fits = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="approval-prompt"]');
    if (card === null) return null;
    const cardBox = card.getBoundingClientRect();
    const overflowing = Array.from(card.querySelectorAll("button, span"))
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.right > cardBox.right + 0.5);
    return {
      cardWithinViewport: cardBox.right <= window.innerWidth,
      pageScrollsSideways:
        document.documentElement.scrollWidth > window.innerWidth,
      cardScrollsSideways: card.scrollWidth > card.clientWidth,
      overflowingCount: overflowing.length,
    };
  });
  expect(fits).toEqual({
    cardWithinViewport: true,
    pageScrollsSideways: false,
    cardScrollsSideways: false,
    overflowingCount: 0,
  });
  await expect(
    page
      .getByTestId("approval-prompt")
      .getByRole("button", { name: /Approve all/ }),
  ).toBeInViewport({ ratio: 1 });
});

test("Approve all approves the two answerable approvals and leaves the cautious one and the judge's", async ({
  page,
}, testInfo) => {
  await open(page);
  await page
    .getByTestId("approval-prompt")
    .getByRole("button", { name: /Approve all/ })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.__botChatApprovals?.decisions()))
    .toEqual([
      ["test", true],
      ["lint", true],
    ]);
  await expect(page.getByTestId("approval-prompt")).toContainText(
    "git push --force",
  );
  await pictures(page, testInfo, "bot-chat-approvals-after-approve-all");
});
