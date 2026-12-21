import { expect, test, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __settingsModalOnly?: { readonly ready: true };
  }
}

// On a window wider than a phone, both Settings and History have promotion
// buttons. The phone keeps the full-screen Settings page, a list of sections
// at /settings. The surfaces are the real ones (see
// `src/__tests__/browser/settings-modal-only.tsx`); each test saves its
// screenshot before it asserts.

const ACTIVE_ITEM = /(^|\s)bg-accent(\s|$)/;

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("settings-modal-only")}?${query}`);
  await page.waitForFunction(() => window.__settingsModalOnly?.ready === true);
}

// The fixture has no cloud session. Personal holds the first environment
// read pending while the real Settings surface and sidebar stay mounted.
async function pickPersonal(page: Page): Promise<void> {
  await page.evaluate(`(async () => {
    const { useSettingsEnvironmentPickStore } = await import("/src/stores/settings/settings-environment-pick-store.ts");
    useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
  })()`);
}

function frame(page: Page) {
  return page.locator('[data-slot="dialog-content"]');
}

function titleBar(page: Page) {
  return page.locator('[data-slot="dialog-content"] > header');
}

test.describe("desktop window", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("the loading ring stays centered on the whole Settings dialog", async ({
    page,
  }) => {
    await open(page, "kind=settings&section=host");
    await pickPersonal(page);
    const dialog = frame(page);
    const status = dialog
      .getByRole("status")
      .filter({ hasText: "Loading hosts…" });
    const ring = status.locator("svg");
    await expect(ring).toBeVisible();
    await expect(dialog.locator("[data-settings-sidebar]")).toBeVisible();
    await expect
      .poll(async () => centreOf(ring))
      .toEqual(await centreOf(dialog));
    const caption = await boxOf(status.getByText("Loading hosts…"));
    const icon = await boxOf(ring);
    expect(caption.y).toBeGreaterThan(icon.y + icon.height);
    await page.setViewportSize({ width: 1024, height: 700 });
    await expect
      .poll(async () => centreOf(ring))
      .toEqual(await centreOf(dialog));
  });

  for (const theme of ["dark", "light"] as const) {
    test(`Settings title bar has Close and an Open as tab button (${theme})`, async ({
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
      ).toBeVisible();
    });
  }

  for (const theme of ["dark", "light"] as const) {
    test(`History title bar has Close and an Open as tab button (${theme})`, async ({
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
      ).toBeVisible();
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

  test("Settings modal opens a remembered Worktrees section as a Host tab", async ({
    page,
  }) => {
    await open(page, "kind=settings&section=worktrees&theme=dark");
    // The fixture lists Mac Studio without an environment.status answer.
    // Supply its Local pick and let the remembered section choose the tab.
    await page.evaluate(`(async () => {
      const { useSettingsEnvironmentPickStore } = await import("/src/stores/settings/settings-environment-pick-store.ts");
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: "fixture-host-studio",
        hostName: "Mac Studio",
      });
    })()`);

    const modal = frame(page);
    await expect(
      modal.getByRole("heading", { name: "Host", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(
      modal.getByRole("tab", {
        name: "Worktrees",
        exact: true,
        selected: true,
      }),
    ).toBeVisible();
    await expect(
      modal
        .getByRole("tabpanel", { name: "Worktrees", exact: true })
        .getByRole("button", { name: "Refresh worktrees" }),
    ).toBeVisible();
    await expect(modal.getByTestId("worktree-row")).toBeInViewport();
    await page.screenshot({
      path: test.info().outputPath("settings-section-worktrees.png"),
    });
    await expect(modal.getByTestId("settings-sidebar-item-host")).toHaveClass(
      ACTIVE_ITEM,
    );
    await expect(
      modal.getByTestId("settings-sidebar-item-worktrees"),
    ).toHaveCount(0);
    await expect(
      modal.getByTestId("settings-sidebar-item-general"),
    ).not.toHaveClass(ACTIVE_ITEM);
  });

  test("Settings modal shows the appearance section", async ({ page }) => {
    await open(page, "kind=settings&section=appearance&theme=dark");
    await expect(
      frame(page).getByRole("heading", { name: "Appearance", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("settings-section-appearance.png"),
    });
    await expect(
      page.getByTestId("settings-sidebar-item-appearance"),
    ).toHaveClass(ACTIVE_ITEM);
    await expect(
      page.getByTestId("settings-sidebar-item-general"),
    ).not.toHaveClass(ACTIVE_ITEM);
  });
});

test.describe("phone window", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  });

  test("the loading ring centers in the phone section without a rail", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "phone=1&path=/settings/mcp-servers");
    await pickPersonal(page);
    const surface = page.locator("[data-settings-touch-scope]");
    const ring = surface
      .getByRole("status")
      .filter({ hasText: "Loading connectors…" })
      .locator("svg");
    await expect(ring).toBeVisible();
    expect(await centreOf(ring)).toEqual(await centreOf(surface));
    await expect(ring).toHaveCSS("transform", "none");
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
