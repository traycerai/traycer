import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// An edit to an HTML artifact loads a fresh document. The page reports where
// the reader is after each scroll, and the document that replaces it opens
// there again: at the same block when the edit
// moved it, at the same pixel offset when the block is gone. Scroll offsets and
// block positions are layout, which jsdom cannot decide.
//
// The page lives in a sandboxed frame with an opaque origin, which the test
// cannot reach through `contentDocument`; every in-frame read goes through
// Playwright's frame locators.

test.use({ viewport: { width: 900, height: 700 }, actionTimeout: 10_000 });

const FRAME_TITLE = "Scroll restore page";
// Tracks the fixture's sizes: sections are 300px tall, and the edit inserts
// 900px above all of them.
const SECTION_HEIGHT_PX = 300;
const INSERTED_HEIGHT_PX = 900;
const READ_SECTION = 15;
const TOLERANCE_PX = 2;

interface ScrollRestoreProbe {
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
  readonly edit: (version: "inserted" | "retexted") => void;
  readonly conceal: (mode: "shown" | "visibility" | "display") => void;
  readonly reports: () => number;
}
interface ProbeWindow extends Window {
  __scrollRestoreProbe?: ScrollRestoreProbe;
}

function pageFrame(page: Page) {
  return page.frameLocator(`iframe[title="${FRAME_TITLE}"]`);
}

/** Where the page's artifact address is served from: no network answers it. */
async function serveArtifactFromPage(page: Page): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__scrollRestoreProbe?.serve(url),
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
}

/**
 * Opens the fixture, scrolls the page so the heading of a mid-page section
 * sits just below the top of the view, and returns once the app has received
 * the page's report of that scroll.
 */
async function readMidPage(page: Page) {
  await serveArtifactFromPage(page);
  await page.goto(fixture("html-artifact-scroll-restore"));
  const heading = pageFrame(page).getByRole("heading", {
    name: `Original heading ${String(READ_SECTION)}`,
  });
  await expect(pageFrame(page).locator("section").first()).toBeVisible();
  const reportsBefore = await page.evaluate(
    () => (window as ProbeWindow).__scrollRestoreProbe?.reports() ?? 0,
  );
  const scrollTop = (READ_SECTION - 1) * SECTION_HEIGHT_PX - 40;
  await heading.evaluate((_, top) => {
    window.scrollTo({ top, behavior: "instant" });
  }, scrollTop);
  await page.waitForFunction(
    (before) =>
      ((window as ProbeWindow).__scrollRestoreProbe?.reports() ?? 0) > before,
    reportsBefore,
  );
  return {
    scrollTop,
    headingTop: await heading.evaluate((h) => h.getBoundingClientRect().top),
  };
}

function scrollY(page: Page): Promise<number> {
  return pageFrame(page)
    .locator("body")
    .evaluate(() => window.scrollY);
}

async function edit(page: Page, version: "inserted" | "retexted") {
  await page.evaluate(
    (next) => (window as ProbeWindow).__scrollRestoreProbe?.edit(next),
    version,
  );
  // The replacement document is the one that has the marker.
  await expect(pageFrame(page).locator("#edited-marker")).toBeVisible();
}

test("an edit that adds height above the reader keeps the block they were reading at the same place", async ({
  page,
}) => {
  const read = await readMidPage(page);
  expect(read.headingTop).toBeGreaterThan(0);
  expect(read.headingTop).toBeLessThan(200);

  await edit(page, "inserted");
  const heading = pageFrame(page).getByRole("heading", {
    name: `Original heading ${String(READ_SECTION)}`,
  });

  await expect
    .poll(async () =>
      Math.abs(
        (await heading.evaluate((h) => h.getBoundingClientRect().top)) -
          read.headingTop,
      ),
    )
    .toBeLessThanOrEqual(TOLERANCE_PX);
  // The offset alone would have left the reader in the inserted block; only
  // following the block moves the page down by what was inserted.
  expect(
    Math.abs((await scrollY(page)) - read.scrollTop - INSERTED_HEIGHT_PX),
  ).toBeLessThanOrEqual(TOLERANCE_PX);
});

test("an edit that rewrites every block returns the reader to the same offset", async ({
  page,
}) => {
  const read = await readMidPage(page);
  await edit(page, "retexted");

  await expect
    .poll(async () => Math.abs((await scrollY(page)) - read.scrollTop))
    .toBeLessThanOrEqual(TOLERANCE_PX);
});

async function conceal(
  page: Page,
  mode: "shown" | "visibility" | "display",
): Promise<void> {
  await page.evaluate(
    (next) => (window as ProbeWindow).__scrollRestoreProbe?.conceal(next),
    mode,
  );
}

test("concealing via visibility:hidden keeps live scroll without snapping back to an older report", async ({
  page,
}) => {
  const read = await readMidPage(page);
  const furtherDown = read.scrollTop + 450;
  const wrapper = page.getByTestId("frame-wrapper");

  // Scroll again without waiting for the 150ms report debounce, and observe the
  // return restore message after the bootstrap listener has processed it so the
  // assertion cannot pass before a delayed reset lands.
  await pageFrame(page)
    .locator("body")
    .evaluate((_, top) => {
      document.documentElement.dataset.restoreReceived = "0";
      window.addEventListener("message", (event: MessageEvent<unknown>) => {
        const data = event.data;
        if (
          typeof data === "object" &&
          data !== null &&
          "method" in data &&
          data.method === "traycer/html/scroll"
        ) {
          document.documentElement.dataset.restoreReceived = "1";
        }
      });
      window.scrollTo({ top, behavior: "instant" });
    }, furtherDown);
  await conceal(page, "visibility");
  await expect(wrapper).toHaveCSS("visibility", "hidden");
  await conceal(page, "shown");
  await expect(wrapper).toHaveCSS("visibility", "visible");
  await expect
    .poll(() =>
      pageFrame(page)
        .locator("body")
        .evaluate(() => document.documentElement.dataset.restoreReceived),
    )
    .toBe("1");

  expect(Math.abs((await scrollY(page)) - furtherDown)).toBeLessThanOrEqual(
    TOLERANCE_PX,
  );
});

test("hiding under display:none drops iframe scroll in Chromium and restores it on return", async ({
  page,
}) => {
  const read = await readMidPage(page);

  await conceal(page, "display");
  // Prove Chromium actually dropped the iframe's layout box and reset scrollY.
  await expect
    .poll(async () =>
      pageFrame(page)
        .locator("body")
        .evaluate(() => ({
          rects: document.documentElement.getClientRects().length,
          scrollY: window.scrollY,
        })),
    )
    .toEqual({ rects: 0, scrollY: 0 });

  await conceal(page, "shown");

  await expect
    .poll(async () => Math.abs((await scrollY(page)) - read.scrollTop))
    .toBeLessThanOrEqual(TOLERANCE_PX);
});

test("an edit that lands while hidden under display:none restores the reader's block on return", async ({
  page,
}) => {
  const read = await readMidPage(page);

  await conceal(page, "display");
  await expect(page.getByTestId("frame-wrapper")).toHaveCSS("display", "none");
  await page.evaluate(() =>
    (window as ProbeWindow).__scrollRestoreProbe?.edit("inserted"),
  );
  await expect(pageFrame(page).locator("#edited-marker")).toBeAttached();

  await conceal(page, "shown");
  const heading = pageFrame(page).getByRole("heading", {
    name: `Original heading ${String(READ_SECTION)}`,
  });

  await expect
    .poll(async () =>
      Math.abs(
        (await heading.evaluate((h) => h.getBoundingClientRect().top)) -
          read.headingTop,
      ),
    )
    .toBeLessThanOrEqual(TOLERANCE_PX);
  expect(
    Math.abs((await scrollY(page)) - read.scrollTop - INSERTED_HEIGHT_PX),
  ).toBeLessThanOrEqual(TOLERANCE_PX);
});
