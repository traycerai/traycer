import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A message another agent sends a chat is held by the host as a queue item
// for a moment before it runs. A bot's chat shown as its conversation draws
// nothing of an agent's message, so no queue row may show, not even for a
// frame; the Detailed view lists it as a queue row, as ever.

const QUEUE_PARTS = '[data-testid^="queued-message"]';

declare global {
  interface Window {
    __queueSurfaceSeen?: number;
  }
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("chat-send-follow")}${query}`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
  await nextFrames(page, 2);
}

/** Counts every time a part of the queue section is put in the page, however briefly it stays. */
async function watchQueueSurface(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    window.__queueSurfaceSeen = document.querySelectorAll(selector).length;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          const found =
            (node.matches(selector) ? 1 : 0) +
            node.querySelectorAll(selector).length;
          window.__queueSurfaceSeen = (window.__queueSurfaceSeen ?? 0) + found;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }, QUEUE_PARTS);
}

async function surfaceSeen(page: Page): Promise<number> {
  return page.evaluate(() => window.__queueSurfaceSeen ?? 0);
}

async function agentSends(
  page: Page,
  status: "pending" | "paused",
): Promise<void> {
  await page.evaluate((state) => {
    window.__followDriver?.host.agentQueueAdded("agent-message-1", state);
  }, status);
}

for (const viewport of [
  { width: 1200, height: 800 },
  { width: 390, height: 800 },
]) {
  test.describe(`at ${String(viewport.width)} px`, () => {
    test.use({ viewport });

    test("conversation view: an agent's message held by the host draws no queue section at any moment, and none once it runs", async ({
      page,
    }) => {
      await open(page, "?courier");
      await watchQueueSurface(page);

      await agentSends(page, "pending");
      // The first frame after the host's frame, and every one until it is gone.
      await nextFrames(page, 1);
      expect(await page.locator(QUEUE_PARTS).count()).toBe(0);
      await nextFrames(page, 3);
      await page.evaluate(() => {
        window.__followDriver?.host.queueRemoved();
      });
      await nextFrames(page, 3);

      expect(await page.locator(QUEUE_PARTS).count()).toBe(0);
      expect(await surfaceSeen(page)).toBe(0);
    });

    test("conversation view: an agent's paused message keeps its queue row, to resume it", async ({
      page,
    }) => {
      await open(page, "?courier");

      await agentSends(page, "paused");

      await expect(page.getByTestId("queued-message-row")).toHaveCount(1);
      // The control that is why the row is kept: Resume, for the held message.
      await expect(page.getByTestId("resume-queue-button")).toBeVisible();
    });

    test("the Detailed view lists an agent's message as a queue row", async ({
      page,
    }) => {
      await open(page, "");

      await agentSends(page, "pending");

      await expect(page.getByTestId("queued-message-row")).toHaveCount(1);
      await expect(page.getByTestId("queued-message-rows")).toBeVisible();
    });
  });
}
