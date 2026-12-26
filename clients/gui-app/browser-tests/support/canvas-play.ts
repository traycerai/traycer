import { expect, type Locator, type Page } from "@playwright/test";

import { fixture } from "./fixtures.ts";

// The `canvas-play` fixture: two boards on one canvas, their pages served by
// the spec's own page.

interface ProbeWindow extends Window {
  __playProbe?: {
    readonly ready: boolean;
    readonly serve: (url: string) => Promise<{
      readonly status: number;
      readonly mediaType: string;
      readonly base64: string;
    }>;
  };
}

export function board(within: Page | Locator, title: string) {
  return within.frameLocator(`iframe[title="${title}"]`);
}

/**
 * Boards come from an address no network answers; the page serves them, each
 * with `appended` at its end.
 */
export async function serveBoardsFromPage(
  page: Page,
  appended: string,
): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__playProbe?.serve(url),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body: Buffer.concat([
          Buffer.from(served.base64, "base64"),
          Buffer.from(appended),
        ]),
      });
    },
  );
}

/**
 * Opens `?threeBoards` and runs all its boards by way of full view: on the
 * second page, from its board B back to C and to A of the first page, and to C
 * again. Full view is left on C, over a canvas still on the second page.
 */
export async function walkBothPagesInFullView(page: Page): Promise<void> {
  await serveBoardsFromPage(page, "");
  await page.goto(`${fixture("canvas-play")}?threeBoards`);
  await page.waitForFunction(
    () => (window as ProbeWindow).__playProbe?.ready === true,
  );
  const pages = page.getByRole("button", { name: "Pages", exact: true });
  await pages.click();
  await page.getByRole("button", { name: "Page 2", exact: true }).click();
  // The closed menu hands the keyboard to its button from a timer. A press
  // before that could have the button take it back.
  await expect(pages).toBeFocused();
  await page.getByRole("button", { name: "Play B fullscreen" }).click();
  for (const [step, title] of [
    ["Previous board", "C"],
    ["Previous board", "A"],
    ["Next board", "C"],
  ]) {
    await page.getByRole("button", { name: step }).click();
    await expect(page.getByRole("button", { name: "Choose board" })).toHaveText(
      title,
    );
    await expect(board(page, title).locator('[data-tid="name"]')).toHaveText(
      title,
    );
  }
}
