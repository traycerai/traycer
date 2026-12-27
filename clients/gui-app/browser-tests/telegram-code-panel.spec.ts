import { expect, test } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 700, height: 900 },
])
  test(`the code opened from Settings is whole and beside its button at ${String(viewport.width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto(fixture("telegram-code-panel"));
    const button = page.getByRole("button", { name: "Having trouble?" });
    await button.click();
    await page.getByRole("menuitem", { name: "Open again" }).click();
    const panel = page.getByRole("dialog", { name: "Telegram" });
    await expect(
      panel.getByText("Scan to create your Telegram bot"),
    ).toBeVisible();

    const settings = await boxOf(page.locator('[data-slot="dialog-content"]'));
    const pressed = await boxOf(button);
    await expect
      .poll(async () => {
        const box = await boxOf(panel);
        return pressed.x - (box.x + box.width);
      })
      .toBeCloseTo(8, 0);
    const box = await boxOf(panel);
    expect(box.x).toBeGreaterThanOrEqual(settings.x);
    expect(box.y).toBeGreaterThanOrEqual(settings.y);
    expect(box.y + box.height).toBeLessThanOrEqual(
      settings.y + settings.height,
    );
    await expect(
      panel.getByRole("img", { name: "Scan to create your Telegram bot" }),
    ).toBeInViewport({ ratio: 1 });
  });
