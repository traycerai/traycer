import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// SETTINGS > SKILLS, IN REAL CHROME: the picker's button keeps to its name.
//
// The page lays its parts out in a flex column, with the picker sitting at
// the left of a wrapping flex row beside the New skills control. The picker's
// button must stay as wide as its name, at the column's left, and a name
// wider than the column must truncate inside the button instead of pushing
// past the page. Only real layout decides that, so the fixture is the real
// Settings (`settings-modal-only`) on its real Skills page: the dialog on a
// wide window, and the phone's own page, which has no rail beside the column.

const PANEL_BODY = "[data-settings-panel-body]";
// The pane a page too wide for it would scroll sideways.
const PANEL_PANE = "[data-settings-panel-pane]";

const PERSONAL_NAME = "Personal";
const PERSONAL_PICK = {
  kind: "environment",
  environment: {
    environmentId: "env-personal",
    name: PERSONAL_NAME,
    personal: true,
  },
};

// Wider than the widest column below, however the fonts fall.
const LONG_TASK_NAME =
  "Rewrite the release checklist so every environment's skills are reviewed before the nightly build runs, then follow up with each owner who has not signed the new rollout plan off yet";
const LONG_TASK_PICK = {
  kind: "task",
  taskId: "task-long-name",
  name: LONG_TASK_NAME,
  environment: {
    environmentId: "env-acme",
    name: "Acme",
    personal: false,
  },
};

const LAYOUTS = [
  {
    name: "Settings dialog at 1200 px",
    query: "kind=settings&section=skills&theme=dark",
    use: {
      viewport: { width: 1200, height: 800 },
      hasTouch: false,
      isMobile: false,
    },
  },
  {
    name: "phone Settings page at 390 px",
    query: "phone=1&path=/settings/skills&theme=dark",
    use: {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    },
  },
];

/** The wrapping flex row holding the picker's button and the New skills control. */
function pickerRowOf(button: Locator): Locator {
  return button.locator("..");
}

/** The flex column the page lays the picker row out in. */
function columnOf(button: Locator): Locator {
  return pickerRowOf(button).locator("..");
}

/**
 * Opens the real Skills page and hands it `pick` through the store the page
 * remembers its pick in, so the page draws the picker for it without a
 * sign-in or any read of the skill store.
 */
async function openSkillsPage(
  page: Page,
  query: string,
  pick: object,
  pickName: string,
): Promise<Locator> {
  await page.goto(`${fixture("settings-modal-only")}?${query}`);
  await page.waitForFunction("window.__settingsModalOnly?.ready === true");
  await page.evaluate(`(async () => {
    const { useSkillsPickStore } = await import("/src/stores/settings/skills-pick-store.ts");
    useSkillsPickStore.getState().setPick(${JSON.stringify(pick)});
  })()`);
  const button = page
    .locator(PANEL_BODY)
    .getByRole("button", { name: pickName });
  await expect(button).toBeVisible();
  // The picker sits in its flex row inside the page's flex column: if either
  // container changes layout, this test stops exercising the real geometry.
  await expect(pickerRowOf(button)).toHaveCSS("flex-direction", "row");
  await expect(columnOf(button)).toHaveCSS("flex-direction", "column");
  // The dialog scales in as it opens, and boxes read mid-scale are not the
  // ones it rests at. The phone's page has no dialog.
  const dialog = page.locator('[data-slot="dialog-content"]');
  if ((await dialog.count()) > 0) {
    await dialog.evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      ),
    );
  }
  await nextFrames(page, 2);
  return button;
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const sizes = await page.evaluate((paneSelector) => {
    const pane = document.querySelector(paneSelector);
    if (pane === null) throw new Error("The settings pane is not on the page");
    return {
      documentClientWidth: document.documentElement.clientWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      paneClientWidth: pane.clientWidth,
      paneScrollWidth: pane.scrollWidth,
    };
  }, PANEL_PANE);
  expect(sizes.documentScrollWidth).toBeLessThanOrEqual(
    sizes.documentClientWidth,
  );
  expect(sizes.paneScrollWidth).toBeLessThanOrEqual(sizes.paneClientWidth);
}

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({ ...layout.use, deviceScaleFactor: 1 });

    test("a short pick's button is as wide as its name, at the page's left", async ({
      page,
    }) => {
      const button = await openSkillsPage(
        page,
        layout.query,
        PERSONAL_PICK,
        PERSONAL_NAME,
      );
      const column = await boxOf(columnOf(button));
      const box = await boxOf(button);

      expect(box.x).toBeCloseTo(column.x, 0);
      // A stretched button fills the column; one as wide as "Personal" and
      // its icons is a fraction of it.
      expect(box.width).toBeLessThan(column.width / 2);
    });

    test("a very long pick's button stays inside the page's column with its name truncated", async ({
      page,
    }) => {
      const button = await openSkillsPage(
        page,
        layout.query,
        LONG_TASK_PICK,
        LONG_TASK_NAME,
      );
      const column = await boxOf(columnOf(button));
      const box = await boxOf(button);
      const label = await button
        .getByText(LONG_TASK_NAME, { exact: true })
        .evaluate((element) => ({
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
        }));

      expect(box.x).toBeCloseTo(column.x, 0);
      expect(box.x + box.width).toBeLessThanOrEqual(column.x + column.width);
      expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
      await expectNoSidewaysScroll(page);
    });
  });
}
