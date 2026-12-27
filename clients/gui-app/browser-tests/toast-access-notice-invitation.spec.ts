import { expect, test, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture } from "./support/fixtures.ts";

const TOAST = '[data-sonner-toast][data-mounted="true"]';
const INVITATION_TITLE = "Move this computer to Personal";
const NOTICE_TEXT = 'You no longer have access to "Example task"';

async function openFixture(
  page: Page,
  order: "notice-first" | "invitation-first",
  mobileApp: boolean,
): Promise<void> {
  const params = new URLSearchParams({ order });
  if (mobileApp) params.set("mobile-app", "1");
  await page.goto(`${fixture("toast-access-notice-invitation")}?${params}`);
  await expect(
    page.locator(TOAST).filter({ hasText: NOTICE_TEXT }),
  ).toHaveCount(1);
  await expect(
    page.locator(TOAST).filter({ hasText: INVITATION_TITLE }),
  ).toHaveCount(1);
  await page.waitForFunction("document.getAnimations().length === 0");
}

async function expectBothToastsPaintedWithoutOverlap(
  page: Page,
): Promise<void> {
  const notice = page.locator(TOAST).filter({ hasText: NOTICE_TEXT });
  const invitation = page.locator(TOAST).filter({ hasText: INVITATION_TITLE });
  const a = await boxOf(notice);
  const b = await boxOf(invitation);
  expect(Math.min(a.y + a.height, b.y + b.height)).toBeLessThanOrEqual(
    Math.max(a.y, b.y),
  );
  for (const text of [NOTICE_TEXT, INVITATION_TITLE]) {
    const label = page.getByText(text, { exact: true });
    await expect(label).toBeInViewport({ ratio: 1 });
    // Sonner fades the contents of a collapsed card, leaving its box visible.
    expect(
      await label.evaluate((node) =>
        node.checkVisibility({ opacityProperty: true }),
      ),
    ).toBe(true);
  }
}

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({
      viewport: phone
        ? { width: 390, height: 844 }
        : { width: 1200, height: 800 },
      hasTouch: phone,
    });
    for (const order of ["notice-first", "invitation-first"] as const) {
      test(`both notices are readable and the invitation works (${order})`, async ({
        page,
      }) => {
        await openFixture(page, order, phone);
        await expectBothToastsPaintedWithoutOverlap(page);
        const action = page.getByRole("button", {
          name: "Move to Personal",
          exact: true,
        });
        const point = await centreOf(action);
        if (phone) await page.touchscreen.tap(point.x, point.y);
        else await page.mouse.click(point.x, point.y);
        await expect(page).toHaveTitle("Move selected");
      });
    }
  });
}
