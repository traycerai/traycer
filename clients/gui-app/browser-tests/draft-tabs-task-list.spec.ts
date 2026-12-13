import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { openDrawer, MODES } from "./support/mobile-drawer.ts";

// The Tasks list of a person upgrading with several stored drafts open (some
// with text) and Settings and History open: the side column on a desktop
// window and the phone's drawer. Each is also saved as a screenshot
// (`DRAFT_TABS_SHOTS` names the folder) so the list can be read by eye.

const SHOTS = process.env.DRAFT_TABS_SHOTS ?? null;

async function save(page: Page, name: string): Promise<void> {
  if (SHOTS !== null) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** The ids of the tabs the list draws as rows, in order. */
async function rowIds(list: Locator): Promise<string[]> {
  return list
    .locator('[data-testid^="tab-"]:not([data-testid^="tab-close"])')
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        const id = element.getAttribute("data-testid");
        return id !== null && /^tab-(epic|draft|settings|history)/.test(id)
          ? [id]
          : [];
      }),
    );
}

function expectOneDraftAndNoSystemTabs(ids: readonly string[]): void {
  expect(ids.filter((id) => id.startsWith("tab-draft"))).toHaveLength(1);
  expect(ids.filter((id) => /^tab-(settings|history)/.test(id))).toEqual([]);
  expect(ids.filter((id) => id.startsWith("tab-epic")).length).toBeGreaterThan(
    0,
  );
}

test.describe("side column at 1280x800", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("lists the tasks and the one draft, not Settings or History", async ({
    page,
  }) => {
    await page.goto(`${fixture("side-tab-strip")}?edge=left&drafts=1`);
    await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
    await nextFrames(page, 6);
    await save(page, "after-1280");

    expectOneDraftAndNoSystemTabs(await rowIds(page.locator("body")));
  });
});

test.describe("phone drawer at 390x844", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

  test("lists the tasks and the one draft, not Settings or History", async ({
    page,
  }) => {
    await openDrawer(page, MODES[0], "drafts=1&tasks=6");
    await save(page, "after-390");

    expectOneDraftAndNoSystemTabs(
      await rowIds(page.getByTestId("mobile-task-list")),
    );
  });
});
