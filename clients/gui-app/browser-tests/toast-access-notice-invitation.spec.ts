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

      test(`the invitation waits behind Settings (${order})`, async ({
        page,
      }) => {
        await openFixture(page, order, phone);
        const settings = page.getByRole("button", { name: "Settings" });
        const invitation = page
          .locator(TOAST)
          .filter({ hasText: INVITATION_TITLE });
        const covered = await centreOf(invitation);

        await settings.click();
        await expect(invitation).toBeHidden();
        await expect(
          page.getByText(NOTICE_TEXT, { exact: true }),
        ).toBeVisible();
        expect(
          await page.evaluate(
            ({ x, y }) =>
              document.elementFromPoint(x, y)?.closest("[data-sonner-toast]") ??
              null,
            covered,
          ),
        ).toBeNull();

        await settings.click();
        await expect(invitation).toBeVisible();
      });
    }
  });
}

test("an import offer waits behind Settings and leaves an earlier update readable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(
    `${fixture("toast-access-notice-invitation")}?order=update-then-import`,
  );
  const offer = page.locator(TOAST).filter({ hasText: "Import sessions" });
  await expect(offer).toBeVisible();
  await page.waitForFunction("document.getAnimations().length === 0");
  const control = await centreOf(
    page.getByRole("button", { name: "Covered control" }),
  );
  expect(
    await offer.evaluate(
      (card, { x, y }) => card.contains(document.elementFromPoint(x, y)),
      control,
    ),
  ).toBe(true);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(offer).toBeHidden();
  const update = page.getByText("Update ready", { exact: true });
  await expect
    .poll(() =>
      update.evaluate((node) =>
        node.checkVisibility({ opacityProperty: true }),
      ),
    )
    .toBe(true);
  // The update slides up from behind the offer, over the control.
  await page.waitForFunction("document.getAnimations().length === 0");
  await page.mouse.click(control.x, control.y);
  await expect(page).toHaveTitle("Control pressed");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(offer).toBeVisible();
});

test("a standing import stays hidden through the invitation and open move request", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `${fixture("toast-access-notice-invitation")}?order=update-then-import&mobile-app=1`,
  );
  const offer = page.locator(TOAST).filter({ hasText: "Import sessions" });
  await expect(offer).toBeVisible();
  const original = await offer.elementHandle();
  const settings = page.getByRole("button", { name: "Settings" });
  await settings.click();
  await expect(offer).toBeHidden();
  await page.getByRole("button", { name: "Finish sign-in" }).click();
  const ask = page.locator(TOAST).filter({ hasText: INVITATION_TITLE });
  await expect(ask).toHaveCount(1);
  await settings.click();
  await expect(ask).toBeVisible();
  await expect(offer).toBeHidden();
  await ask.getByRole("button", { name: "Move to Personal" }).click();
  await page.mouse.move(5, 620);
  const close = page.getByRole("button", { name: "Close move" });
  await expect(close).toBeVisible();
  await expect(offer).toBeHidden();
  await expect(ask).toHaveCount(0);
  await page.waitForFunction("document.getAnimations().length === 0");
  const update = page.getByText("Update ready", { exact: true });
  await expect(update).toBeInViewport({ ratio: 1 });
  expect(
    await update.evaluate((node) =>
      node.checkVisibility({ opacityProperty: true }),
    ),
  ).toBe(true);
  await close.click();
  await expect(offer).toBeVisible();
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
});
