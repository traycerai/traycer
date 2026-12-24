import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A board whose file changed: what stays on screen until the new page is
// there, in Chrome's own paint. When the old page goes, and what may not be
// kept, is decided in jsdom (`components/sandbox/__tests__/`).

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });
// A board can still ask for a file when its test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

interface PlayProbe {
  readonly rewriteBoardA: () => void;
  readonly holdBoardReloadRead: () => void;
  readonly isBoardReloadReadHeld: () => boolean;
  readonly releaseBoardReloadRead: () => void;
  readonly setPicture: (state: "held" | "missing" | "there") => void;
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
}
interface ProbeWindow extends Window {
  __playProbe?: PlayProbe;
}

function newest(page: Page) {
  return page.frameLocator('iframe[title="A"]');
}

/** Every page of board A in the document, the one on its way included. */
function pagesOfA(page: Page) {
  return page.locator('iframe[src*="boards/a.html"]');
}

async function open(page: Page, query: string): Promise<void> {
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
        headers: { "access-control-allow-origin": "*" },
        body: Buffer.from(served.base64, "base64"),
      });
    },
  );
  await page.addInitScript(() => {
    const probe = window as ProbeWindow;
    let current: PlayProbe | undefined;
    Object.defineProperty(probe, "__playProbe", {
      get: () => current,
      set: (value: PlayProbe) => {
        value.setPicture("missing");
        current = value;
      },
    });
  });
  await page.goto(`${fixture("canvas-play")}${query}`);
  await expect(newest(page).locator('[data-tid="name"]')).toHaveText("A");
  // Only a page that finished loading can stay.
  await expect
    .poll(() =>
      newest(page)
        .locator("body")
        .evaluate(() => document.readyState),
    )
    .toBe("complete");
  await nextFrames(page, 6);
}

/** Another version of board A arrives, and its page cannot be read yet. */
async function replaceHeld(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probe = (window as ProbeWindow).__playProbe;
    probe?.holdBoardReloadRead();
    probe?.rewriteBoardA();
  });
  await page.waitForFunction(
    () => (window as ProbeWindow).__playProbe?.isBoardReloadReadHeld() === true,
  );
  await nextFrames(page, 6);
}

function release(page: Page): Promise<void> {
  return page.evaluate(() =>
    (window as ProbeWindow).__playProbe?.releaseBoardReloadRead(),
  );
}

test("a changed board looks as it did until its new page is there", async ({
  page,
}) => {
  await open(page, "");
  const box = await page.locator('iframe[title="A"]').boundingBox();
  if (box === null) throw new Error("board A has no box");
  // Clear of the comment pin, which waits for the new page as it did before.
  // The random token each load draws is in it.
  const clip = { ...box, y: box.y + box.height / 2, height: box.height / 2 };
  const before = await page.screenshot({ clip });

  await replaceHeld(page);
  await expect(pagesOfA(page)).toHaveCount(2);
  const meanwhile = await page.screenshot({ clip });
  expect(meanwhile.equals(before)).toBe(true);

  await release(page);
  await expect(newest(page).locator('[data-tid="name"]')).toHaveText("A2");
  await expect(pagesOfA(page)).toHaveCount(1);
  await expect(page.locator('iframe[title="A"]')).toHaveCSS("opacity", "1");
  const after = await page.screenshot({ clip });
  expect(after.equals(before)).toBe(false);
});

test("a text typed on a board stays in its field until the new page is there", async ({
  page,
}) => {
  await open(page, "");
  await page.locator('iframe[title="A"]').scrollIntoViewIfNeeded();
  const at = await newest(page)
    .locator('[data-tid="name"]')
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      return {
        x: (rect.x + rect.width / 2) / innerWidth,
        y: (rect.y + rect.height / 2) / innerHeight,
      };
    });
  const box = await page.locator('iframe[title="A"]').boundingBox();
  if (box === null) throw new Error("board A has no box");
  await page.mouse.dblclick(
    box.x + at.x * box.width,
    box.y + at.y * box.height,
  );
  const field = page.getByRole("textbox", { name: "Edit element text" });
  await field.fill("A2");
  await field.press("Enter");
  await expect(field).toHaveJSProperty("readOnly", true);

  await replaceHeld(page);
  await expect(field).toHaveValue("A2");
  await expect(pagesOfA(page)).toHaveCount(2);

  await release(page);
  await expect(field).toHaveCount(0);
  await expect(newest(page).locator('[data-tid="name"]')).toHaveText("A2");
});

test("a picture that does not come holds a change back for a few seconds only", async ({
  page,
}) => {
  await open(page, "?pictures");
  await page.evaluate(() => {
    const probe = (window as ProbeWindow).__playProbe;
    probe?.setPicture("held");
    probe?.rewriteBoardA();
  });
  // The new page has its text and its full size, and waits for its pictures.
  await expect(newest(page).locator('[data-tid="name"]')).toHaveText("A2");
  await expect(pagesOfA(page)).toHaveCount(2);
  const width = await newest(page)
    .locator("body")
    .evaluate(() => innerWidth);
  expect(width).toBe(640);

  await expect(pagesOfA(page)).toHaveCount(1, { timeout: 8_000 });
  await expect(page.locator('iframe[title="A"]')).toHaveCSS("opacity", "1");
  await page.evaluate(() =>
    (window as ProbeWindow).__playProbe?.setPicture("there"),
  );
});
