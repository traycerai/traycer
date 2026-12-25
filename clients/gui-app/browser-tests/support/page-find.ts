import type { FrameLocator, Locator, Page } from "@playwright/test";

// What the in-app search specs share: a fixture page whose sandboxed frames are
// served by the page itself, and the app's find bar over them.

declare global {
  interface Window {
    /** Keeps a page's find answers from the app until they are delivered. */
    __findAnswers: {
      readonly hold: () => void;
      readonly stopHolding: () => void;
      readonly count: () => number;
      readonly deliver: () => void;
    };
    /** `page-find-harness.tsx`'s probe. */
    __pageFind?: {
      readonly serve: (url: string) => Promise<{
        readonly status: number;
        readonly mediaType: string;
        readonly base64: string;
      }>;
      readonly show: (files: Readonly<Record<string, string>>) => void;
    };
  }
}

/**
 * Loads a search fixture and shows `files` as the artifact's, and returns once
 * Find has a tile to act on.
 */
export async function openFindFixture(
  page: Page,
  url: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  // Pages come from an address no network answers; the fixture serves them.
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (requested) => window.__pageFind?.serve(requested),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body: Buffer.from(served.base64, "base64"),
      });
    },
  );
  await page.goto(url);
  await page.waitForFunction(() => window.__pageFind !== undefined);
  await showFiles(page, files);
  // The tile is drawn after this call returns, so a spec that pressed the find
  // key now could be ahead of it.
  await page.locator("[data-find-target]").waitFor({ state: "attached" });
}

export function showFiles(
  page: Page,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  return page.evaluate((next) => window.__pageFind?.show(next), files);
}

export function findBar(page: Page): Locator {
  return page.getByTestId("tile-find-bar");
}

export function findBox(page: Page): Locator {
  return page.getByRole("textbox", { name: "Find in tile" });
}

/** The bar's count, such as "2 of 3". */
export function reading(page: Page): Locator {
  return findBar(page).locator("[data-status]");
}

/** How many hits are painted in the framed page. */
export function painted(frame: FrameLocator): Promise<number> {
  return frame
    .locator("html")
    .evaluate(() =>
      Array.from(CSS.highlights.values()).reduce(
        (total, highlight) => total + highlight.size,
        0,
      ),
    );
}

/**
 * Goes in before the app: Chrome runs a window's listeners in the order they
 * were added, and this one has to run before the app's.
 */
export function installAnswerHold(): void {
  if (window !== window.top) return;
  let holding = false;
  const held: MessageEvent<unknown>[] = [];
  window.addEventListener(
    "message",
    (event: MessageEvent<{ readonly method?: string } | null>) => {
      if (!holding || event.data?.method !== "traycer/notifications/find")
        return;
      event.stopImmediatePropagation();
      held.push(event);
    },
  );
  window.__findAnswers = {
    hold: () => {
      holding = true;
    },
    stopHolding: () => {
      holding = false;
    },
    count: () => held.length,
    deliver: () => {
      for (const { data, source, origin } of held.splice(0))
        window.dispatchEvent(
          new MessageEvent("message", { data, source, origin }),
        );
    },
  };
}
