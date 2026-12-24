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

async function openLocal(
  page: Page,
  section: "providers" | "worktrees",
): Promise<void> {
  await open(page, "kind=settings&section=" + section + "&theme=dark");
  // The fixture lists Mac Studio without an environment.status answer.
  await page.evaluate(`(async () => {
      const { useSettingsEnvironmentPickStore } = await import("/src/stores/settings/settings-environment-pick-store.ts");
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: "fixture-host-studio",
        hostName: "Mac Studio",
      });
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

  test("the loading ring stays centered in the pane beside the Settings rail", async ({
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
    const pane = dialog.locator("[data-settings-panel-pane]");
    await expect(dialog.locator("[data-settings-sidebar]")).toBeVisible();
    // Both sides are read each time: the dialog's opening scale moves the pane.
    const expectCentred = async (): Promise<void> =>
      expect(async () => {
        expect(await centreOf(ring)).toEqual(await centreOf(pane));
      }).toPass();
    await expectCentred();
    const caption = await boxOf(status.getByText("Loading hosts…"));
    const icon = await boxOf(ring);
    expect(caption.y).toBeGreaterThan(icon.y + icon.height);
    await page.setViewportSize({ width: 1024, height: 700 });
    await expectCentred();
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

  test("Cursor switches between one line of tabs and the Section menu without losing the current edit", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 828, height: 936 });
    await openLocal(page, "providers");
    const modal = frame(page);
    const section = modal.getByRole("combobox", {
      name: "Section",
      exact: true,
    });
    const tabs = modal.getByRole("tablist");
    const account = modal.getByRole("tabpanel", { name: "Account" });
    const key = account.getByLabel("API key", { exact: true });
    await expect(section).toHaveText("Account");
    await expect(tabs).toHaveCount(0);
    await expect(key).toBeVisible();
    const keyBox = await key.boundingBox();
    const saveBox = await account
      .getByRole("button", { name: "Save" })
      .boundingBox();
    if (!keyBox || !saveBox) throw new Error("Missing API key editor");
    expect(keyBox.x + keyBox.width).toBeLessThanOrEqual(saveBox.x);
    const sectionBox = await section.boundingBox();
    const panelBox = await account.boundingBox();
    if (!sectionBox || !panelBox)
      throw new Error(
        "The provider navigation and editor must have layout boxes",
      );
    expect(sectionBox.y + sectionBox.height).toBeLessThanOrEqual(
      panelBox.y + 0.5,
    );
    await key.fill("sample draft");
    await page.setViewportSize({ width: 1720, height: 1000 });
    await expect(tabs).toBeVisible();
    await expect(section).toHaveCount(0);
    await expect(key).toHaveValue("sample draft");
    const rows = await tabs
      .getByRole("tab")
      .evaluateAll(
        (nodes) =>
          new Set(nodes.map((node) => node.getBoundingClientRect().top)).size,
      );
    expect(rows).toBe(1);
    const names = await tabs.getByRole("tab").allTextContents();
    expect(names).toHaveLength(8);
    await modal.getByRole("tab", { name: "Variables", exact: true }).click();
    await page.setViewportSize({ width: 884, height: 940 });
    await expect(section).toHaveText("Variables");
    await section.click();
    await expect(page.getByRole("option")).toHaveText(names);
    await page.getByRole("option", { name: "Account", exact: true }).click();
    await expect(key).toBeVisible();
    await expect(section).toHaveText("Account");
  });

  test("the Worktrees list ends at the bottom of the Settings pane", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1200 });
    await openLocal(page, "worktrees");
    const modal = frame(page);
    const list = modal.getByTestId("worktrees-virtual-scroll");
    await expect(modal.getByTestId("worktree-row")).toBeInViewport();
    await page.screenshot({
      path: test.info().outputPath("worktrees-list-height.png"),
    });
    // The gap is the insets of the tab body and the page.
    await expect(async () => {
      const pane = await boxOf(modal.locator("[data-settings-panel-pane]"));
      const box = await boxOf(list);
      const gap = pane.y + pane.height - (box.y + box.height);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(48);
    }).toPass({ timeout: 10_000 });

    // A window too short for the whole tab keeps a usable list to scroll to.
    await page.setViewportSize({ width: 1280, height: 480 });
    await expect(async () => {
      expect((await boxOf(list)).height).toBeGreaterThanOrEqual(480 * 0.4 - 1);
    }).toPass({ timeout: 10_000 });
    await modal.getByTestId("worktree-row").scrollIntoViewIfNeeded();
    await expect(modal.getByTestId("worktree-row")).toBeInViewport();
  });

  test("Settings modal opens a remembered Worktrees section as a Host tab", async ({
    page,
  }) => {
    await openLocal(page, "worktrees");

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

test.describe("a short window", () => {
  test.use({ viewport: { width: 1280, height: 330 }, deviceScaleFactor: 1 });

  test("the open section's row is scrolled clear of the Environment switcher", async ({
    page,
  }) => {
    await open(page, "kind=settings&section=layout");
    const row = page.getByTestId("settings-sidebar-item-layout");
    const switcher = page.locator("[data-settings-environment-switcher]");

    await expect(async () => {
      const rowBox = await boxOf(row);
      expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(
        (await boxOf(switcher)).y,
      );
    }).toPass();
  });

  test("no row shows under the held Environment switcher, at any window height", async ({
    page,
  }) => {
    await open(page, "kind=settings&section=general");
    const pane = page.locator("[data-settings-sidebar]");
    const switcher = page.locator("[data-settings-environment-switcher]");
    await expect(switcher).toBeVisible();
    for (const height of [330, 560, 832, 900]) {
      await page.setViewportSize({ width: 1280, height });
      await expect(async () => {
        const paneBox = await boxOf(pane);
        const switcherBox = await boxOf(switcher);
        expect(switcherBox.y + switcherBox.height).toBeCloseTo(
          paneBox.y + paneBox.height,
          0,
        );
      }).toPass({ timeout: 10_000 });
    }
  });
});

test.describe("a short window on a page of its own", () => {
  test.use({ viewport: { width: 1280, height: 330 }, deviceScaleFactor: 1 });

  test("a section opened with the list at its end is scrolled into view, above the switcher", async ({
    page,
  }) => {
    // The routed Settings page: its rows change the section, unlike the
    // modal fixture's.
    await open(page, "phone=1&path=/settings/layout");
    const pane = page.locator("[data-settings-sidebar]");
    const row = page.getByTestId("settings-sidebar-item-general");
    const switcher = page.locator("[data-settings-environment-switcher]");
    await expect(row).toBeAttached();
    await pane.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(row).not.toBeInViewport();

    // A click with no pointer, so nothing but the app scrolls the list.
    await row.dispatchEvent("click");

    await expect(row).toHaveClass(ACTIVE_ITEM);
    await expect(async () => {
      const rowBox = await boxOf(row);
      const paneBox = await boxOf(pane);
      expect(rowBox.y).toBeGreaterThanOrEqual(paneBox.y);
      expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(
        paneBox.y + paneBox.height,
      );
      expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(
        (await boxOf(switcher)).y,
      );
    }).toPass({ timeout: 10_000 });
  });
});

test.describe("the Appearance areas", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("keep the keyboard's focus as the tab row turns into a menu and back", async ({
    page,
  }) => {
    await open(page, "kind=settings&section=appearance");
    const tabs = page.getByRole("tablist", { name: "Appearance areas" });
    const selected = tabs.getByRole("tab", { selected: true });
    const menu = page.getByRole("combobox", { name: "Appearance area" });
    await selected.focus();

    await page.setViewportSize({ width: 780, height: 800 });
    await expect(menu).toBeFocused();

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(selected).toBeFocused();
  });

  test("hand the keyboard's focus to the menu at phone width and back", async ({
    page,
  }) => {
    await open(page, "kind=settings&section=appearance");
    const tabs = page.getByRole("tablist", { name: "Appearance areas" });
    const selected = tabs.getByRole("tab", { selected: true });
    const menu = page.getByRole("combobox", { name: "Appearance area" });
    await selected.focus();

    await page.setViewportSize({ width: 700, height: 800 });
    await expect(tabs).toHaveCount(0);
    await expect(menu).toBeFocused();

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(selected).toBeFocused();
  });

  test("leave a field's focus alone when the tabs return", async ({ page }) => {
    await open(page, "kind=settings&section=appearance");
    const tabs = page.getByRole("tablist", { name: "Appearance areas" });
    const menu = page.getByRole("combobox", { name: "Appearance area" });
    const search = page.getByLabel("Search settings", { exact: true });
    await tabs.getByRole("tab", { selected: true }).focus();

    await page.setViewportSize({ width: 700, height: 800 });
    await expect(menu).toBeFocused();
    await search.focus();

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(tabs).toBeVisible();
    await expect(search).toBeFocused();
  });

  test("focus the selected tab when they return under an open menu", async ({
    page,
  }) => {
    await open(page, "kind=settings&section=appearance");
    const tabs = page.getByRole("tablist", { name: "Appearance areas" });
    const selected = tabs.getByRole("tab", { selected: true });
    const menu = page.getByRole("combobox", { name: "Appearance area" });
    const area = await selected.textContent();
    await selected.focus();
    await page.setViewportSize({ width: 780, height: 800 });
    await expect(menu).toBeFocused();
    await menu.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 800 });

    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(selected).toBeFocused();
    await expect(selected).toHaveText(area ?? "");
  });

  test("hand the focus to the menu in Providers, whose phone window is laid out afresh", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1720, height: 1000 });
    await openLocal(page, "providers");
    const modal = frame(page);
    const selected = modal.getByRole("tablist").getByRole("tab", {
      selected: true,
    });
    const menu = modal.getByRole("combobox", { name: "Section", exact: true });
    await selected.focus();

    await page.setViewportSize({ width: 700, height: 1000 });
    await expect(menu).toBeFocused();

    await page.setViewportSize({ width: 1720, height: 1000 });
    await expect(selected).toBeFocused();
  });
});
