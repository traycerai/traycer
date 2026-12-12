import { expect, test, type Page } from "@playwright/test";

import { centreOf, nextFrames } from "./support/fixtures.ts";
import {
  MODES,
  PHONES,
  expectOnScreen,
  openDrawer,
  rowOf,
  tabsState,
  type Mode,
  type Phone,
} from "./support/mobile-drawer.ts";

// What a finger does to a row of the phone's task-list drawer: a tap on its
// card button, a long press that opens its menu, and the group editor under a
// keyboard. Each runs in the browser and in the installed app's drawer.

const KEYBOARD_PX = 310;

/** A row's title, for rows that are not the open task. */
const OTHER_TASK = "Onboarding copy";
const OPEN_TASK = "Fix login redirect";

/** The card of a row, opened by a touch tap on its card button and left there. */
async function tapOpenCard(page: Page, title: string): Promise<void> {
  const opener = rowOf(page, title).getByTestId("task-list-row-card-opener");
  const { x, y } = await centreOf(opener);
  await page.touchscreen.tap(x, y);
  await expect(page.getByTestId("task-row-hover-card")).toBeVisible();
}

/** A hold of a finger on a point, as the browser delivers it, then its lift. */
async function holdFinger(
  page: Page,
  point: { readonly x: number; readonly y: number },
  holdMs: number,
): Promise<{ readonly lift: () => Promise<void> }> {
  const cdp = await page.context().newCDPSession(page);
  const touch = [{ x: point.x, y: point.y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: touch,
  });
  // Past the long press that opens a menu: the wait is the claim.
  await page.waitForTimeout(holdMs);
  return {
    lift: async () => {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
    },
  };
}

/** The click a lifted finger leaves on the element under it. */
async function clickAt(
  page: Page,
  point: { readonly x: number; readonly y: number },
): Promise<void> {
  await page.evaluate((at) => {
    const target = document.elementFromPoint(at.x, at.y);
    target?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  }, point);
}

/** A point on a row's title: not its card button, and a place a click opens the task. */
async function titlePoint(
  page: Page,
  title: string,
  dx: number | null,
): Promise<{ readonly x: number; readonly y: number }> {
  const box = await rowOf(page, title).boundingBox();
  expect(box).not.toBeNull();
  if (box === null) throw new Error("no row");
  return {
    x: dx === null ? box.x + box.width / 2 : dx,
    y: box.y + box.height / 2,
  };
}

function defineCardTests(mode: Mode): void {
  for (const [kind, title] of [
    ["the open task's", OPEN_TASK],
    ["another task's", OTHER_TASK],
  ] as const) {
    test(`${kind} card, opened by a tap on its button, stays open past the hover delay and its controls work`, async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      await tapOpenCard(page, title);
      const card = page.getByTestId("task-row-hover-card");
      await nextFrames(page, 10);
      // The hover card's own close delay is 150 ms: the wait is the claim.
      await page.waitForTimeout(400);
      await expect(card).toBeVisible();

      const before = await tabsState(page);
      await card.getByRole("button", { name: "Close this task" }).tap();
      await expect
        .poll(async () => (await tabsState(page)).count)
        .toBe(before.count - 1);
    });
  }
}

function defineMenuTests(mode: Mode, phone: Phone): void {
  for (const [where, dx] of [
    ["the row's centre", null],
    ["x=100", 100],
  ] as const) {
    test(`a row's menu opened at ${where} is wholly on screen, and so is its Add to group submenu`, async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      const point = await titlePoint(page, OTHER_TASK, dx);
      await page.mouse.click(point.x, point.y, { button: "right" });
      const menu = page.getByRole("menu").first();
      await expect(menu).toBeVisible();
      await nextFrames(page, 4);
      expectOnScreen(await menu.boundingBox(), phone);

      await page.getByRole("menuitem", { name: "Add to group" }).hover();
      await expect(page.getByRole("menu")).toHaveCount(2);
      const sub = page.getByRole("menu").last();
      await nextFrames(page, 4);
      expectOnScreen(await sub.boundingBox(), phone);
    });
  }

  test.describe("by touch", () => {
    test.use({ hasTouch: true });

    test("a finger held on a row until its menu opens keeps the menu and the drawer, and its lift opens no task", async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      const before = await tabsState(page);
      const point = await titlePoint(page, OTHER_TASK, null);
      const finger = await holdFinger(page, point, 900);
      await expect(page.getByRole("menu").first()).toBeVisible();
      await finger.lift();
      await clickAt(page, point);
      await nextFrames(page, 10);

      await expect(page.getByRole("menu").first()).toBeVisible();
      await expect(page.getByTestId("mobile-task-list")).toBeVisible();
      expect((await tabsState(page)).active).toBe(before.active);
    });
  });
}

function defineKeyboardTest(mode: Mode, phone: Phone): void {
  test("a group's editor keeps its buttons above the soft keyboard", async ({
    page,
  }) => {
    await openDrawer(page, mode, "group=1");
    await page
      .getByTestId("side-tab-group-label-fixture-group")
      .click({ button: "right" });
    const editor = page.locator('[data-slot="popover-content"]');
    await expect(editor).toBeVisible();

    // The installed app writes the keyboard's height first, then its state.
    await page.evaluate(
      'document.documentElement.style.setProperty("--keyboard-inset", "310px")',
    );
    await page.evaluate(
      'import("/src/lib/native-keyboard.ts").then((m) => m.setNativeKeyboardState({ open: true, transitioning: false }))',
    );
    await nextFrames(page, 10);

    const buttons = editor.getByRole("button");
    const count = await buttons.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const box = await buttons.nth(index).boundingBox();
      expect(box).not.toBeNull();
      if (box === null) continue;
      expect(box.y + box.height).toBeLessThanOrEqual(
        phone.height - KEYBOARD_PX,
      );
    }
  });
}

for (const mode of MODES) {
  for (const phone of PHONES) {
    test.describe(`${mode.name} ${phone.name}`, () => {
      test.use({
        viewport: { width: phone.width, height: phone.height },
        deviceScaleFactor: 1,
      });
      test.describe("by touch", () => {
        test.use({ hasTouch: true });
        defineCardTests(mode);
      });
      defineMenuTests(mode, phone);
      defineKeyboardTest(mode, phone);
    });
  }
}
