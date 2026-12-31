import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { setInsets } from "./support/viewport-insets.ts";

async function hitAtCentre(control: Locator): Promise<boolean> {
  const point = await centreOf(control);
  return control.evaluate(
    (element, centre) =>
      element.contains(document.elementFromPoint(centre.x, centre.y)),
    point,
  );
}

async function settled(dialog: Locator): Promise<void> {
  await dialog.evaluate(async (element) => {
    await document.fonts.ready;
    // A viewport update can cancel the dialog's opening transition.
    await Promise.allSettled(
      element.getAnimations().map((animation) => animation.finished),
    );
  });
}

async function expectFooterHitTargets(page: Page): Promise<void> {
  const controls = [
    page.getByRole("checkbox", { name: "Auto-close on done in the future" }),
    page.getByRole("link", { name: "Learn more" }),
    page.getByRole("button", { name: "Done" }),
  ];
  for (const control of controls) {
    await expect(control).toBeVisible();
    expect(await hitAtCentre(control)).toBe(true);
  }
}

/** `view` scrolls to its end with the wheel, and the footer stays in reach. */
async function scrollToEnd(page: Page, view: Locator): Promise<void> {
  await view.evaluate((element) => {
    element.scrollTop = 0;
  });
  const dimensions = await view.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(dimensions.clientHeight).toBeLessThan(dimensions.scrollHeight);
  const viewBounds = await boxOf(view);
  await page.mouse.move(viewBounds.x + viewBounds.width / 2, viewBounds.y + 8);
  await page.mouse.wheel(0, 2000);
  await expect
    .poll(() =>
      view.evaluate((element) => element.scrollTop + element.clientHeight),
    )
    .toBeGreaterThanOrEqual(
      await view.evaluate((element) => element.scrollHeight),
    );
  await nextFrames(page, 2);
  await expectFooterHitTargets(page);
}

async function openShort(
  page: Page,
  viewport: { width: number; height: number },
): Promise<Locator> {
  await page.goto(fixture("migration-lesson-short-screen"));
  const dialog = page.getByRole("dialog", {
    name: "What changed in old tasks",
  });
  await expect(dialog).toBeVisible();
  await page.setViewportSize(viewport);
  await settled(dialog);
  return dialog;
}

test("844×390 keeps lesson controls hit-testable while its view scrolls", async ({
  page,
}) => {
  const dialog = await openShort(page, { width: 844, height: 390 });
  const view = dialog
    .getByRole("heading", { name: "Before" })
    .locator("xpath=ancestor::div[contains(@class, 'overflow-y-auto')][1]");
  const beforeTests = page
    .getByRole("group", { name: "Before" })
    .first()
    .getByRole("button", { name: "Webhook tests" });
  const nowTests = page
    .getByRole("group", { name: "Now" })
    .first()
    .getByRole("button", { name: "Webhook tests" });
  await beforeTests.click();
  await expect(beforeTests).toHaveAttribute("aria-pressed", "true");
  await expect(nowTests).toHaveAttribute("aria-pressed", "true");
  await expectFooterHitTargets(page);

  await scrollToEnd(page, view);

  const innerList = nowTests.locator(
    "xpath=ancestor::div[contains(@class, 'overflow-y-auto')][1]",
  );
  const listPoint = await centreOf(innerList);
  await page.mouse.move(listPoint.x, listPoint.y);
  await page.mouse.wheel(0, 2000);
  const refund = page
    .getByRole("group", { name: "Now" })
    .getByRole("button", { name: "Refund edge cases" });
  await expect(refund).toBeInViewport();
  const point = await centreOf(refund);
  await page.mouse.click(point.x, point.y);
  await expect(refund).toHaveAttribute("aria-pressed", "true");
});

test("320×568 keeps lesson controls hit-testable while its window scrolls", async ({
  page,
}) => {
  const dialog = await openShort(page, { width: 320, height: 568 });
  const now = dialog.getByRole("tabpanel", { name: "Now" });
  await dialog.getByRole("tab", { name: "Before" }).click();
  await dialog
    .getByRole("tabpanel", { name: "Before" })
    .getByRole("button", { name: "Webhook tests" })
    .click();
  await expect(
    now.getByRole("button", { name: "Webhook tests" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expectFooterHitTargets(page);

  await scrollToEnd(page, dialog);
  const refund = now.getByRole("button", { name: "Refund edge cases" });
  await expect(refund).toBeInViewport();
  await refund.click();
  await expect(refund).toHaveAttribute("aria-pressed", "true");
});

test("the lesson view does not scroll on a tall screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("migration-lesson-short-screen"));
  const dialog = page.getByRole("dialog", {
    name: "What changed in old tasks",
  });
  await expect(dialog).toBeVisible();
  await settled(dialog);
  const view = page
    .getByRole("heading", { name: "Before" })
    .locator("xpath=ancestor::div[contains(@class, 'overflow-y-auto')][1]");
  const dimensions = await view.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(dimensions.scrollHeight).toBeLessThanOrEqual(dimensions.clientHeight);
});

test("the lesson window stays out of the sensor area on a landscape phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(fixture("migration-lesson-short-screen"));
  const dialog = page.getByRole("dialog", {
    name: "What changed in old tasks",
  });
  await expect(dialog).toBeVisible();
  await setInsets(page, { top: 0, left: 47, right: 0 });
  await settled(dialog);
  const bounds = await boxOf(dialog);
  expect(bounds.x).toBeGreaterThanOrEqual(47);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(844);
});
