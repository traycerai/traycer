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
  const nav = page.getByRole("navigation", { name: "Thread path" });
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

test("a tap opens the source thread and brings its tab forward", async ({
  page,
}) => {
  const nav = await openPhone(page);
  await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
  await tap(nav.getByRole("button", { name: "Open Ancestor X" }), page);

  await expectFront(page, "Ancestor X");
  await expect.poll(() => tileCount(page, "ancestor-x")).toBe(1);
});

for (const key of ["Enter", "Space"] as const) {
  test(`${key} focuses the existing ancestor thread tab without adding a duplicate`, async ({
    page,
  }) => {
    const nav = await openPhone(page);
    const line = nav.getByRole("button", { name: "Open Ancestor X" });
    await line.focus();
    await expect(line).toBeFocused();
    await page.keyboard.press(key);

    await expectFront(page, "Ancestor X");
    await expect.poll(() => tileCount(page, "ancestor-x")).toBe(1);
  });
}

test("a tap brings the bot chat tab to the front", async ({ page }) => {
  const nav = await openPhone(page);
  await tap(nav.getByRole("button", { name: "Open Phone bot" }), page);

  await expectFront(page, "Phone bot");
  await expect.poll(() => tileCount(page, "phone-bot")).toBe(1);
});

for (const key of ["Enter", "Space"] as const) {
  test(`${key} on the bot brings its existing tab to the front`, async ({
    page,
  }) => {
    const nav = await openPhone(page);
    const bot = nav.getByRole("button", { name: "Open Phone bot" });
    await bot.focus();
    await page.keyboard.press(key);
    await expectFront(page, "Phone bot");
    await expect.poll(() => tileCount(page, "phone-bot")).toBe(1);
  });
}

test("a live tile does not show the projected path over another owner's snapshot", async ({
  page,
}) => {
  await page.goto(`${fixture("thread-path-phone")}?snapshotOwner=other`);
  await page.waitForFunction(
    () => window.__threadPathPhoneProbe?.ready === true,
  );

  await expect(page.getByText("Reply from other-owner.")).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Thread path" }),
  ).toHaveCount(0);
});

test("the path menu opens by touch and lists its folded thread", async ({
  page,
}) => {
  const nav = await openPhone(page);
  const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
  const rect = await trigger.boundingBox();
  expect(rect?.width).toBeGreaterThanOrEqual(44);
  await tap(trigger, page);
  await expect(
    page.getByRole("menuitem", { name: "Ancestor A" }),
  ).toBeVisible();
  await tap(page.getByRole("menuitem", { name: "Ancestor A" }), page);
  await expectFront(page, "Ancestor A");
  await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
});

for (const key of ["Enter", "Space"] as const) {
  test(`${key} selects a folded thread without adding a duplicate`, async ({
    page,
  }) => {
    const nav = await openPhone(page);
    const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const item = page.getByRole("menuitem", { name: "Ancestor A" });
    await item.focus();
    await page.keyboard.press(key);
    await expectFront(page, "Ancestor A");
    await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
  });
}

test("the current crumb is hidden visually but remains the current page", async ({
  page,
}) => {
  const nav = await openPhone(page);
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(nav.locator('[aria-current="page"]')).toHaveClass(/sr-only/);
});

test("Escape returns focus to the connected path menu trigger", async ({
  page,
}) => {
  const nav = await openPhone(page);
  const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

for (const key of ["Enter", "Space", "ArrowDown"] as const) {
  test(`the path menu opens with ${key}`, async ({ page }) => {
    const nav = await openPhone(page);
    const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
    await trigger.focus();
    await page.keyboard.press(key);
    await expect(
      page.getByRole("menuitem", { name: "Ancestor A" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });
}

test("the row fits a 390px phone tile with a touch-sized face-only bot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 568 });
  const nav = await openPhone(page);
  const bot = nav.getByRole("button", { name: "Open Phone bot" });
  const botBox = await bot.boundingBox();
  expect(botBox?.width).toBeGreaterThanOrEqual(44);
  await expect(nav.locator('[aria-current="page"]')).toHaveClass(/sr-only/);
});

test("the secondary landscape tile keeps its crumb aligned with its own bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto(`${fixture("thread-path-phone")}?split=1`);
  await page.waitForFunction(
    () => window.__threadPathPhoneProbe?.ready === true,
  );
  const secondaryBar = page
    .getByTestId("mobile-epic-second-tile")
    .getByTestId("mobile-tile-pane-header");
  await expect(secondaryBar).toContainText("Nested thread T");
  const nav = page.getByRole("navigation", { name: "Thread path" });
  await expect(nav).toBeVisible();
  await expect(nav.locator('[aria-current="page"]')).toHaveClass(/sr-only/);
  await expect(nav.locator('[aria-current="page"]:not(.sr-only)')).toHaveCount(
    0,
  );
});
