import { expect, test, type FrameLocator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";
import {
  findBar,
  findBox,
  installAnswerHold,
  openFindFixture,
  painted,
  reading,
  showFiles,
} from "./support/page-find.ts";

// Find on an HTML page as the reader meets it: the app's keys and bar, the real
// sandboxed frame and the finder served inside it. What the finder counts is
// `page-finder.spec.ts`'s subject.

test.use({ viewport: { width: 1000, height: 640 } });

const STYLE = `<style>body { margin:0; padding:24px; font:16px/24px sans-serif } .far { height:1200px }</style>`;

/** "harbour" three times here, once on the second page. */
function report(extra: string): Readonly<Record<string, string>> {
  return {
    "index.html": `${STYLE}<h1>Harbour report</h1><p>The harbour was quiet.</p>
      <div class="far"></div><p id="last">A harbour note closes the page.</p>${extra}
      <p><a href="second.html">Second page</a></p><div class="far"></div>`,
    "second.html": `${STYLE}<h1>Second page</h1><p>One harbour only.</p>`,
  };
}

const REPORT = report("");

function framed(page: Page): FrameLocator {
  return page.frameLocator('iframe[title="Report"]');
}

/** The page is up once its frame shows the heading. */
async function openReport(page: Page, url: string): Promise<FrameLocator> {
  await openFindFixture(page, url, REPORT);
  const frame = framed(page);
  await expect(frame.locator("h1")).toHaveText("Harbour report");
  return frame;
}

/** Find from the app's own chrome, then the words. */
async function findFromOutside(page: Page, words: string): Promise<void> {
  await page.locator("#outside").focus();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findBox(page)).toBeFocused();
  await page.keyboard.type(words);
}

function raised(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.querySelector("dialog")?.matches(":modal") === true,
  );
}

/**
 * The reader scrolls 700px on, and the app hears of it: only then can it put
 * them back on a page that reloads.
 */
async function scrollOn(page: Page, frame: FrameLocator): Promise<void> {
  const told = await page.evaluateHandle(() => {
    const tops: number[] = [];
    window.addEventListener(
      "message",
      (
        event: MessageEvent<{
          readonly method?: string;
          readonly params?: { readonly scroll?: { readonly top: number } };
        }>,
      ) => {
        const top = event.data.params?.scroll?.top;
        if (
          event.data.method === "traycer/notifications/html-view" &&
          top !== undefined
        )
          tops.push(top);
      },
    );
    return tops;
  });
  await frame.locator("h1").hover();
  await page.mouse.wheel(0, 700);
  await expect.poll(() => told.evaluate((tops) => tops.at(-1))).toBe(700);
}

function scrolled(frame: FrameLocator): Promise<number> {
  return frame.locator("html").evaluate(() => window.scrollY);
}

async function expand(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Expand" }).click();
  await expect.poll(() => raised(page)).toBe(true);
}

test("the bar counts the page's hits, steps round them and unpaints them when closed", async ({
  page,
}) => {
  const frame = await openReport(page, fixture("page-find"));
  await findFromOutside(page, "harbour");
  await expect(reading(page)).toHaveText("1 of 3");
  expect(await painted(frame)).toBe(3);

  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(reading(page)).toHaveText("3 of 3");
  await expect(frame.locator("#last")).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(reading(page)).toHaveText("1 of 3");
  await page.keyboard.press("Shift+Enter");
  await expect(reading(page)).toHaveText("3 of 3");

  // The page's own controls stay in reach above the bar.
  const controls = await boxOf(page.getByRole("button", { name: "Expand" }));
  expect((await boxOf(findBar(page))).y).toBeGreaterThanOrEqual(
    controls.y + controls.height,
  );

  await page.getByRole("button", { name: "Close find" }).click();
  await expect(findBar(page)).toHaveCount(0);
  await expect.poll(() => painted(frame)).toBe(0);
});

test("the find keys work from inside the page", async ({ page }) => {
  const frame = await openReport(page, fixture("page-find"));
  await frame.locator("h1").click();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findBox(page)).toBeFocused();
  await page.keyboard.type("harbour");
  await expect(reading(page)).toHaveText("1 of 3");

  await frame.locator("h1").click();
  await page.keyboard.press("ControlOrMeta+g");
  await expect(reading(page)).toHaveText("2 of 3");
});

test("the find keys work in the expanded page, from the page and from its controls", async ({
  page,
}) => {
  const frame = await openReport(page, fixture("page-find"));
  await expand(page);

  await frame.locator("h1").click();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findBox(page)).toBeFocused();
  await page.keyboard.type("harbour");
  await expect(reading(page)).toHaveText("1 of 3");

  await page.getByRole("button", { name: "Close", exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findBox(page)).toBeFocused();
});

test("Escape in the bar of an expanded page closes the bar, and only the next one lowers the page", async ({
  page,
}) => {
  const frame = await openReport(page, fixture("page-find"));
  await expand(page);
  await frame.locator("h1").click();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findBox(page)).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  expect(await raised(page)).toBe(true);

  await page.keyboard.press("Escape");
  await expect.poll(() => raised(page)).toBe(false);
});

test("Escape on one of the bar's buttons lowers an expanded page", async ({
  page,
}) => {
  await openReport(page, fixture("page-find"));
  await findFromOutside(page, "harbour");
  await expand(page);
  await page.getByRole("button", { name: "Close find" }).focus();

  await page.keyboard.press("Escape");

  await expect.poll(() => raised(page)).toBe(false);
});

test("an open search keeps the caret when the page is expanded and lowered again", async ({
  page,
}) => {
  await openReport(page, fixture("page-find"));
  await findFromOutside(page, "harbour");

  await expand(page);
  await expect(findBox(page)).toBeFocused();

  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => raised(page)).toBe(false);
  await expect(findBox(page)).toBeFocused();
});

test("another page of the artifact is searched with the same words", async ({
  page,
}) => {
  const frame = await openReport(page, fixture("page-find"));
  await findFromOutside(page, "harbour");
  await expect(reading(page)).toHaveText("1 of 3");

  await frame.getByRole("link", { name: "Second page" }).click();

  await expect(frame.locator("h1")).toHaveText("Second page");
  await expect(reading(page)).toHaveText("1 of 1");
  expect(await painted(frame)).toBe(1);
});

test("a page rewritten under a search keeps the current hit and the reader's place, without the bar blinking", async ({
  page,
}) => {
  const frame = await openReport(page, fixture("page-find"));
  await findFromOutside(page, "harbour");
  await page.keyboard.press("Enter");
  await expect(reading(page)).toHaveText("2 of 3");
  // Away from the current hit.
  await scrollOn(page, frame);
  const readings = await findBar(page).evaluateHandle((bar) => {
    const seen: string[] = [];
    new MutationObserver(() => {
      const now = bar.querySelector("[data-status]")?.textContent ?? "";
      if (seen.at(-1) !== now) seen.push(now);
    }).observe(bar, { subtree: true, childList: true, characterData: true });
    return seen;
  });

  await showFiles(page, report("<p>A new harbour line.</p>"));

  await expect(reading(page)).toHaveText("2 of 4");
  await expect.poll(() => scrolled(frame)).toBe(700);
  expect(await readings.jsonValue()).toEqual(["2 of 4"]);
});

test("a rewrite that gives the words their first match does not scroll to it", async ({
  page,
}) => {
  const frame = await openReport(page, fixture("page-find"));
  await findFromOutside(page, "lantern");
  await expect(reading(page)).toHaveText("No matches");
  await scrollOn(page, frame);

  await showFiles(page, report("<p>A lantern line.</p>"));

  await expect(reading(page)).toHaveText("1 of 1");
  await expect.poll(() => scrolled(frame)).toBe(700);
});

test("new words the page has not answered when it is shown again open on their first hit", async ({
  page,
}) => {
  await page.addInitScript(installAnswerHold);
  const frame = await openReport(page, fixture("page-find"));
  await findFromOutside(page, "harbour");
  await page.keyboard.press("Enter");
  await expect(reading(page)).toHaveText("2 of 3");

  // The answer for the new word is still on its way when the page is rewritten.
  await page.evaluate(() => window.__findAnswers.hold());
  await findBox(page).fill("lantern");
  await expect
    .poll(() => page.evaluate(() => window.__findAnswers.count()))
    .toBe(1);
  await page.evaluate(() => window.__findAnswers.stopHolding());
  await showFiles(
    page,
    report(`<p id="lantern">A lantern line.</p><p>Another lantern.</p>`),
  );

  await expect(reading(page)).toHaveText("1 of 2");
  await expect(frame.locator("#lantern")).toBeInViewport();
});

test("the page's own scripts never hear that it is being searched", async ({
  page,
}) => {
  await openFindFixture(page, fixture("page-find"), {
    "index.html": `${STYLE}<h1>Harbour report</h1><p>One harbour.</p><script>
      addEventListener("message", (event) => {
        if (event.data?.method === "traycer/find")
          document.documentElement.dataset.heard = "yes";
      }, true);
    </script>`,
  });
  const frame = framed(page);
  await expect(frame.locator("h1")).toBeVisible();
  await findFromOutside(page, "harbour");
  await expect(reading(page)).toHaveText("1 of 2");
  await page.keyboard.press("Enter");
  await expect(reading(page)).toHaveText("2 of 2");
  await page.getByRole("button", { name: "Close find" }).click();
  await expect.poll(() => painted(frame)).toBe(0);

  await expect(frame.locator("html")).not.toHaveAttribute("data-heard", "yes");
});

test("a page shown in a chat leaves Find to the chat", async ({ page }) => {
  const frame = await openReport(page, `${fixture("page-find")}?surface=chat`);
  await findFromOutside(page, "harbour");

  // This fixture's chat registers no search of its own, so the bar says so.
  await expect(reading(page)).toHaveAttribute("data-status", "unavailable");
  expect(await painted(frame)).toBe(0);
});
