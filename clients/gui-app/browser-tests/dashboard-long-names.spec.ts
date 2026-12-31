import { expect, test, type Page } from "@playwright/test";
import { fixture, settledLayer } from "./support/fixtures.ts";

/** Noon of the fixture's last day, its `DASHBOARD_NOW`. */
const NOW = new Date("2026-12-21T12:00:00Z");
/** The page's `?names=long`. */
const LONG_NAME = "Find out why it scrolls ".repeat(5);

test.use({ timezoneId: "UTC" });

async function openTab(page: Page, tabId: string): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.goto(`${fixture("task-dashboard")}?open=${tabId}&names=long`);
  await page.getByRole("button", { name: "Open dashboard" }).click();
  await settledLayer(page, page.getByRole("dialog"));
}

/** What in the dialog scrolls sideways, or reaches past its right edge. */
async function wider(page: Page): Promise<readonly string[]> {
  return page.getByRole("dialog").evaluate((dialog) => {
    const edge = dialog.getBoundingClientRect().right;
    return [dialog, ...dialog.querySelectorAll("*")].flatMap((element) => {
      const { overflowX } = getComputedStyle(element);
      const scrolls =
        (overflowX === "auto" || overflowX === "scroll") &&
        element.scrollWidth > element.clientWidth + 1;
      const box = element.getBoundingClientRect();
      const past = box.width > 0 && box.right > edge + 1;
      return scrolls || past
        ? [`${element.tagName} ${element.textContent.slice(0, 40)}`]
        : [];
    });
  });
}

for (const width of [1440, 390]) {
  test.describe(`at ${String(width)} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    for (const tabId of ["overview", "usage"]) {
      test(`a 120-letter name ends in "…" in ${tabId}'s lists, which do not scroll sideways`, async ({
        page,
      }) => {
        await openTab(page, tabId);
        const list = page.getByTestId("dashboard-agents");
        await expect(list.getByText(LONG_NAME).first()).toBeVisible();
        if (tabId === "usage")
          await expect(
            page.getByRole("dialog").getByText(LONG_NAME),
          ).toHaveCount(2);

        expect(await wider(page)).toEqual([]);
      });
    }

    test('a 120-letter name ends in "…" in work by agent and the full list', async ({
      page,
    }) => {
      await openTab(page, "work");
      await expect(
        page.getByTestId("factory-recent-work-row").first(),
      ).toBeVisible();
      expect(await wider(page)).toEqual([]);

      await page
        .getByRole("button", { name: /^Show all/ })
        .first()
        .click();
      await expect(page.getByTestId("dashboard-all-work")).toBeVisible();
      expect(await wider(page)).toEqual([]);
    });
  });
}
