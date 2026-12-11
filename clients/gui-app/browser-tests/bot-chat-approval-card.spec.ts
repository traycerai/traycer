import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's chat answers approvals in the classic approval queue, as every chat
// does: one card for all of them with Approve all and Deny all, never a card
// per approval. Approve all leaves out the cautious row and the one still
// with the judge; the conversation's settled approvals are outcome lines
// reading Allowed once and Denied, each followed by its command.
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
      readonly openRevertQuestion: () => void;
      readonly showDetailedView: (detailed: boolean) => void;
      readonly revertCalls: () => ReadonlyArray<boolean | "keep">;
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

test("a bot's chat shows the classic queue and its settled approvals read Allowed once and Denied", async ({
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
  // A decided approval folds into the turn's activity group, as in any chat;
  // opened, it is an outcome line with its command, never a courier card.
  const groups = conversation.getByRole("button", { name: /1 request/ });
  await expect(groups).toHaveCount(2);
  await groups.nth(1).click();
  await groups.nth(0).click();
  await expect(
    conversation.getByText("Allowed once", { exact: true }),
  ).toBeVisible();
  await expect(conversation.getByText("Denied", { exact: true })).toBeVisible();
  await expect(conversation).toContainText("bun install");
  await expect(conversation).toContainText("rm -rf node_modules");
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

test("an edit's revert question is not on the page while the bubble view hides it, no key reaches it, and it comes back with the person's choice", async ({
  page,
}) => {
  await open(page);
  const revertCalls = (): Promise<ReadonlyArray<boolean | "keep">> =>
    page.evaluate(() => window.__botChatApprovals?.revertCalls() ?? []);
  await page.evaluate(() => window.__botChatApprovals?.openRevertQuestion());
  const dialog = page.getByTestId("revert-on-edit-dialog");
  await expect(dialog).toBeVisible();
  const checkbox = page.getByRole("checkbox", { name: /also revert/i });
  await checkbox.click();
  await expect(checkbox).toHaveAttribute("aria-checked", "false");

  // Hidden, it is gone at once: no element lingers for an exit animation...
  expect(
    await page.evaluate(async () => {
      window.__botChatApprovals?.showDetailedView(false);
      // The first frame that has committed the switch.
      while (
        document.querySelector('[data-fixture-detailed-view="false"]') === null
      ) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return document.querySelectorAll(
        '[role="dialog"], [data-slot="dialog-overlay"]',
      ).length;
    }),
  ).toBe(0);
  // ...so no key, pressed at once, confirms, keeps or dismisses it...
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Escape");
  await nextFrames(page, 4);
  expect(await revertCalls()).toEqual([]);
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  // ...and nothing of it is under the pointer where it lay.
  expect(
    await page.evaluate(() => {
      const atCentre = document.elementFromPoint(
        window.innerWidth / 2,
        window.innerHeight / 2,
      );
      return (
        atCentre !== null &&
        atCentre.closest('[role="dialog"], [data-slot="dialog-overlay"]') ===
          null
      );
    }),
  ).toBe(true);

  await page.evaluate(() => window.__botChatApprovals?.showDetailedView(true));
  await expect(dialog).toBeVisible();
  await expect(checkbox).toHaveAttribute("aria-checked", "false");
  await dialog.press("Enter");
  await expect.poll(revertCalls).toEqual([false]);
});

for (const how of ["Cancel", "Escape"] as const) {
  test(`a revert question closed with ${how} does nothing on an Enter pressed at once`, async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => window.__botChatApprovals?.openRevertQuestion());
    const dialog = page.getByTestId("revert-on-edit-dialog");
    await expect(dialog).toBeVisible();
    if (how === "Cancel") {
      await dialog.getByRole("button", { name: /Cancel/ }).click();
    } else {
      await page.keyboard.press("Escape");
    }
    // At once, while the closed question plays out its exit.
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Enter");
    await expect(dialog).toHaveCount(0);
    await nextFrames(page, 2);
    expect(
      await page.evaluate(() => window.__botChatApprovals?.revertCalls() ?? []),
    ).toEqual([]);
  });
}
