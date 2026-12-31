import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures.ts";

const LIST = "comm-graph-thread-panel-events";

/** Loads the panel and returns its list, once the newest rows are drawn. */
async function openPanel(page: Page): Promise<Locator> {
  await page.goto(fixture("comm-graph-panel"));
  const list = page.getByTestId(LIST);
  await expect(list.getByTestId(/^comm-graph-detail-row-/)).toHaveCount(100);
  return list;
}

function rowNumbered(list: Locator, id: number): Locator {
  return list.getByTestId(`comm-graph-detail-row-host-a-${String(id)}`);
}

/**
 * Wheels up to just short of where older rows are drawn, then crosses that line
 * and measures a visible row on both sides of the draw. Both readings are taken
 * in one page function, the first before the scroll event and the second once
 * the oldest row of the step has mounted, so the reader's own movement is not
 * counted.
 */
async function readAcrossTheDraw(page: Page, list: Locator) {
  const { scrollTop, height } = await list.evaluate((element) => ({
    scrollTop: element.scrollTop,
    height: element.clientHeight,
  }));
  const pointer = await centreOf(list);
  await page.mouse.move(pointer.x, pointer.y);
  const shortOfTheLine = height * 1.5;
  await wheelsDelivered(
    page,
    [{ deltaX: 0, deltaY: shortOfTheLine - scrollTop }],
    0,
  );
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeLessThanOrEqual(shortOfTheLine + 1);
  await expect(list.getByTestId(/^comm-graph-detail-row-/)).toHaveCount(100);

  return list.evaluate(async (element) => {
    element.scrollTop = element.clientHeight / 2;
    const listTop = element.getBoundingClientRect().top;
    const row = Array.from(element.children).find(
      (child) => child.getBoundingClientRect().top >= listTop,
    );
    if (row === undefined) throw new Error("no row starts inside the list");
    const before = {
      top: row.getBoundingClientRect().top - listTop,
      rowsAbove: Array.from(element.children).indexOf(row),
    };
    await new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        const prepended = element.querySelector(
          '[data-testid="comm-graph-detail-row-host-a-51"]',
        );
        if (prepended === null) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(element, { childList: true });
    });
    return {
      before,
      after: {
        top: row.getBoundingClientRect().top - listTop,
        rowsAbove: Array.from(element.children).indexOf(row),
      },
    };
  });
}

async function expectPlaceKept(page: Page, list: Locator): Promise<void> {
  const { before, after } = await readAcrossTheDraw(page, list);

  // The premise: older rows were added above the row between the readings.
  expect(after.rowsAbove).toBe(before.rowsAbove + 100);
  expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
}

/** Scrolls to the middle of the drawn rows and says where one row stands. */
async function readMidList(list: Locator) {
  return list.evaluate((element) => {
    element.scrollTop = element.scrollHeight / 2;
    const listTop = element.getBoundingClientRect().top;
    const row = Array.from(element.children).find(
      (child) => child.getBoundingClientRect().top >= listTop,
    );
    const testId = row?.getAttribute("data-testid");
    if (row === undefined || testId === null || testId === undefined) {
      throw new Error("no row starts inside the list");
    }
    return { testId, top: row.getBoundingClientRect().top - listTop };
  });
}

/** The rows are changed before the click is over. */
async function press(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name }).click();
}

async function scrollToNewest(list: Locator): Promise<void> {
  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
}

async function expectRowAt(
  list: Locator,
  place: { readonly testId: string; readonly top: number },
): Promise<void> {
  const top = await list.getByTestId(place.testId).evaluate((row) => {
    const parent = row.parentElement;
    if (parent === null) throw new Error("the row is in no list");
    return row.getBoundingClientRect().top - parent.getBoundingClientRect().top;
  });
  expect(Math.abs(top - place.top)).toBeLessThanOrEqual(1);
}

/** The last message is readable before the other texts arrive. */
async function openPendingPanel(
  page: Page,
  anchoring: string,
): Promise<Locator> {
  await page.goto(`${fixture("comm-graph-panel")}?pending`);
  const list = page.getByTestId(LIST);
  await expect(list.getByTestId(/^comm-graph-detail-preview-/)).toHaveCount(1);
  await list.evaluate((element, mode) => {
    element.style.overflowAnchor = mode;
  }, anchoring);
  await nextFrames(page, 2);
  await expect(list).toHaveCSS("overflow-anchor", anchoring);
  await expect(rowNumbered(list, 250)).toBeInViewport({ ratio: 1 });
  return list;
}

test.describe("communication graph message panel", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("opens at the newest row with 100 rows drawn", async ({ page }) => {
    const list = await openPanel(page);

    await expect(
      list.getByTestId("comm-graph-detail-row-host-a-250"),
    ).toBeInViewport();
    await expect(
      list.getByTestId("comm-graph-detail-row-host-a-151"),
    ).not.toBeInViewport();
  });

  test("keeps the reader's place when older rows are drawn", async ({
    page,
  }) => {
    const list = await openPanel(page);

    await expectPlaceKept(page, list);
  });

  test("keeps the reader's place in a browser that does not anchor scrolling", async ({
    page,
  }) => {
    const list = await openPanel(page);
    await list.evaluate((element) => {
      element.style.overflowAnchor = "none";
    });
    await expect(list).toHaveCSS("overflow-anchor", "none");

    await expectPlaceKept(page, list);
  });

  test("leaves the reader mid-list when 101 newer rows arrive at once", async ({
    page,
  }) => {
    const list = await openPanel(page);
    const place = await readMidList(list);

    await press(page, "Add newer rows");

    await expect(list.getByTestId(/^comm-graph-detail-row-/)).toHaveCount(100);
    await expectRowAt(list, place);
    // They are drawn as the reader comes near them.
    await scrollToNewest(list);
    await expect(rowNumbered(list, 350)).toBeAttached();
  });

  test("leaves the reader mid-list when late messages come in below", async ({
    page,
  }) => {
    const list = await openPanel(page);
    const place = await readMidList(list);

    await press(page, "Add late messages");

    await expect(rowNumbered(list, 1_001)).toBeAttached();
    await expect(list.getByTestId(/^comm-graph-detail-row-/)).toHaveCount(100);
    await expectRowAt(list, place);
  });

  test("holds the newest row and its focus as late messages come in above it", async ({
    page,
  }) => {
    const list = await openPanel(page);
    await readMidList(list);
    await scrollToNewest(list);
    const newest = rowNumbered(list, 250);
    await expect(newest).toBeInViewport({ ratio: 1 });
    const agent = newest.getByRole("button").first();
    await agent.focus();

    // Not a click, which would take the focus.
    await page
      .getByRole("button", { name: "Add late messages" })
      .dispatchEvent("click");

    await expect(rowNumbered(list, 2_000)).toBeAttached();
    await expect(newest).toBeInViewport({ ratio: 1 });
    await expect(agent).toBeFocused();
  });

  test("stays at the newest row, or at the reader's, as the texts come in", async ({
    page,
  }) => {
    const list = await openPanel(page);
    await press(page, "Texts");
    await expect(list.getByTestId(/^comm-graph-detail-preview-/)).toHaveCount(
      0,
    );
    await scrollToNewest(list);

    await press(page, "Texts");
    await expect(list.getByTestId(/^comm-graph-detail-preview-/)).toHaveCount(
      100,
    );
    await expect(rowNumbered(list, 250)).toBeInViewport({ ratio: 1 });

    await press(page, "Texts");
    const place = await readMidList(list);
    await press(page, "Texts");
    await expectRowAt(list, place);
  });

  test("keeps the newest row in view when narrowing adds a toggle and wraps the heading", async ({
    page,
  }) => {
    await page.goto(`${fixture("comm-graph-panel")}?pending=toggle`);
    const list = page.getByTestId(LIST);
    const newest = rowNumbered(list, 250);
    const toggle = newest.getByRole("button", { name: "Expand message" });
    const preview = newest.getByTestId(/^comm-graph-detail-preview-/);
    await expect(preview).toBeVisible();
    await list.evaluate((element) => {
      const panel = element.parentElement;
      if (panel === null) throw new Error("no message panel");
      panel.style.width = "520px";
    });
    await nextFrames(page, 2);
    await expect(toggle).toHaveCount(0);
    await scrollToNewest(list);
    await expect(newest).toBeInViewport({ ratio: 1 });
    const before = await preview.evaluate((text) => ({
      height: text.clientHeight,
      lines:
        text.scrollHeight /
        Number.parseFloat(getComputedStyle(text).lineHeight),
    }));
    expect(before.lines).toBeCloseTo(2, 1);

    const height = await newest.evaluate((row) => {
      const scroller = row.parentElement;
      const panel = scroller?.parentElement;
      const sender = row.querySelector<HTMLElement>('[data-testid$="-sender"]');
      const receiver = row.querySelector<HTMLElement>(
        '[data-testid$="-receiver"]',
      );
      if (!scroller || !panel || !sender || !receiver)
        throw new Error("no message heading");
      scroller.style.overflowAnchor = "none";
      panel.style.width = "280px";
      // Fit both names until the toggle takes its share. The threshold
      // depends on the browser font and the local time format.
      const spacing = (pixels: number) => {
        sender.style.letterSpacing = `${String(pixels)}px`;
        receiver.style.letterSpacing = sender.style.letterSpacing;
      };
      for (let pixels = 1; pixels <= 16; pixels++) {
        spacing(pixels);
        if (
          receiver.getBoundingClientRect().top >
          sender.getBoundingClientRect().top + 1
        ) {
          spacing(pixels - 1);
          return row.clientHeight;
        }
      }
      throw new Error("the names never wrapped");
    });
    await expect(toggle).toBeVisible();
    await nextFrames(page, 2);
    expect(await preview.evaluate((text) => text.clientHeight)).toBe(
      before.height,
    );
    expect(await preview.evaluate((text) => text.scrollHeight)).toBeGreaterThan(
      before.height,
    );
    const sender = newest.getByTestId(/-sender$/);
    const receiver = newest.getByTestId(/-receiver$/);
    const top = (element: Element) => element.getBoundingClientRect().top;
    expect(await receiver.evaluate(top)).toBeGreaterThan(
      (await sender.evaluate(top)) + 1,
    );
    expect(await newest.evaluate((row) => row.clientHeight)).toBeGreaterThan(
      height,
    );
    await expect(newest).toBeInViewport({ ratio: 1 });
  });

  for (const mode of ["auto", "none"]) {
    test(`keeps the newest message visible as it wraps (overflow-anchor: ${mode})`, async ({
      page,
    }) => {
      const list = await openPendingPanel(page, mode);
      const newest = rowNumbered(list, 250);
      const preview = newest.getByTestId(/^comm-graph-detail-preview-/);
      const previewHeight = () => preview.evaluate((text) => text.clientHeight);
      const before = await previewHeight();
      await list.evaluate((element) => {
        const panel = element.parentElement;
        if (panel === null) throw new Error("no message panel");
        panel.style.height = `${String(panel.clientHeight - 20)}px`;
        panel.style.width = "280px";
      });

      await nextFrames(page, 2);
      expect(await previewHeight()).toBeGreaterThan(before);
      await expect(newest).toBeInViewport({ ratio: 1 });
      await press(page, "Texts");
      await expect(list.getByTestId(/^comm-graph-detail-preview-/)).toHaveCount(
        100,
      );
      await nextFrames(page, 2);
      await expect(newest).toBeInViewport({ ratio: 1 });
    });

    test(`keeps an older message when text beats the scroll event (overflow-anchor: ${mode})`, async ({
      page,
    }) => {
      const list = await openPendingPanel(page, mode);
      const place = await page
        .getByRole("button", { name: "Texts" })
        .evaluate((button) => {
          if (!(button instanceof HTMLButtonElement))
            throw new Error("no Texts button");
          const testId = "comm-graph-detail-row-host-a-200";
          const row = document.querySelector(`[data-testid="${testId}"]`);
          const element = row?.parentElement;
          const panel = element?.parentElement;
          if (row === null || !element || !panel)
            throw new Error("no message panel");
          const top = () =>
            row.getBoundingClientRect().top -
            element.getBoundingClientRect().top;
          element.scrollTop += top();
          const before = top();
          button.click();
          panel.style.height = `${String(panel.clientHeight - 20)}px`;
          return { testId, top: before };
        });

      await expect(list.getByTestId(/^comm-graph-detail-preview-/)).toHaveCount(
        100,
      );
      await nextFrames(page, 2);
      await expectRowAt(list, place);
    });
  }

  test("leaves the reader mid-list when the oldest rows are dropped", async ({
    page,
  }) => {
    const list = await openPanel(page);
    // Without the browser's own anchoring, as at the top of a list.
    await list.evaluate((element) => {
      element.style.overflowAnchor = "none";
    });
    const place = await readMidList(list);

    await press(page, "Drop the oldest rows");
    await expect(rowNumbered(list, 170)).toHaveCount(0);
    await expect(rowNumbered(list, 171)).toBeAttached();

    await expectRowAt(list, place);
  });

  test.describe("too low for a header", () => {
    // Under the 8.75rem where the title stands in the list, above the rows.
    test.use({ viewport: { width: 1280, height: 130 } });

    test("keeps the row under the title where it was as older rows are drawn", async ({
      page,
    }) => {
      const list = await openPanel(page);
      await list.evaluate((element) => {
        element.style.overflowAnchor = "none";
      });
      const title = list.locator("[data-comm-graph-list-note]");
      await expect(title).toHaveCount(1);

      const { before, after } = await rowNumbered(list, 151).evaluate(
        async (row) => {
          const element = row.parentElement;
          if (element === null) throw new Error("the row is in no list");
          const read = () => ({
            top:
              row.getBoundingClientRect().top -
              element.getBoundingClientRect().top,
            rowsBefore: Array.from(element.children).indexOf(row),
          });
          element.scrollTop = 0;
          // The scroll event, which draws, comes after this reading.
          const first = read();
          await new Promise<void>((resolve) => {
            const observer = new MutationObserver(() => {
              const older = element.querySelector(
                '[data-testid="comm-graph-detail-row-host-a-51"]',
              );
              if (older === null) return;
              observer.disconnect();
              resolve();
            });
            observer.observe(element, { childList: true });
          });
          return { before: first, after: read() };
        },
      );

      // The premise: the title stood above the row, then the older rows did too.
      expect(before.rowsBefore).toBe(1);
      expect(before.top).toBeGreaterThan(0);
      expect(after.rowsBefore).toBe(101);
      expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
    });
  });
});
