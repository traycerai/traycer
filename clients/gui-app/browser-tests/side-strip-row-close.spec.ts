import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// The task list row's trailing edge in real Chrome: what jsdom cannot decide
// is what hovering and keyboard focus DO to the layout and the paint. The
// status priority and the structure (which cell holds what) are in
// `side-tab-strip.test.tsx`; here the claims are the ones only a browser
// answers - the title starts on the row's padding and does not move when the
// close appears, the row's mark gives way to the close in the one trailing
// cell, keyboard focus shows the close at once, and a click on the close
// closes the task without activating it.

test.use({ viewport: { width: 900, height: 700 } });

const STRIP = `${fixture("side-tab-strip")}?edge=left`;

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

/** A task's tab element in the task list. */
const row = (page: Page, id: string): Locator =>
  page.getByTestId(`tab-epic-fixture-${id}`);

/** The wrapper that fades the close in and out (the button is fully opaque itself). */
const closeWrapper = (page: Page, id: string): Locator =>
  row(page, id).getByTestId(`tab-close-epic-fixture-${id}`).locator("..");

test("an idle row's title starts on the row's padding and does not move when the close appears", async ({
  page,
}) => {
  await openStrip(page);
  const zeta = row(page, "zeta");
  const title = zeta.getByText("Zeta spike", { exact: true });
  const close = closeWrapper(page, "zeta");
  const rowBox = await boxOf(zeta);
  const before = await boxOf(title);
  expect(before.x - rowBox.x).toBeCloseTo(8, 0);
  await expect(close).toHaveCSS("opacity", "0");

  await zeta.hover();

  await expect(close).toHaveCSS("opacity", "1");
  const after = await boxOf(title);
  expect(after.x).toBeCloseTo(before.x, 1);
  expect(after.width).toBeCloseTo(before.width, 1);
});

test("a row's mark gives way to the close in the same trailing cell, both fading, and the title does not move", async ({
  page,
}) => {
  await openStrip(page);
  const delta = row(page, "delta");
  const chip = delta.getByTestId("side-tab-failed-chip");
  const close = closeWrapper(page, "delta");
  const markCell = close.locator("xpath=preceding-sibling::*[1]");
  const title = delta.getByText("Delta migration", { exact: true });
  await expect(chip).toBeVisible();
  await expect(markCell).toHaveCSS("opacity", "1");
  await expect(close).toHaveCSS("opacity", "0");
  const titleAtRest = await boxOf(title);
  const list = page.getByRole("tablist", { name: "Open tabs" });
  expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  await delta.hover();

  await expect(close).toHaveCSS("opacity", "1");
  await expect(markCell).toHaveCSS("opacity", "0");
  await expect(markCell).toHaveCSS("transition-duration", "0.1s");
  await expect(close).toHaveCSS("transition-duration", "0.1s");
  // One cell: the close ends where the mark ends.
  const markBox = await boxOf(markCell);
  const closeBox = await boxOf(
    delta.getByTestId("tab-close-epic-fixture-delta"),
  );
  expect(closeBox.x + closeBox.width).toBeCloseTo(markBox.x + markBox.width, 0);
  const titleHovered = await boxOf(title);
  expect(titleHovered.x).toBeCloseTo(titleAtRest.x, 1);
  expect(titleHovered.width).toBeCloseTo(titleAtRest.width, 1);
});

test("keyboard focus reveals the close at once, with no fade", async ({
  page,
}) => {
  await openStrip(page);
  const zeta = row(page, "zeta");
  for (let tabs = 0; tabs < 60; tabs += 1) {
    await page.keyboard.press("Tab");
    if (await zeta.evaluate((node) => node === document.activeElement)) break;
  }
  await expect(zeta).toBeFocused();

  // One frame after the focus lands, read once: a 100ms fade would still be
  // well short of 1.
  await nextFrames(page, 1);
  expect(
    await closeWrapper(page, "zeta").evaluate(
      (node) => getComputedStyle(node).opacity,
    ),
  ).toBe("1");
});

test("a click on a hovered row's close closes the task and does not activate it", async ({
  page,
}) => {
  await openStrip(page);
  const zeta = row(page, "zeta");
  const close = zeta.getByTestId("tab-close-epic-fixture-zeta");
  await expect(zeta).toHaveAttribute("aria-selected", "false");
  // Not zeta's neighbour, the seeded active tab: closing an active zeta lands
  // there anyway, so it could not tell a close that activated its row first.
  await page.evaluate('window.__sideTabStripProbe.activate("fixture-alpha")');
  const alpha = row(page, "alpha");
  await expect(alpha).toHaveAttribute("aria-selected", "true");

  await zeta.hover();
  await expect(closeWrapper(page, "zeta")).toHaveCSS("opacity", "1");
  // The faded mark shares the close's cell; its fade must be done so the
  // centre below is the one the person sees. Only that cell's: a working
  // row elsewhere animates for as long as it works.
  await expect
    .poll(() =>
      closeWrapper(page, "zeta").evaluate(
        (node) =>
          node.getAnimations().length +
          (node.previousElementSibling?.getAnimations().length ?? 0),
      ),
    )
    .toBe(0);
  const { x, y } = await centreOf(close);
  expect(
    await close.evaluate(
      (node, point) =>
        node.contains(document.elementFromPoint(point.x, point.y)),
      { x, y },
    ),
    "the hit target at the close's centre must be the close",
  ).toBe(true);

  await page.mouse.click(x, y);

  await expect(zeta, "the click must close the tab").toHaveCount(0);
  expect(
    await page.evaluate("window.__sideTabStripProbe.items().flat()"),
  ).not.toContain("epic:fixture-zeta");
  await expect(
    alpha,
    "the tab active before the click must still be the active one",
  ).toHaveAttribute("aria-selected", "true");
});
