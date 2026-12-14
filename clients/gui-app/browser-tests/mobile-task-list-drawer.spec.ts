import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, nextFrames } from "./support/fixtures.ts";
import {
  MODES,
  PERSON_NAME,
  PHONES,
  expectOnScreen,
  openDrawer,
  rowOf,
  tabsState,
  type Mode,
  type Phone,
} from "./support/mobile-drawer.ts";

// The phone's task-list drawer, as a signed-in person with a fleet of
// long-named hosts sees it, in the browser and in the installed app's own
// drawer surface. Its menus open over the drawer and stay on the screen, each
// environment's section has a header with a "+" that starts something in it,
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

  test("each environment's section has a 34px header with a 30px + that starts a task and closes the drawer with no menu", async ({
    page,
  }) => {
    await openDrawer(page, mode, null);
    const before = await tabsState(page);
    const drawer = page.getByTestId("mobile-task-list");
    const section = drawer.locator("[data-task-list-section]").first();
    const plus = section.getByRole("button", { name: /^New task in / });
    await expect(plus).toBeVisible();
    const plusBox = await plus.boundingBox();
    expect(plusBox).not.toBeNull();
    if (plusBox !== null) expect(plusBox.height).toBeCloseTo(30, 0);
    const header = await plus.locator("xpath=..").boundingBox();
    expect(header).not.toBeNull();
    if (header !== null) expect(header.height).toBeCloseTo(34, 0);
    await expect(drawer.getByText("No factories yet.")).toHaveCount(0);

    const { x, y } = await centreOf(plus);
    await page.mouse.click(x, y);
    await expect(page.getByRole("menu")).toHaveCount(0);
    if (!mode.app) {
      await expect(drawer).toBeHidden();
    } else {
      await expect
        .poll(async () => {
          const box = await drawer.boundingBox();
          return box === null || box.x + box.width <= 1;
        })
        .toBe(true);
    }
    await expect
      .poll(async () => (await tabsState(page)).active)
      .toMatch(/^tab:draft:/);
    expect((await tabsState(page)).count).toBe(before.count + 1);
  });

  test("a team section's + opens a new task under that team", async ({
    page,
  }) => {
    await openDrawer(page, mode, "listing=1&ticked=pair");
    const plus = page
      .getByTestId("mobile-task-list")
      .locator('[data-section-new="env-acme"]');
    await expect(plus).toBeVisible();
    await plus.scrollIntoViewIfNeeded();
    await nextFrames(page, 2);

    const { x, y } = await centreOf(plus);
    await page.mouse.click(x, y);

    await expect
      .poll(async () => (await tabsState(page)).active)
      .toMatch(/^tab:draft:/);
    const intro = await page.evaluate(
      "window.__mobileTaskListDrawerProbe.activeDraftIntro()",
    );
    expect(intro).toMatchObject({
      kind: "task",
      environmentId: "env-acme",
      bucket: "team",
      ownerId: "org-acme",
    });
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
      // The empty space beside the first section's + : a tap in the list.
      // By selector: an open menu hides the rest of the page from roles.
      const plus = await page
        .locator('[data-task-list-section] button[aria-label^="New "]')
        .first()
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
