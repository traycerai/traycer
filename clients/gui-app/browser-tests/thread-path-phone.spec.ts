import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __threadPathPhoneProbe?: {
      readonly ready: true;
      readonly frontTileId: () => string | null;
      readonly frontInstanceId: () => string | null;
      readonly tileCount: (chatId: string) => number;
      readonly setActiveTileTab: (instanceId: string) => void;
    };
  }
}

test.use({
  viewport: { width: 320, height: 568 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 1,
});

async function openPhone(page: Page, query: string): Promise<Locator> {
  await page.goto(`${fixture("thread-path-phone")}${query}`);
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

async function frontInstanceId(page: Page): Promise<string | null | undefined> {
  return page.evaluate(() => window.__threadPathPhoneProbe?.frontInstanceId());
}

test("a tap opens the source thread and brings its tab forward", async ({
  page,
}) => {
  const nav = await openPhone(page, "");
  await expect.poll(() => tileCount(page, "ancestor-x")).toBe(0);
  await tap(nav.getByRole("button", { name: "Open Ancestor X" }), page);

  await expectFront(page, "Ancestor X");
  await expect.poll(() => frontInstanceId(page)).not.toBe("x-instance");
  await expect.poll(() => tileCount(page, "ancestor-x")).toBe(1);
});

test("a tap reuses the seeded source thread tab without adding a duplicate", async ({
  page,
}) => {
  const nav = await openPhone(page, "?seedX=1");
  await expect.poll(() => tileCount(page, "ancestor-x")).toBe(1);
  await tap(nav.getByRole("button", { name: "Open Ancestor X" }), page);

  await expectFront(page, "Ancestor X");
  await expect.poll(() => frontInstanceId(page)).toBe("x-instance");
  await expect.poll(() => tileCount(page, "ancestor-x")).toBe(1);
});

for (const key of ["Enter", "Space"] as const) {
  test(`${key} focuses the existing ancestor thread tab without adding a duplicate`, async ({
    page,
  }) => {
    const nav = await openPhone(page, "?seedX=1");
    const line = nav.getByRole("button", { name: "Open Ancestor X" });
    await expect.poll(() => tileCount(page, "ancestor-x")).toBe(1);
    await line.focus();
    await expect(line).toBeFocused();
    await page.keyboard.press(key);

    await expectFront(page, "Ancestor X");
    await expect.poll(() => frontInstanceId(page)).toBe("x-instance");
    await expect.poll(() => tileCount(page, "ancestor-x")).toBe(1);
  });
}

test("a hidden tile closes its menu and cannot open its folded item over the bot", async ({
  page,
}) => {
  const nav = await openPhone(page, "");
  const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
  const triggerHandle = await trigger.elementHandle();
  await tap(trigger, page);
  const item = page.getByRole("menuitem", { name: "Ancestor A" });
  await expect(item).toBeVisible();
  const oldItemBox = await item.boundingBox();
  if (oldItemBox === null) throw new Error("the folded item has no layout box");

  await page.evaluate(() => {
    window.__threadPathPhoneProbe?.setActiveTileTab("bot-instance");
  });
  await expectFront(page, "Phone bot");
  await expect(page.getByRole("menu")).toHaveCount(0);
  const cleanSurface = await page.evaluate(() => ({
    pointerEvents: getComputedStyle(document.body).pointerEvents,
    hiddenBodyChildren: document.querySelectorAll("body > [aria-hidden='true']")
      .length,
  }));
  expect(cleanSurface.pointerEvents).not.toBe("none");
  expect(cleanSurface.hiddenBodyChildren).toBe(0);
  await page.touchscreen.tap(
    oldItemBox.x + oldItemBox.width / 2,
    oldItemBox.y + oldItemBox.height / 2,
  );
  await expectFront(page, "Phone bot");
  await expect.poll(() => frontInstanceId(page)).toBe("bot-instance");
  expect(
    await triggerHandle.evaluate(
      (element) => document.activeElement === element,
    ),
  ).toBe(false);

  await page.evaluate(() => {
    window.__threadPathPhoneProbe?.setActiveTileTab("t-instance");
  });
  await expectFront(page, "Nested thread T");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Thread path" }).getByRole("button", {
      name: "Show 1 more thread",
    }),
  ).toBeVisible();
  const restoredSurface = await page.evaluate(() => ({
    pointerEvents: getComputedStyle(document.body).pointerEvents,
    hiddenBodyChildren: document.querySelectorAll("body > [aria-hidden='true']")
      .length,
  }));
  expect(restoredSurface.pointerEvents).not.toBe("none");
  expect(restoredSurface.hiddenBodyChildren).toBe(0);
});

test("a tap brings the bot chat tab to the front", async ({ page }) => {
  const nav = await openPhone(page, "");
  await tap(nav.getByRole("button", { name: "Open Phone bot" }), page);

  await expectFront(page, "Phone bot");
  await expect.poll(() => tileCount(page, "phone-bot")).toBe(1);
});

for (const key of ["Enter", "Space"] as const) {
  test(`${key} on the bot brings its existing tab to the front`, async ({
    page,
  }) => {
    const nav = await openPhone(page, "");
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
  const nav = await openPhone(page, "");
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
    const nav = await openPhone(page, "");
    const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    // The bot leads the list, then its threads.
    await expect(page.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const item = page.getByRole("menuitem", { name: "Ancestor A" });
    await expect(item).toBeFocused();
    await page.keyboard.press(key);
    await expectFront(page, "Ancestor A");
    await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
  });
}

test("ArrowDown from the menu trigger selects a folded thread without manual item focus", async ({
  page,
}) => {
  const nav = await openPhone(page, "");
  const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
  const item = page.getByRole("menuitem", { name: "Ancestor A" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(item).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  await expectFront(page, "Ancestor A");
  await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
});

test("the current crumb is hidden visually but remains the current page", async ({
  page,
}) => {
  const nav = await openPhone(page, "");
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(nav.locator('[aria-current="page"]')).toHaveClass(/sr-only/);
});

test("Escape returns focus to the connected path menu trigger", async ({
  page,
}) => {
  const nav = await openPhone(page, "");
  const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

for (const key of ["Enter", "Space", "ArrowDown"] as const) {
  test(`the path menu opens with ${key}`, async ({ page }) => {
    const nav = await openPhone(page, "");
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

test("ArrowDown from the trigger focuses and opens the first folded item", async ({
  page,
}) => {
  const nav = await openPhone(page, "");
  const trigger = nav.getByRole("button", { name: "Show 1 more thread" });
  const item = page.getByRole("menuitem", { name: "Ancestor A" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(item).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  await expectFront(page, "Ancestor A");
  await expect.poll(() => tileCount(page, "ancestor-a")).toBe(1);
});

test("the row fits a 390px phone tile with a touch-sized face-only bot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 568 });
  const nav = await openPhone(page, "");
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
