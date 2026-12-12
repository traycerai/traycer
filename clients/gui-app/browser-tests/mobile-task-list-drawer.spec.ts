import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, nextFrames } from "./support/fixtures.ts";
import {
  MODES,
  PERSON_NAME,
  PHONES,
  expectOnScreen,
  openDrawer,
  rowOf,
  type Mode,
  type Phone,
} from "./support/mobile-drawer.ts";

// The phone's task-list drawer, as a signed-in person with a fleet of
// long-named hosts sees it, in the browser and in the installed app's own
// drawer surface. Its menus open over the drawer and stay on the screen, an
// empty Factories group is its heading with a "?" that explains, not a card,
// and a long title is cut with a fade.

/** Whether the element at the box's centre is the locator's element or inside it. */
async function isHitTestable(target: Locator): Promise<boolean> {
  await target.scrollIntoViewIfNeeded();
  const { x, y } = await centreOf(target);
  return target.evaluate(
    (element, point) => {
      const hit = document.elementFromPoint(point.x, point.y);
      return hit !== null && element.contains(hit);
    },
    { x, y },
  );
}

/** What a title's cut looks like: whether it overflows, and its fade mask. */
async function titleCut(
  title: Locator,
): Promise<{ readonly overflows: boolean; readonly mask: string }> {
  return title.evaluate((element) => ({
    overflows: element.scrollWidth > element.clientWidth,
    mask: getComputedStyle(element).maskImage,
  }));
}

async function expectAccountMenuOnScreen(
  page: Page,
  phone: Phone,
): Promise<void> {
  const menu = page.getByTestId("user-menu-content");
  await expect(menu).toBeVisible();
  await nextFrames(page, 4);
  expectOnScreen(await menu.boundingBox(), phone);

  const hostRows = menu.locator('[data-testid^="user-menu-host-option-"]');
  await expect(hostRows).toHaveCount(6);
  const signOut = page.getByTestId("user-menu-sign-out");
  await expect(signOut).toBeVisible();
  // Capped to the screen: the list scrolls rather than running past it.
  for (const target of [hostRows.first(), signOut]) {
    expect(await isHitTestable(target)).toBe(true);
  }
  const last = hostRows.last();
  await last.scrollIntoViewIfNeeded();
  const lastBox = await last.boundingBox();
  expect(lastBox).not.toBeNull();
  if (lastBox === null) return;
  expect(lastBox.x).toBeGreaterThanOrEqual(0);
  expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(phone.width);
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(phone.height);
}

function defineTests(mode: Mode, phone: Phone): void {
  test.use({
    viewport: { width: phone.width, height: phone.height },
    deviceScaleFactor: 1,
  });

  test("the account menu opens entirely on screen over the drawer, lists its hosts and Sign out, scrolls to its last item, and Escape returns focus to the account row", async ({
    page,
  }) => {
    await openDrawer(page, mode, null);
    const row = page.getByTestId("user-menu-trigger");
    const { x, y } = await centreOf(row);
    await page.mouse.click(x, y);
    await expectAccountMenuOnScreen(page, phone);

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("user-menu-content")).toBeHidden();
    await expect(row).toBeFocused();
  });

  test("with no factories the drawer draws no empty card, and the Factories heading's What is a factory? button opens the explainer fully on screen and Close dismisses it", async ({
    page,
  }) => {
    await openDrawer(page, mode, null);
    const drawer = page.getByTestId("mobile-task-list");
    await expect(drawer.getByText("Factories", { exact: true })).toBeVisible();
    await expect(drawer.getByText("No factories yet.")).toHaveCount(0);

    const explain = drawer.getByRole("button", { name: "What is a factory?" });
    await expect(explain).toBeVisible();
    const explainBox = await explain.boundingBox();
    expect(explainBox).not.toBeNull();
    if (explainBox !== null) {
      expect(explainBox.height).toBeGreaterThanOrEqual(30);
    }

    const { x, y } = await centreOf(explain);
    await page.mouse.click(x, y);
    const dialog = page.getByRole("dialog", { name: "What is a factory?" });
    await expect(dialog).toBeVisible();
    await nextFrames(page, 4);
    expectOnScreen(await dialog.boundingBox(), phone);

    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toBeHidden();
  });

  test("a long task title is cut at the row's edge with a fade, not a hard clip", async ({
    page,
  }) => {
    await openDrawer(page, mode, null);
    const title = rowOf(page, "Staging CDP verification").locator(
      ".header-tab-title-text",
    );
    await expect(title).toHaveCount(1);
    const cut = await titleCut(title);
    expect(cut.overflows).toBe(true);
    expect(cut.mask).not.toBe("none");
    expect(cut.mask).not.toBe("");
  });

  test.describe("by touch", () => {
    test.use({ hasTouch: true });

    test("the open task's card opener is a finger wide and a tap on it opens the row's card", async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      const opener = page
        .locator("[data-task-list-row]")
        .first()
        .getByTestId("task-list-row-card-opener");
      const box = await opener.boundingBox();
      expect(box).not.toBeNull();
      if (box !== null) expect(box.width).toBeGreaterThanOrEqual(34);
      await opener.tap();
      await expect(page.getByTestId("task-row-hover-card")).toBeVisible();
    });

    test("closing the account menu by a tap in the list leaves no name label over the account row", async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      await page.getByTestId("user-menu-trigger").tap();
      const menu = page.getByTestId("user-menu-content");
      await expect(menu).toBeVisible();
      // The empty space beside the Tasks heading's + : a tap in the list.
      const plus = await page
        .locator('button[aria-label="New task"]')
        .boundingBox();
      expect(plus).not.toBeNull();
      if (plus === null) return;
      await page.touchscreen.tap(plus.x - 40, plus.y + plus.height / 2);
      await expect(menu).toBeHidden();
      // A label opens on a delay after the focus returns; the wait is the claim.
      await page.waitForTimeout(1200);
      await expect(
        page.getByRole("tooltip").filter({ hasText: PERSON_NAME }),
      ).toHaveCount(0);
    });

    test("closing the Factories explainer leaves no label over the ? button", async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      await page.getByRole("button", { name: "What is a factory?" }).tap();
      const dialog = page.getByRole("dialog", { name: "What is a factory?" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).tap();
      await expect(dialog).toBeHidden();
      await page.waitForTimeout(1200);
      await expect(
        page.getByRole("tooltip").filter({ hasText: "What is a factory?" }),
      ).toHaveCount(0);
    });

    test("the account row's name label still shows for a keyboard: Escape from its menu returns focus there", async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      const row = page.getByTestId("user-menu-trigger");
      await row.tap();
      await expect(page.getByTestId("user-menu-content")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(row).toBeFocused();
      await expect(
        page.getByRole("tooltip").filter({ hasText: PERSON_NAME }),
      ).toBeVisible();
    });
  });
}

for (const mode of MODES) {
  for (const phone of PHONES) {
    test.describe(`${mode.name} ${phone.name}`, () => {
      defineTests(mode, phone);
    });
  }
}
