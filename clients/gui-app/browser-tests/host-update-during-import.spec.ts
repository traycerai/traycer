import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

test("a running import blocks the startup card's Update now through Escape", async ({
  page,
}) => {
  await page.goto(
    `${fixture("host-boot-family-gallery")}?face=narrator-update&blocking-migration=running`,
  );

  const startupCard = page.getByTestId("window-host-startup-card");
  const updateNow = startupCard.getByTestId("window-host-modal-update-host");
  const blockingDialog = page.getByTestId("migration-blocking-modal");
  await expect(startupCard).toBeVisible({ timeout: 2_000 });
  await expect(updateNow).toBeVisible({ timeout: 2_000 });
  await expect(updateNow).toBeEnabled({ timeout: 2_000 });
  await expect(blockingDialog).toBeVisible({ timeout: 2_000 });

  await page.keyboard.press("Escape");
  await expect(blockingDialog).toBeVisible({ timeout: 2_000 });
  expect(
    await updateNow.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return Boolean(
        document
          .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          ?.closest(
            '[data-testid="migration-blocking-modal"],[data-testid="migration-blocking-overlay"]',
          ),
      );
    }),
  ).toBe(true);
});
