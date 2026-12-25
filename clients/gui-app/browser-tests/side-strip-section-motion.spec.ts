import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// How the desktop task list scrolls over twenty tasks, in real Chrome. Which
// task is in each section, and what is announced, is in
// `side-tab-strip.test.tsx`.

test.use({ viewport: { width: 900, height: 900 } });

const DESKTOP_LIST = `${fixture("side-tab-strip")}?edge=left&scene=sections&tasks=20`;
const SCROLLER = "header-tab-strip-scroll";

const row = (page: Page, id: string): Locator =>
  page.getByTestId(`tab-epic-fixture-${id}`);

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

test.describe("the desktop task list over a list that overflows", () => {
  test.use({ viewport: { width: 900, height: 700 } });

  test("brings an activated row wholly into view from above and from below", async ({
    page,
  }) => {
    await page.goto(DESKTOP_LIST);
    await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
    await nextFrames(page, 4);
    const scroller = page.getByTestId(SCROLLER);
    const list = await boxOf(scroller);
    const scrollTo = async (top: number): Promise<void> => {
      await scroller.evaluate((node, to) => {
        node.scrollTop = to;
      }, top);
      await nextFrames(page, 3);
    };
    const inView = async (id: string): Promise<boolean> => {
      const box = await boxOf(row(page, id));
      return (
        box.y >= list.y - 0.5 &&
        box.y + box.height <= list.y + list.height + 0.5
      );
    };
    // The list has to overflow for either reveal to mean anything.
    expect(
      await scroller.evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeGreaterThan(100);

    // A task scrolled out above.
    await scrollTo(100_000);
    expect(await inView("staging")).toBe(false);
    await page.evaluate(
      'window.__sideTabStripProbe.activate("fixture-staging")',
    );
    await expect.poll(() => inView("staging")).toBe(true);

    // A task scrolled out below.
    await scrollTo(0);
    expect(await inView("checkout")).toBe(false);
    await page.evaluate(
      'window.__sideTabStripProbe.activate("fixture-checkout")',
    );
    await expect.poll(() => inView("checkout")).toBe(true);
  });
});
