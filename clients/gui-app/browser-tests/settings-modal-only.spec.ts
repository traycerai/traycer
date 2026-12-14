import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __settingsModalOnly?: { readonly ready: true };
  }
}

// On a window wider than a phone, Settings is only the modal: its title bar
// has no "Open Settings as a tab" button, while History's modal keeps its own.
// The phone keeps the full-screen Settings page, a list of sections at
// /settings. The surfaces are the real ones (see
// `src/__tests__/browser/settings-modal-only.tsx`); each test saves its
// screenshot before it asserts.

const ACTIVE_ITEM = /(^|\s)bg-accent(\s|$)/;

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("settings-modal-only")}?${query}`);
  await page.waitForFunction(() => window.__settingsModalOnly?.ready === true);
}

function frame(page: Page) {
  return page.locator('[data-slot="dialog-content"]');
}

function titleBar(page: Page) {
  return page.locator('[data-slot="dialog-content"] > header');
}

test.describe("desktop window", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  for (const theme of ["dark", "light"] as const) {
    test(`Settings title bar has Close and no tab button (${theme})`, async ({
      page,
    }) => {
      await open(page, `kind=settings&section=general&theme=${theme}`);
      await expect(titleBar(page)).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath(`settings-header-${theme}.png`),
      });
      await titleBar(page).screenshot({
        path: test.info().outputPath(`settings-header-${theme}-bar.png`),
      });
      await expect(
        page.getByTestId("system-tab-modal-close-settings"),
      ).toBeVisible();
      await expect(
        page.getByTestId("system-tab-modal-promote-settings"),
      ).toHaveCount(0);
    });
  }

  for (const theme of ["dark", "light"] as const) {
    test(`History title bar has Close and no tab button (${theme})`, async ({
      page,
    }) => {
      await open(page, `kind=history&theme=${theme}`);
      await expect(titleBar(page)).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath(`history-header-${theme}.png`),
      });
      await titleBar(page).screenshot({
        path: test.info().outputPath(`history-header-${theme}-bar.png`),
      });
      await expect(
        page.getByTestId("system-tab-modal-close-history"),
      ).toBeVisible();
      await expect(
        page.getByTestId("system-tab-modal-promote-history"),
      ).toHaveCount(0);
    });
  }

  test("A History link's search and scope open in the modal", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("history-link-search-scope")}?kind=history&theme=dark&historyQuery=deploy&historyScope=tasks`,
    );
    await page.waitForFunction(
      () => window.__settingsModalOnly?.ready === true,
    );
    await expect(frame(page).getByRole("searchbox")).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("history-link-search-scope.png"),
    });
    await expect(frame(page).getByRole("searchbox")).toHaveValue("deploy");
    await expect(
      frame(page).getByRole("tab", { name: "Tasks" }),
    ).toHaveAttribute("aria-selected", "true");
  });

  for (const section of [
    { id: "worktrees", heading: "Worktrees" },
    { id: "appearance", heading: "Appearance" },
  ]) {
    test(`Settings modal shows the ${section.id} section`, async ({ page }) => {
      await open(page, `kind=settings&section=${section.id}&theme=dark`);
      await expect(
        frame(page).getByRole("heading", {
          name: section.heading,
          exact: true,
        }),
      ).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath(`settings-section-${section.id}.png`),
      });
      await expect(
        page.getByTestId(`settings-sidebar-item-${section.id}`),
      ).toHaveClass(ACTIVE_ITEM);
      await expect(
        page.getByTestId("settings-sidebar-item-general"),
      ).not.toHaveClass(ACTIVE_ITEM);
    });
  }
});

test.describe("phone window", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  });

  test("Settings is a full-screen list of sections", async ({ page }) => {
    await open(page, "phone=1&path=/settings&theme=dark");
    await expect(
      page.getByTestId("settings-sidebar-item-general"),
    ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("phone-settings-list.png"),
    });
    for (const id of ["general", "appearance", "keybindings"]) {
      await expect(
        page.getByTestId(`settings-sidebar-item-${id}`),
      ).toBeVisible();
    }
    await expect(frame(page)).toHaveCount(0);
    await expect(
      page.getByTestId("system-tab-modal-close-settings"),
    ).toHaveCount(0);
  });
});
