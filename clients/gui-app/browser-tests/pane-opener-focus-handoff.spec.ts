import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

const cases = [
  { title: "New Tab", chord: "ControlOrMeta+t" },
  { title: "split", chord: "ControlOrMeta+d" },
] as const;

declare global {
  interface Window {
    __releaseOpenerHandoff: () => void;
  }
}

function picker(page: Page): Locator {
  return page.getByTestId("handoff-surface").getByTestId("pane-opener");
}

function search(page: Page): Locator {
  return picker(page).locator('input[aria-label="Open into pane"]');
}

async function openHandoff(
  page: Page,
  state: "ready" | "establishing",
): Promise<void> {
  await page.goto(`${fixture("pane-opener-grid")}?handoff=${state}`);
  await expect(page.getByTestId("handoff-surface")).toHaveAttribute(
    "data-session",
    state,
  );
}

for (const entry of cases) {
  test(`${entry.title} preserves picker focus through a held handoff`, async ({
    page,
  }) => {
    await test.step("ready pane control", async () => {
      await openHandoff(page, "ready");
      await expect(picker(page)).toHaveCount(0);
      await page.keyboard.press(entry.chord);

      const input = search(page);
      await expect(input).toBeVisible();
      await expect(input).toBeFocused();
      await page.keyboard.type("ready-query");
      await expect(input).toHaveValue("ready-query");
    });

    await test.step("focus used during the held handoff remains with that control", async () => {
      await openHandoff(page, "establishing");
      await expect(picker(page)).toHaveCount(0);
      await page.keyboard.press(entry.chord);

      const surface = page.getByTestId("handoff-surface");
      const input = search(page);
      await expect(input).toBeVisible();
      await expect(
        input.locator("xpath=ancestor-or-self::*[@inert]").first(),
      ).toHaveAttribute("inert", "");
      await expect(input).not.toBeFocused();

      const control = page.getByTestId("focus-control");
      await control.click();
      await page.keyboard.type("kept");
      await expect(control).toHaveValue("kept");

      await page.evaluate(() => window.__releaseOpenerHandoff());
      await expect(surface).toHaveAttribute("data-session", "ready");
      await expect(control).toBeFocused();
      await page.keyboard.type("-focus");
      await expect(control).toHaveValue("kept-focus");
      await expect(input).toHaveValue("");
    });

    await test.step("the same mounted picker receives focus on readiness", async () => {
      await openHandoff(page, "establishing");
      await expect(picker(page)).toHaveCount(0);
      await page.keyboard.press(entry.chord);

      const surface = page.getByTestId("handoff-surface");
      const input = search(page);
      await expect(input).toBeVisible();
      await expect(
        input.locator("xpath=ancestor-or-self::*[@inert]").first(),
      ).toHaveAttribute("inert", "");
      await expect(input).not.toBeFocused();
      const inputNode = await input.elementHandle();

      await page.evaluate(() => window.__releaseOpenerHandoff());
      await expect(surface).toHaveAttribute("data-session", "ready");
      await expect(input).toBeVisible();
      await expect(
        input.locator("xpath=ancestor-or-self::*[@inert]"),
      ).toHaveCount(0);
      expect(
        await input.evaluate((node, original) => node === original, inputNode),
      ).toBe(true);
      await expect.soft(input).toBeFocused();

      await page.keyboard.type("handoff-query");
      await expect.soft(input).toHaveValue("handoff-query");
    });
  });
}
