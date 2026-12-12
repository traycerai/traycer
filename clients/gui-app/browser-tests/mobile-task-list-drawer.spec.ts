import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// The phone's task-list drawer, as a signed-in person with a fleet of
// long-named hosts sees it. Its menus open over the drawer and stay on the
// screen, and an empty Factories group is its heading with a "?" that explains,
// not a card.

const PHONES = [
  { name: "390x844", width: 390, height: 844 },
  { name: "360x780", width: 360, height: 780 },
] as const;

// `app` is the installed mobile app: its drawer is its own surface, not the
// Sheet, and `isMobileApp()` is true.
const MODES = [
  { name: "browser", query: "", app: false },
  { name: "app", query: "?app=1", app: true },
] as const;

const NAME = "Alexandra Longname-Example";

type Mode = (typeof MODES)[number];

async function openDrawer(page: Page, mode: Mode): Promise<void> {
  await page.goto(`${fixture("mobile-task-list-drawer")}${mode.query}`);
  await page.waitForFunction("window.__mobileTaskListDrawerProbe?.ready === true");
  await expect(page.getByTestId("mobile-task-list")).toBeVisible();
  // The app's panel is parked off screen until its open settles.
  await expect
    .poll(async () => {
      const box = await page.getByTestId("mobile-task-list").boundingBox();
      return box !== null && Math.abs(box.x) < 1;
    })
    .toBe(true);
  await nextFrames(page, 4);
}

/** Whether the element at the box's centre is the locator's element or inside it. */
async function isHitTestable(page: Page, target: Locator): Promise<boolean> {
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

for (const mode of MODES)
for (const phone of PHONES) {
  test.describe(`${mode.name} ${phone.name}`, () => {
    test.use({
      viewport: { width: phone.width, height: phone.height },
      deviceScaleFactor: 1,
    });

    test("the account menu opens entirely on screen over the drawer, lists its hosts and Sign out, scrolls to its last item, and Escape returns focus to the account row", async ({
      page,
    }) => {
      await openDrawer(page, mode);
      const row = page.getByTestId("user-menu-trigger");
      const { x, y } = await centreOf(row);
      await page.mouse.click(x, y);
      const menu = page.getByTestId("user-menu-content");
      await expect(menu).toBeVisible();
      await nextFrames(page, 4);

      const box = await menu.boundingBox();
      expect(box).not.toBeNull();
      if (box === null) return;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(phone.height);

      const hostRows = menu.locator('[data-testid^="user-menu-host-option-"]');
      await expect(hostRows).toHaveCount(6);
      const signOut = page.getByTestId("user-menu-sign-out");
      await expect(signOut).toBeVisible();
      // Capped to the screen: the list scrolls rather than running past it.
      for (const target of [hostRows.first(), signOut]) {
        expect(await isHitTestable(page, target)).toBe(true);
      }
      const last = hostRows.last();
      await last.scrollIntoViewIfNeeded();
      const lastBox = await last.boundingBox();
      expect(lastBox).not.toBeNull();
      if (lastBox !== null) {
        expect(lastBox.x).toBeGreaterThanOrEqual(0);
        expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(phone.width);
        expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(phone.height);
      }

      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(row).toBeFocused();
    });

    test("with no factories the drawer draws no empty card, and the Factories heading's What is a factory? button opens the explainer fully on screen and Close dismisses it", async ({
      page,
    }) => {
      await openDrawer(page, mode);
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
      const box = await dialog.boundingBox();
      expect(box).not.toBeNull();
      if (box !== null) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(phone.height);
      }

      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toBeHidden();
    });

    test("a long task title is cut at the row's edge with a fade, not a hard clip", async ({
      page,
    }) => {
      await openDrawer(page, mode);
      const title = page
        .locator("[data-task-list-row]")
        .filter({ hasText: "Staging CDP verification" })
        .locator(".header-tab-title-text");
      await expect(title).toHaveCount(1);
      const cut = await title.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          overflows: element.scrollWidth > element.clientWidth,
          mask: style.maskImage === "none" ? style.webkitMaskImage : style.maskImage,
        };
      });
      expect(cut.overflows).toBe(true);
      expect(cut.mask).not.toBe("none");
      expect(cut.mask).not.toBe("");
    });

    test.describe("by touch", () => {
      test.use({ hasTouch: true });

      test("the open task's card opener is a finger wide and a tap on it opens the row's card", async ({
        page,
      }) => {
        await openDrawer(page, mode);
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
    });

    if (mode.app) {
      test.describe("by touch in the app", () => {
        test.use({ hasTouch: true });

        test("closing the account menu by a tap outside it leaves no name label over the account row", async ({
          page,
        }) => {
          await openDrawer(page, mode);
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
            page.getByRole("tooltip").filter({ hasText: NAME }),
          ).toHaveCount(0);
        });

        test("closing the Factories explainer leaves no label over the ? button", async ({
          page,
        }) => {
          await openDrawer(page, mode);
          await page.getByRole("button", { name: "What is a factory?" }).tap();
          const dialog = page.getByRole("dialog", { name: "What is a factory?" });
          await expect(dialog).toBeVisible();
          await dialog.getByRole("button", { name: "Close", exact: true }).tap();
          await expect(dialog).toBeHidden();
          await nextFrames(page, 10);
          await expect(
            page.getByRole("tooltip").filter({ hasText: "What is a factory?" }),
          ).toHaveCount(0);
        });
      });
    }
  });
}
