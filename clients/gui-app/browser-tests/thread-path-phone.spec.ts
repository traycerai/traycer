import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __threadPathPhoneProbe?: {
      readonly ready: true;
      readonly frontTileId: () => string | null;
      readonly tileCount: (chatId: string) => number;
    };
  }
}

test.use({
  viewport: { width: 320, height: 568 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 1,
});

async function openPhone(page: Page): Promise<Locator> {
  await page.goto(fixture("thread-path-phone"));
  await page.waitForFunction(
    () => window.__threadPathPhoneProbe?.ready === true,
  );
  const nav = page.getByRole("navigation", { name: "Started from" });
  await expect(nav).toBeVisible();
  await expect(page.getByTestId("mobile-current-tile-bar")).toContainText(
    "Nested thread T",
  );
  return nav;
}

async function tap(line: Locator, page: Page): Promise<void> {
  const rect = await line.boundingBox();
  if (rect === null) throw new Error("the path line has no layout box");
  await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2);
}

async function expectFront(page: Page, title: string): Promise<void> {
  await expect(page.getByTestId("mobile-current-tile-bar")).toContainText(
    title,
  );
}

async function tileCount(
  page: Page,
  chatId: string,
): Promise<number | undefined> {
  return page.evaluate(
    (id) => window.__threadPathPhoneProbe?.tileCount(id),
    chatId,
  );
}

test("a tap focuses the existing ancestor thread tab without adding a duplicate", async ({
  page,
}) => {
  const nav = await openPhone(page);
  await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
  await tap(nav.getByRole("button", { name: "Open thread Ancestor A" }), page);

  await expectFront(page, "Ancestor A");
  await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
});

for (const key of ["Enter", "Space"] as const) {
  test(`${key} focuses the existing ancestor thread tab without adding a duplicate`, async ({
    page,
  }) => {
    const nav = await openPhone(page);
    const line = nav.getByRole("button", { name: "Open thread Ancestor A" });
    await line.focus();
    await expect(line).toBeFocused();
    await page.keyboard.press(key);

    await expectFront(page, "Ancestor A");
    await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
  });
}

test("a tap opens an ancestor that has no tab in front", async ({ page }) => {
  const nav = await openPhone(page);
  await expect.poll(() => tileCount(page, "ancestor-x")).toBe(0);
  await tap(nav.getByRole("button", { name: "Open thread Ancestor X" }), page);

  await expectFront(page, "Ancestor X");
  await expect.poll(() => tileCount(page, "ancestor-x")).toBe(1);
});

test("a tap brings the bot chat tab to the front", async ({ page }) => {
  const nav = await openPhone(page);
  await tap(nav.getByRole("button", { name: "Open bot Phone bot" }), page);

  await expectFront(page, "Phone bot");
  await expect.poll(() => tileCount(page, "phone-bot")).toBe(1);
});
