import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The desktop task list's rows in real Chrome: the claims only real layout
// answers. Which task is in which category and the rows' marks are in
// `side-tab-strip.test.tsx`; here the rows' real height, where a title starts
// and that hovering does not move it, the close taking the mark's cell on
// hover, and what gives way first at the narrowest width. The strip's foot
// while signing in is measured here too.

test.use({ viewport: { width: 900, height: 900 } });

const STRIP = `${fixture("side-tab-strip")}?edge=left&scene=sections`;

async function openStrip(page: Page): Promise<void> {
  await page.goto(STRIP);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

const row = (page: Page, id: string): Locator =>
  page.getByTestId(`tab-epic-fixture-${id}`);

const closeWrapper = (page: Page, id: string): Locator =>
  row(page, id).getByTestId(`tab-close-epic-fixture-${id}`).locator("..");

const ROW_IDS = [
  "staging",
  "onboarding",
  "release",
  "migration",
  "gui",
  "cookie",
  "host",
  "layout",
  "launch",
  "react",
] as const;

/** The row's shell, around its tab element. */
const shell = (page: Page, id: string): Locator =>
  page.locator(`[data-task-list-row="fixture-${id}"]`);

/** The row's name, the tab element's first line of text. */
const title = (page: Page, id: string): Locator =>
  row(page, id).locator(":scope > span").first();

/** The row's trailing cell's mark: what the close takes the place of on hover. */
const mark = (page: Page, id: string): Locator =>
  closeWrapper(page, id).locator("xpath=preceding-sibling::span[1]");

test("draws every task row as one 32px line", async ({ page }) => {
  await openStrip(page);

  for (const id of ROW_IDS) {
    expect((await boxOf(shell(page, id))).height, id).toBe(32);
  }
});

test("starts every title on the row's padding, and does not move it on hover", async ({
  page,
}) => {
  await openStrip(page);

  for (const id of ["staging", "cookie", "react"]) {
    const target = row(page, id);
    const rowBox = await boxOf(target);
    const atRest = await boxOf(title(page, id));
    expect(atRest.x - rowBox.x).toBeCloseTo(8, 0);

    await target.hover();
    await nextFrames(page, 2);

    expect((await boxOf(title(page, id))).x).toBeCloseTo(atRest.x, 1);
  }
});

test("has a row's mark give its cell to the close on hover, and the title does not move", async ({
  page,
}) => {
  await openStrip(page);
  const staging = row(page, "staging");
  const close = closeWrapper(page, "staging");
  await expect(mark(page, "staging")).toHaveCSS("opacity", "1");
  await expect(close).toHaveCSS("opacity", "0");
  const titleAtRest = await boxOf(title(page, "staging"));
  const markBox = await boxOf(mark(page, "staging"));

  await staging.hover();

  await expect(close).toHaveCSS("opacity", "1");
  await expect(mark(page, "staging")).toHaveCSS("opacity", "0");
  const closeBox = await boxOf(
    staging.getByTestId("tab-close-epic-fixture-staging"),
  );
  // One cell: the close ends where the mark ended.
  expect(closeBox.x + closeBox.width).toBeCloseTo(markBox.x + markBox.width, 0);
  const titleHovered = await boxOf(title(page, "staging"));
  expect(titleHovered.x).toBeCloseTo(titleAtRest.x, 1);
  expect(titleHovered.width).toBeCloseTo(titleAtRest.width, 1);
});

test("cuts every title short before its trailing cell at 192px, the close inside the row", async ({
  page,
}) => {
  await openStrip(page);
  await page.evaluate("window.__sideTabStripProbe.setWidth(192)");
  await nextFrames(page, 3);

  for (const id of ROW_IDS) {
    const titleBox = await boxOf(title(page, id));
    const cellBox = await boxOf(closeWrapper(page, id).locator(".."));
    expect(titleBox.x + titleBox.width, id).toBeLessThanOrEqual(
      cellBox.x + 0.5,
    );
  }
  // The longest title's words, set on one line in its font, are wider than
  // its box here, so what keeps them out of the trailing cell is the title's
  // own clip: one line, cut at the box's edge.
  const clipped = await title(page, "staging").evaluate((node) => {
    const style = getComputedStyle(node);
    const words = document.createElement("span");
    words.textContent = node.textContent;
    words.style.position = "absolute";
    words.style.visibility = "hidden";
    words.style.whiteSpace = "nowrap";
    words.style.font = style.font;
    words.style.letterSpacing = style.letterSpacing;
    document.body.append(words);
    const wordsWidth = words.getBoundingClientRect().width;
    words.remove();
    const box = node.getBoundingClientRect();
    return {
      wordsWidth,
      boxWidth: box.width,
      height: box.height,
      lineHeight: parseFloat(style.lineHeight),
      overflowX: style.overflowX,
      whiteSpace: style.whiteSpace,
    };
  });
  expect(
    clipped.wordsWidth,
    "the title's words are wider than its box at 192px",
  ).toBeGreaterThan(clipped.boxWidth);
  expect(["hidden", "clip"], "the title clips what overflows it").toContain(
    clipped.overflowX,
  );
  expect(clipped.whiteSpace, "the title stays on one line").toBe("nowrap");
  expect(clipped.height, "the title is one line tall").toBeCloseTo(
    clipped.lineHeight,
    0,
  );
  const staging = row(page, "staging");
  const rowBox = await boxOf(shell(page, "staging"));
  await staging.hover();
  await nextFrames(page, 2);
  const closeBox = await boxOf(
    staging.getByTestId("tab-close-epic-fixture-staging"),
  );
  expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(
    rowBox.x + rowBox.width,
  );
});

test("signing in, keeps the device code's wait and its expiry apart in the strip's foot", async ({
  page,
}) => {
  await openStrip(page);
  await page.getByRole("button", { name: "Sign in" }).click();
  const waiting = await boxOf(page.getByText("Waiting for approval"));
  const expiry = await boxOf(page.getByText(/^Expires in/));

  const beside = waiting.x + waiting.width <= expiry.x;
  const below = waiting.y + waiting.height <= expiry.y;
  expect(beside || below).toBe(true);
});

test("signing in at 192px, starts the wrapped wait and expiry lines in one column, icons and words", async ({
  page,
}) => {
  await openStrip(page);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.evaluate("window.__sideTabStripProbe.setWidth(192)");
  await nextFrames(page, 3);
  const progress = page.getByTestId("signin-device-progress");
  const spinner = await boxOf(page.getByTestId("signin-device-spinner"));
  const clock = await boxOf(progress.locator("svg.lucide-clock"));
  const waiting = await boxOf(progress.getByText("Waiting for approval"));
  const expiry = await boxOf(progress.getByText(/^Expires in/));

  expect(waiting.y + waiting.height).toBeLessThanOrEqual(expiry.y);
  expect(spinner.x).toBe(clock.x);
  expect(waiting.x).toBe(expiry.x);
});

test("signing in at 192px, keeps the device code on one line, clear of its copy button", async ({
  page,
}) => {
  await openStrip(page);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.evaluate("window.__sideTabStripProbe.setWidth(192)");
  await nextFrames(page, 3);
  const code = page.getByTestId("signin-device-code");
  const copy = await boxOf(
    page.getByRole("button", { name: "Copy device code" }),
  );
  const text = await code.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    return { lines: range.getClientRects().length, right: box.right };
  });

  expect(await code.textContent()).toBe("ABCDE-FGHIJ");
  expect(text.lines).toBe(1);
  expect(text.right).toBeLessThanOrEqual(copy.x);
});

test("signing in, pads the code panel's foot as much as its head", async ({
  page,
}) => {
  await openStrip(page);
  await page.getByRole("button", { name: "Sign in" }).click();
  const panel = page.getByTestId("signin-device-fallback-content");
  const box = await boxOf(panel);
  const border = await panel.evaluate((node) =>
    parseFloat(getComputedStyle(node).borderTopWidth),
  );
  // From the first label's top, and from the last field's own box: anything
  // the field holds room for under it is space at the foot.
  const label = await boxOf(panel.getByText("Device code"));
  const field = await boxOf(
    page.getByTestId("signin-device-url").locator(".."),
  );

  expect(box.y + box.height - (field.y + field.height)).toBe(
    label.y - box.y - border,
  );
});

test("keeps the desktop collapsed rail sectioned", async ({ page }) => {
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left&scene=sections&rail=1`,
  );
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);
  await expect(
    page.getByTestId("side-strip-rail-section-separator"),
  ).toHaveCount(4);
});

test("the desktop list draws a Tabs line with a + that starts a task, and no empty card", async ({
  page,
}) => {
  await page.goto(`${fixture("side-tab-strip")}?edge=left`);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);
  await expect(page.getByText("No factories yet.")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "What is a factory?" }),
  ).toHaveCount(0);
  await expect(page.getByTestId("task-list-header")).toContainText("Tabs");
  await expect(page.getByRole("button", { name: "New task" })).toBeVisible();
});

test("bolds task names with unread replies in the desktop list", async ({
  page,
}) => {
  await openStrip(page);
  const title = (name: string) => page.getByText(name, { exact: true });
  await expect(title("Release checklist")).toHaveCSS("font-weight", "700");
  for (const name of [
    "Migration dry run",
    "Onboarding copy",
    "Host watcher fix",
  ]) {
    await expect(title(name)).toHaveCSS("font-weight", "400");
  }
});
