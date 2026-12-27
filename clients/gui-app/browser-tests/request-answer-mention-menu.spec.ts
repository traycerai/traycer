import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

/**
 * The `@` menu of a question card's typed answer, where a real browser decides:
 * the order of focus events across the portalled menu and its filter popover,
 * a popover's exit animation, and scrolling.
 */

const editorOf = (page: Page) => page.getByRole("textbox", { name: "Answer" });
const menuOf = (page: Page) => page.locator('[data-slot="composer-menu"]');
const filterOf = (page: Page) => page.getByRole("button", { name: /^Filter/ });
const refreshOf = (page: Page) =>
  page.getByRole("button", { name: "Refresh pull requests" });

/** Types `@` into the answer and opens the menu's Pull Requests step. */
async function openPullRequests(page: Page): Promise<void> {
  await page.goto(fixture("request-answer-mention-menu"));
  await expect(editorOf(page)).toBeFocused();
  await page.keyboard.type("@");
  // The last root row to arrive; it shifts the rows below it.
  await expect(page.getByRole("option", { name: /^Hosts/ })).toBeVisible();
  await page.getByRole("option", { name: /^Pull requests/i }).click();
  await expect(page.getByRole("option", { name: /Open change/ })).toBeVisible();
  await expect(refreshOf(page)).toBeEnabled();
}

async function expectClosedByOutsideClick(page: Page): Promise<void> {
  await expect(editorOf(page)).toBeFocused();
  await expect(menuOf(page)).toBeVisible();
  await page.getByRole("button", { name: "Outside" }).click();
  await expect(menuOf(page)).toHaveCount(0);
}

test("Tab moves through the menu's controls and the filter's groups", async ({
  page,
}) => {
  await openPullRequests(page);

  await page.keyboard.press("Shift+Tab");
  await expect(filterOf(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(refreshOf(page)).toBeFocused();
  await expect(menuOf(page)).toBeVisible();

  await filterOf(page).click();
  await expect(page.getByRole("radio", { name: "Open" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio", { name: "Everyone" })).toBeFocused();
  await expect(menuOf(page)).toBeVisible();
});

test("a filter clicked in the popover applies and keeps focus there", async ({
  page,
}) => {
  await openPullRequests(page);
  await filterOf(page).click();

  await page.getByText("Merged", { exact: true }).click();

  await expect(
    page.getByRole("option", { name: /Merged change/ }),
  ).toBeVisible();
  await expect(page.getByRole("radio", { name: "Merged" })).toBeChecked();
  await expect(editorOf(page)).not.toBeFocused();
});

test("text, space, and backspace typed while the filter closes reach the answer", async ({
  page,
}) => {
  await openPullRequests(page);
  await filterOf(page).click();
  await expect(page.getByRole("radio", { name: "Open" })).toBeFocused();

  await page.keyboard.type("a b", { delay: 25 });

  await expect(editorOf(page)).toHaveText("@a b");
  await expect(editorOf(page)).toBeFocused();
  await expect(menuOf(page)).toBeVisible();

  await filterOf(page).click();
  await expect(page.getByRole("radio", { name: "Open" })).toBeFocused();

  await page.keyboard.press("a");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("b");

  await expect(editorOf(page)).toHaveText("@a bb");
  await expect(editorOf(page)).toBeFocused();
  await expect(menuOf(page)).toBeVisible();
});

test("Refresh clicked with the filter open leaves focus in the answer", async ({
  page,
}) => {
  await openPullRequests(page);
  await filterOf(page).click();
  await expect(page.getByRole("radio", { name: "Open" })).toBeFocused();

  await refreshOf(page).click();

  await expect(page.getByRole("radio")).toHaveCount(0);
  await expectClosedByOutsideClick(page);
});

test("Back clicked after Shift+Tab leaves focus in the answer", async ({
  page,
}) => {
  await openPullRequests(page);
  await page.keyboard.press("Shift+Tab");
  await expect(filterOf(page)).toBeFocused();

  await page.getByRole("option", { name: /^Back/ }).click();

  await expect(filterOf(page)).toHaveCount(0);
  await expectClosedByOutsideClick(page);
});

test("Escape on the menu's controls closes it and returns to the answer", async ({
  page,
}) => {
  await openPullRequests(page);
  await page.keyboard.press("Shift+Tab");
  await expect(filterOf(page)).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(menuOf(page)).toHaveCount(0);
  await expect(editorOf(page)).toBeFocused();
});

/** Types `@` on the first line of an answer taller than its three lines. */
async function openOnFirstLine(page: Page): Promise<void> {
  await page.goto(`${fixture("request-answer-mention-menu")}?lines=8`);
  await expect(editorOf(page)).toBeFocused();
  await editorOf(page).locator("p").first().click();
  await page.keyboard.type("@");
  await expect(page.getByRole("option", { name: /^Hosts/ })).toBeVisible();
}

/** Where the `@` is, and how far above it the menu ends. Read together. */
function placeOf(page: Page): Promise<{ mark: number; gap: number }> {
  return page.evaluate(() => {
    const mark = document.querySelector("[data-decoration-id]");
    const menu = document.querySelector('[data-slot="composer-menu"]');
    if (mark === null || menu === null) return { mark: NaN, gap: NaN };
    const top = mark.getBoundingClientRect().top;
    return { mark: top, gap: top - menu.getBoundingClientRect().bottom };
  });
}

for (const scrolled of [
  { name: "the answer's own lines", target: editorOf },
  {
    name: "the transcript around the answer",
    target: (page: Page) => page.getByTestId("scroller"),
  },
]) {
  test(`scrolling ${scrolled.name} moves the menu, then closes it`, async ({
    page,
  }) => {
    await openOnFirstLine(page);
    const target = scrolled.target(page);
    // Placed: it ends just above the `@`. It passes through other places while
    // its rows arrive.
    await expect
      .poll(async () => {
        const { gap } = await placeOf(page);
        return gap >= 0 && gap < 20;
      })
      .toBe(true);
    const before = await placeOf(page);

    await target.evaluate((element) => {
      element.scrollTop += 6;
    });
    await expect
      .poll(async () => (await placeOf(page)).mark)
      .toBeCloseTo(before.mark - 6, 0);
    await expect
      .poll(async () => (await placeOf(page)).gap)
      .toBeCloseTo(before.gap, 0);

    await target.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(menuOf(page)).toHaveCount(0);
  });
}

test("scrolling a wrapped query's caret out of the answer closes the menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 790 });
  await page.goto(`${fixture("request-answer-mention-menu")}?lines=8`);
  await expect(editorOf(page)).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("@");
  await expect(page.getByRole("option", { name: /^Hosts/ })).toBeVisible();
  await page.getByRole("option", { name: /^Pull requests/i }).click();
  await expect(page.getByRole("option", { name: /Open change/ })).toBeVisible();
  await page.keyboard.type("fix support for chat title editing and menu focus");
  await expect(menuOf(page)).toBeVisible();

  // Wheel up just far enough that the caret's last wrapped line leaves the
  // 3-line box while the query's first line still sits inside it.
  await editorOf(page).evaluate((element) => {
    element.scrollTop = Math.max(0, element.scrollTop - 30);
  });
  await expect(menuOf(page)).toHaveCount(0);
});
