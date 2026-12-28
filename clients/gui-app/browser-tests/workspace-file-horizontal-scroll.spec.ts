import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __workspaceFileHorizontalScrollProbe: {
      setWordWrap: (wordWrap: boolean) => void;
      setReadOnly: (value: boolean) => void;
      setContent: (value: string) => void;
    };
  }
}

// The workspace file tile's source view, on the real Pierre renderer in Chrome.
//
// Unwrapped, Diffs gives its code area (`[data-code]`, inside a shadow root) its
// own horizontal scroll box, nested in the tile's `overflow-auto` scroller, and
// stops horizontal overscroll there. That box only exists if the renderer's grid
// cell can be narrower than its content: a cell that grows to the widest line
// leaves the code area exactly as wide as its text, so a trusted horizontal
// wheel over the code has nothing to scroll and nowhere to chain. Layout and
// native wheel scrolling are what jsdom cannot decide.

test.use({ viewport: { width: 1000, height: 800 } });

const WHEEL_DISTANCE = 400;

function scroller(page: Page): Locator {
  return page.getByTestId("workspace-file-scroller");
}

function codeArea(page: Page): Locator {
  return page.locator("diffs-container [data-code]");
}

async function openLongFile(page: Page): Promise<void> {
  await page.goto(fixture("workspace-file-horizontal-scroll"));
  await expect(
    codeArea(page).locator("[data-line]").first(),
    "the painted file",
  ).toBeAttached();
}

async function wheelOverCode(
  page: Page,
  deltaX: number,
  deltaY: number,
): Promise<void> {
  const { x, y } = await centreOf(scroller(page));
  await page.mouse.move(x, y);
  await page.mouse.wheel(deltaX, deltaY);
}

test("a horizontal wheel over the code scrolls the code, not the tile", async ({
  page,
}) => {
  await openLongFile(page);
  await expect
    .poll(
      () =>
        codeArea(page).evaluate((node) => node.scrollWidth - node.clientWidth),
      { message: "the code area's horizontal range" },
    )
    .toBeGreaterThan(0);

  await wheelOverCode(page, WHEEL_DISTANCE, 0);

  await expect
    .poll(() => codeArea(page).evaluate((node) => node.scrollLeft))
    .toBeGreaterThan(0);
  expect(
    await scroller(page).evaluate((node) => node.scrollLeft),
    "the tile's own scroller stays put, so the gutter stays pinned",
  ).toBe(0);
});

test("a vertical wheel over long lines scrolls the tile and leaves the code in place", async ({
  page,
}) => {
  await openLongFile(page);

  await wheelOverCode(page, 0, WHEEL_DISTANCE);

  await expect
    .poll(() => scroller(page).evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  expect(await codeArea(page).evaluate((node) => node.scrollLeft)).toBe(0);
});

test("wrapped long lines leave nothing to scroll sideways", async ({
  page,
}) => {
  await openLongFile(page);

  await page.evaluate(() =>
    window.__workspaceFileHorizontalScrollProbe.setWordWrap(true),
  );

  await expect
    .poll(
      () =>
        codeArea(page).evaluate((node) => node.scrollWidth - node.clientWidth),
      { message: "the code area's horizontal range once lines wrap" },
    )
    .toBe(0);
  expect(
    await scroller(page).evaluate(
      (node) => node.scrollWidth - node.clientWidth,
    ),
    "the tile's horizontal range once lines wrap",
  ).toBe(0);
});

test("large read-only text copies like Diffs, keeps the gutter pinned and hands back the reading position", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openLongFile(page);
  const rows = Array.from({ length: 2000 }, (_, i) =>
    i === 0 ? "wide".repeat(120) : `\t${String(i)} 🙂 עברית 漢字\u0001`,
  );
  const source = rows.join("\r\n");
  await page.evaluate((value) => {
    const probe = window.__workspaceFileHorizontalScrollProbe;
    probe.setContent(value);
    probe.setReadOnly(true);
  }, source);
  const plain = scroller(page).locator("[data-workspace-file-plain-text]");
  const text = plain.locator("[data-plain-text]");
  await expect(text).toBeAttached();
  const numbers = scroller(page).locator('pre[aria-hidden="true"]');
  const left = await numbers.evaluate((g) => g.getBoundingClientRect().left);
  await wheelOverCode(page, WHEEL_DISTANCE, 0);
  await expect
    .poll(() => plain.evaluate((node) => node.scrollLeft))
    .toBeGreaterThan(0);
  expect(await numbers.evaluate((g) => g.getBoundingClientRect().left)).toBe(
    left,
  );
  async function copyBody() {
    await page.evaluate(() => navigator.clipboard.writeText("empty"));
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+c");
    return page.evaluate(() => navigator.clipboard.readText());
  }
  const copy = await copyBody();
  expect(copy).toBe(rows.join("\n"));
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await scroller(page).evaluate((node) => {
    node.scrollTop = 18000;
  });
  await page.evaluate(
    (value) => window.__workspaceFileHorizontalScrollProbe.setContent(value),
    source + "\r\n\r\nnew\r\n",
  );
  await expect(text).toContainText("new");
  expect(await scroller(page).evaluate((node) => node.scrollTop)).toBe(18000);
  expect(await copyBody()).toBe(copy + "\n\nnew\n");
  const horizontal = await plain.evaluate((node) => node.scrollLeft);
  expect(horizontal).toBeGreaterThan(0);
  await page.evaluate((value) => {
    window.getSelection()?.removeAllRanges();
    const probe = window.__workspaceFileHorizontalScrollProbe;
    probe.setContent(value);
    probe.setReadOnly(false);
  }, source);
  await expect(codeArea(page).locator("[data-line]").last()).toHaveAttribute(
    "data-line",
    "2000",
  );
  expect(await scroller(page).evaluate((node) => node.scrollTop)).toBe(18000);
  expect(await codeArea(page).evaluate((node) => node.scrollLeft)).toBe(
    horizontal,
  );
  await codeArea(page).locator('[data-line="905"]').click();
  expect(await copyBody()).toBe(copy);
});
