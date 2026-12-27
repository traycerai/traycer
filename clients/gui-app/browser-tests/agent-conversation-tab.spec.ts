import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __pairPageLoadOlder?: () => void;
    __pairPageReleaseOlder?: () => void;
    __pairPageSelect?: (selected: boolean) => void;
    __pairPageRequests?: ReadonlyArray<{
      readonly capturedAt: number;
      readonly eventId: string;
    } | null>;
  }
}

test.describe("read-only agent conversation tab paging", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  // The reader is mid-list here. A reader exactly at the top still sees the
  // first bubble move when the arriving page ends on its day: the day divider
  // sits inside that bubble's row, and the list keeps the row's top in place.
  // That is the shared list's position keeping, not this tab's.
  test("keeps a message bubble anchored through the real older-page read", async ({
    page,
  }) => {
    const initialScrollTop = 200;
    const anchorText = "Pair browser row 58";
    await page.goto(`${fixture("agent-conversation-tab")}?pair`);
    await expect(page.getByTestId("pair-fixture-row-count")).toHaveText(
      "50 rows",
    );
    const scroller = page.getByTestId("chat-messages-scroll");
    await scroller.evaluate((element, top) => {
      element.scrollTop = top;
    }, initialScrollTop);
    const anchor = page
      .getByText(anchorText, { exact: true })
      .locator("xpath=ancestor::*[@data-courier-bubble][1]");
    await expect(anchor).toBeVisible();
    const initialBox = await anchor.boundingBox();
    if (initialBox === null)
      throw new Error("visible anchor has no browser box");

    await page.evaluate(() => window.__pairPageLoadOlder?.());
    await expect
      .poll(() => page.evaluate(() => window.__pairPageRequests?.length))
      .toBe(2);
    expect(
      await page.evaluate(() => window.__pairPageRequests?.[1] ?? null),
    ).toEqual({
      capturedAt: expect.any(Number),
      eventId: "018f2e34-1234-7abc-8def-000000000051",
    });
    await expect(page.getByTestId("agent-conversation-older")).toBeVisible();
    await nextFrames(page, 2);
    const loadingBox = await anchor.boundingBox();
    if (loadingBox === null)
      throw new Error("anchor moved outside the viewport while loading");
    const loadingDelta = Math.abs(loadingBox.y - initialBox.y);
    expect(loadingDelta).toBeLessThanOrEqual(2);

    await page.evaluate(() => window.__pairPageReleaseOlder?.());
    await expect(page.getByTestId("pair-fixture-row-count")).toHaveText(
      "100 rows",
    );
    await expect(page.getByTestId("agent-conversation-older")).toHaveCount(0);
    await nextFrames(page, 2);
    const settledBox = await anchor.boundingBox();
    if (settledBox === null)
      throw new Error("anchor moved outside the viewport after loading");
    const settledDelta = Math.abs(settledBox.y - initialBox.y);
    expect(settledDelta).toBeLessThanOrEqual(2);
  });

  // The arriving page ends on the first bubble's day, so its row loses the day
  // divider while the tab is `display:none` and no list can keep its place.
  test("keeps the text still when older messages arrive behind another tab", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?pair`);
    const rowCount = page.getByTestId("pair-fixture-row-count");
    await expect(rowCount).toHaveText("50 rows");
    const scroller = page.getByTestId("chat-messages-scroll");
    await scroller.evaluate((element) => {
      element.scrollTop = 12;
    });
    const text = page.getByText("Pair browser row 51", { exact: true });
    await nextFrames(page, 2);
    const left = await text.boundingBox();
    if (left === null) throw new Error("the first message is not in view");

    await page.evaluate(() => window.__pairPageLoadOlder?.());
    await expect(page.getByTestId("agent-conversation-older")).toBeVisible();
    await page.evaluate(() => window.__pairPageSelect?.(false));
    await expect(scroller).toBeHidden();
    await page.evaluate(() => window.__pairPageReleaseOlder?.());
    await expect(rowCount).toHaveText("100 rows");
    await page.evaluate(() => window.__pairPageSelect?.(true));
    await expect(scroller).toBeVisible();
    await nextFrames(page, 10);

    const returned = await text.boundingBox();
    if (returned === null) throw new Error("the first message left the view");
    expect(Math.abs(returned.y - left.y)).toBeLessThanOrEqual(2);
  });
});
