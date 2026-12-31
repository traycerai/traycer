import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { openQueue } from "./support/message-queue.ts";

// A chat whose stated kind is agent takes no person's message: its live tile
// draws no message box, a notice stands in its place and carries Stop while a
// turn runs, and the pending approval, the queue's operating controls and the
// running work stay. A message queued before the label keeps Delete, not Edit
// or Steer.
//
// The fixture is the live tile's own lower surface with the access the tile
// gives such a chat. Pictures: each test attaches its page at desktop and
// phone width. AGENT_CHAT_SHOTS_DIR=<dir> also writes them into <dir>.

const DESKTOP = { width: 1000, height: 700 };
const PHONE = { width: 390, height: 844 };
const SHOTS_DIR = process.env.AGENT_CHAT_SHOTS_DIR;
const NOTICE =
  "Workers take their work from their bot. Message the bot instead.";

declare global {
  interface Window {
    __agentChat?: {
      readonly ready: boolean;
      readonly decisions: () => ReadonlyArray<readonly [string, boolean]>;
      readonly stops: () => number;
      readonly cancelled: () => ReadonlyArray<string>;
    };
  }
}

async function open(page: Page): Promise<void> {
  await page.goto(fixture("agent-chat-read-only"));
  await page.waitForFunction(() => window.__agentChat?.ready === true);
  await expect(page.getByText(NOTICE)).toBeVisible();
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

test("an agent's chat has no message box: the notice with Stop, the pending approval and the running work", async ({
  page,
}, testInfo) => {
  await open(page);
  const tile = page.getByTestId("agent-chat-tile");
  await expect(tile.getByRole("textbox")).toHaveCount(0);
  await expect(tile.getByRole("button", { name: "Send" })).toHaveCount(0);

  // Where it runs stands under the notice, inside the tile, for reading only.
  const host = tile.getByTestId("host-workspace-selector-host-slot");
  await expect(host).toHaveText("Ada's MacBook Pro");
  await expect(host.getByRole("button")).toHaveCount(0);
  const folder = tile.getByTestId("workspace-summary-trigger");
  await expect(folder).toContainText("web-app");
  await expect(folder).toContainText("fix/login");
  const noticeBox = await page.getByText(NOTICE).boundingBox();
  const hostBox = await host.boundingBox();
  if (noticeBox === null || hostBox === null) throw new Error("not drawn");
  expect(hostBox.y).toBeGreaterThan(noticeBox.y + noticeBox.height);

  const approval = page.getByTestId("approval-prompt");
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("git push origin fix/login");

  const stop = page.getByTestId("chat-stop-button");
  await expect(stop).toBeVisible();
  await expect(stop).toBeEnabled();

  await openQueue(page);
  await expect(tile).toContainText("Then rerun the login tests.");
  await expect(
    tile.getByRole("button", { name: "Delete queued message" }),
  ).toBeVisible();
  await expect(tile.getByRole("button", { name: /^Edit queued/ })).toHaveCount(
    0,
  );
  await expect(
    tile.getByRole("button", { name: "Steer queued message now" }),
  ).toHaveCount(0);
  await pictures(page, testInfo, "agent-chat-read-only");
});

test("Stop, the approval and Delete still act", async ({ page }) => {
  await open(page);
  await page.getByTestId("chat-stop-button").click();
  await expect
    .poll(() => page.evaluate(() => window.__agentChat?.stops()))
    .toBe(1);

  await openQueue(page);
  await page
    .getByTestId("agent-chat-tile")
    .getByRole("button", { name: "Delete queued message" })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.__agentChat?.cancelled()))
    .toEqual(["queued-earlier"]);

  await page
    .getByTestId("approval-prompt")
    .getByRole("button", { name: /^Approve/ })
    .first()
    .click();
  await expect
    .poll(() => page.evaluate(() => window.__agentChat?.decisions()))
    .toEqual([["approval-push", true]]);
});
