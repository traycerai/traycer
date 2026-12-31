import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// The list sorts its row elements into the data's order 500 ms after the last
// position update. Chrome scrolls an element that holds the focus into view
// when `moveBefore` moves it, and any other move takes the focus from it. So a
// reader who had opened a card and scrolled on was taken back to it. The
// fixture is `src/__tests__/browser/legend-list-focused-row.tsx`.

declare global {
  interface Window {
    __moveRow?: (id: string, index: number) => void;
  }
}

const FOCUSED_ROW = "15";
const SORTED = "0 1 2 3 4 5 6 7 8 9 10 11 15 12 13 14 16 17 18 19".split(" ");

function rowOrder(page: Page): Promise<(string | undefined)[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-row]"),
      (row) => row.dataset.row,
    ),
  );
}

for (const { runtime, hasMoveBefore } of [
  { runtime: "with moveBefore", hasMoveBefore: true },
  { runtime: "without moveBefore", hasMoveBefore: false },
]) {
  test(`${runtime}, sorting the rows moves neither the view nor the focus from a row out of view`, async ({
    page,
  }) => {
    if (!hasMoveBefore) {
      await page.addInitScript(() => {
        Reflect.deleteProperty(Element.prototype, "moveBefore");
      });
    }
    await page.goto(fixture("legend-list-focused-row"));
    await expect.poll(async () => (await rowOrder(page)).length).toBe(20);
    expect(
      await page.evaluate(() => "moveBefore" in Element.prototype),
      "the runtime this case is about",
    ).toBe(hasMoveBefore);

    const button = page.getByRole("button", { name: `Row ${FOCUSED_ROW}` });
    await button.evaluate((node, row) => {
      node.focus({ preventScroll: true });
      window.__moveRow?.(row, 12);
    }, FOCUSED_ROW);
    await expect.poll(() => rowOrder(page)).toEqual(SORTED);

    await expect(button).toBeFocused();
    expect(
      await page.getByTestId("list").evaluate((node) => node.scrollTop),
    ).toBe(0);
  });
}
