import { expect, test, type Locator, type Page } from "@playwright/test";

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
  await pickLocal(page);
}

// The fixture lists Mac Studio without an environment.status answer.
async function pickLocal(page: Page): Promise<void> {
  await page.evaluate(`(async () => {
      const { useSettingsEnvironmentPickStore } = await import("/src/stores/settings/settings-environment-pick-store.ts");
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: "fixture-host-studio",
        hostName: "Mac Studio",
      });
    })()`);
}

// A resize moves the dialog through a transition; boxes read before it ends
// are of neither size.
async function settleAnimations(target: Locator): Promise<void> {
  await target.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished),
    );
  });
}

/** How far the Settings pane itself scrolls. */
async function paneOverflow(surface: Locator): Promise<number> {
  return surface
    .locator("[data-settings-panel-pane]")
    .evaluate((element) => element.scrollHeight - element.clientHeight);
}

async function openCleanupHistory(page: Page): Promise<void> {
  await page.evaluate(`(async () => {
    const { useWorktreeCleanupViewStore } = await import("/src/stores/settings/worktree-cleanup-view-store.ts");
    useWorktreeCleanupViewStore.getState().openHistory(null);
  })()`);
}

/** The list keeps 40% of the window, and the pane scrolls to reach its row. */
async function expectScrollableList(
  surface: Locator,
  windowHeight: number,
): Promise<void> {
  const list = surface.getByTestId("worktrees-virtual-scroll");
  expect((await boxOf(list)).height).toBeGreaterThanOrEqual(
    windowHeight * 0.4 - 1,
  );
  expect(await paneOverflow(surface)).toBeGreaterThan(0);
  const row = surface.getByTestId("worktree-row");
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport();
}

function frame(page: Page) {
  return page.locator('[data-slot="dialog-content"]');
}

function titleBar(page: Page) {
  return page.locator('[data-slot="dialog-content"] > header');
}

test.describe("desktop window", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("a narrow local Hosts row fits its unknown-platform label", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 990, height: 840 });
    await openLocal(page, "worktrees");

    const row = page.getByTestId("settings-sidebar-item-host");
    const title = row.getByText("Host", { exact: true });
    const meta = row.getByTestId("settings-hosts-sidebar-meta");
    await expect(title).toBeVisible();
    await expect(meta).toHaveText("This computer");

    const bounds = await boxOf(row);
    for (const part of [title, meta]) {
      const box = await boxOf(part);
      expect(box.x).toBeGreaterThanOrEqual(bounds.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(
        bounds.x + bounds.width + 0.5,
      );
      expect(
        await part.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
  });

  test("Connect a computer on Manage opens one dialog at 390px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await open(page, "kind=settings&section=environments&theme=dark");
    await pickPersonal(page);
    await page.getByRole("button", { name: "Connect a computer" }).click();
    await expect(page.getByTestId("add-host-dialog")).toBeVisible();
  });

  test("Connect a computer stays open across the Settings breakpoint", async ({
    page,
  }) => {
    await open(page, "kind=settings&section=environments&theme=dark");
    await pickPersonal(page);
    await page.getByRole("button", { name: "Connect a computer" }).click();
    const dialog = page.getByTestId("add-host-dialog");
    const homebrew = dialog.getByRole("tab", { name: "Homebrew" });
    await homebrew.click();
    for (const width of [767, 768]) {
      await page.setViewportSize({ width, height: 800 });
      const sidebar = page.locator("[data-settings-sidebar]");
      if (width < 768) await expect(sidebar).toBeHidden();
      else await expect(sidebar).toBeVisible();
      await expect(dialog).toBeVisible();
      await expect(homebrew).toHaveAttribute("aria-selected", "true");
    }
  });

  test("Personal keeps its name and current check in narrow environment lists", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 990, height: 840 });
    await open(page, "kind=settings&section=environments&theme=dark");
    await pickPersonal(page);

    const row = page.getByTestId("environments-row-personal");
    const title = row.getByText("Personal", { exact: true });
    const subtitle = row.getByText("Individual", { exact: true });
    const current = row.getByLabel("Current environment");
    await expect(row).toBeVisible();
    await expect(row.getByText("This computer", { exact: true })).toBeVisible();
    await expect(title).toBeVisible();
    await expect(subtitle).toBeVisible();
    await expect(current).toBeVisible();

    for (const width of [990, 1180]) {
      await page.setViewportSize({ width, height: 840 });
      await settleAnimations(frame(page));
      const rowBox = await boxOf(row);
      for (const part of [title, subtitle, current]) {
        const box = await boxOf(part);
        expect(box.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(
          rowBox.x + rowBox.width + 0.5,
        );
        expect(
          await part.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  test("Finish moving leaves room for the computer name in a narrow list", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 840 });
    await open(
      page,
      "kind=settings&section=environments&finishMoving=1&theme=dark",
    );

    const row = page.getByTestId("environments-row-local-fixture-host-studio");
    const group = row.locator("..");
    const name = row.getByText("Studio", { exact: true });
    const finish = group.getByRole("button", { name: "Finish moving" });
    await expect(name).toBeVisible();
    await expect(finish).toHaveText("Finish moving");

    for (const width of [800, 990, 1180, 1280]) {
      await page.setViewportSize({ width, height: 840 });
      await settleAnimations(frame(page));
      const groupBox = await boxOf(group);
      const nameBox = await boxOf(name);
      const finishBox = await boxOf(finish);
      for (const part of [name, finish]) {
        expect(
          await part.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
      for (const box of [nameBox, finishBox]) {
        expect(box.x).toBeGreaterThanOrEqual(groupBox.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(
          groupBox.x + groupBox.width + 0.5,
        );
      }
      expect(finishBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height);
    }
  });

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

  test("A History link's search opens in the modal", async ({ page }) => {
    await page.goto(
      `${fixture("history-link-search")}?kind=history&theme=dark&historyQuery=deploy`,
    );
    await page.waitForFunction(
      () => window.__settingsModalOnly?.ready === true,
    );
    await expect(frame(page).getByRole("searchbox")).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("history-link-search.png"),
    });
    await expect(frame(page).getByRole("searchbox")).toHaveValue("deploy");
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
    expect(keyBox.y + keyBox.height).toBeLessThanOrEqual(saveBox.y);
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
    expect(names).toHaveLength(7);
    await modal.getByRole("tab", { name: "Env", exact: true }).click();
    await page.setViewportSize({ width: 884, height: 940 });
    await expect(section).toHaveText("Env");
    await section.click();
    await expect(page.getByRole("option")).toHaveText(names);
    await page.getByRole("option", { name: "Account", exact: true }).click();
    await expect(key).toBeVisible();
    await expect(section).toHaveText("Account");
  });

  test("Enter on the Cursor provider row focuses the Section control when tabs overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 828, height: 936 });
    await openLocal(page, "providers");
    const modal = frame(page);
    const cursor = modal.locator('[data-settings-provider-id="cursor"]');
    const section = modal.getByRole("combobox", {
      name: "Section",
      exact: true,
    });
    await cursor.focus();
    await page.keyboard.press("Enter");
    await expect(section).toBeVisible();
    await expect(section).toBeFocused();
  });

  test("the Worktrees list ends at the bottom of the Settings pane", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1200 });
    await openLocal(page, "worktrees");
    const modal = frame(page);
    const list = modal.getByTestId("worktrees-virtual-scroll");
    await expect(modal.getByTestId("worktree-row")).toBeInViewport();
    await settleAnimations(modal);
    await page.screenshot({
      path: test.info().outputPath("worktrees-list-height.png"),
    });
    // The gap is the page's bottom inset.
    const pane = await boxOf(modal.locator("[data-settings-panel-pane]"));
    const box = await boxOf(list);
    const gap = pane.y + pane.height - (box.y + box.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(48);

    // A window too short for the whole page keeps a usable list to scroll to.
    await page.setViewportSize({ width: 1280, height: 480 });
    await settleAnimations(modal);
    await expectScrollableList(modal, 480);
  });

  test("a long cleanup history scrolls under its back button", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openLocal(page, "worktrees");
    const modal = frame(page);
    await expect(modal.getByTestId("worktree-row")).toBeInViewport();
    await openCleanupHistory(page);
    await settleAnimations(modal);
    const rows = modal.getByTestId("worktree-cleanup-history-runs");
    await rows.getByRole("button").last().scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("worktrees-cleanup-history.png"),
    });
    await expect(rows.getByRole("button").last()).toBeInViewport();
    await expect(
      modal.getByRole("button", { name: "Back to worktrees" }),
    ).toBeInViewport();
    expect(await paneOverflow(modal)).toBe(0);

    await page.setViewportSize({ width: 1280, height: 480 });
    await settleAnimations(modal);
    const history = modal.getByTestId("worktree-cleanup-history-scroll");
    expect((await boxOf(history)).height).toBeGreaterThanOrEqual(480 * 0.4 - 1);
  });

  test("Settings modal opens Worktrees as its own page", async ({ page }) => {
    await openLocal(page, "worktrees");

    const modal = frame(page);
    await expect(
      modal.getByRole("heading", { name: "Worktrees", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(
      modal.getByRole("button", { name: "Refresh worktrees" }),
    ).toBeVisible();
    await expect(modal.getByTestId("worktree-row")).toBeInViewport();
    await page.screenshot({
      path: test.info().outputPath("settings-section-worktrees.png"),
    });
    await expect(
      modal.getByTestId("settings-sidebar-item-worktrees"),
    ).toHaveClass(ACTIVE_ITEM);
    await expect(
      modal.getByTestId("settings-sidebar-item-host"),
    ).not.toHaveClass(ACTIVE_ITEM);
  });

  test("Settings modal shows the appearance section", async ({ page }) => {
    await open(page, "kind=settings&section=appearance&theme=dark");
    await expect(
      frame(page).getByRole("heading", {
        name: "Appearance",
        exact: true,
      }),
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

  test("a short window scrolls the Worktrees page to a usable list", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 560 });
    await open(page, "phone=1&path=/settings/worktrees&theme=dark");
    await pickLocal(page);
    const surface = page.locator("[data-settings-touch-scope]");
    await expect(surface.getByTestId("worktree-row")).toBeAttached();
    await page.screenshot({
      path: test.info().outputPath("phone-worktrees-short.png"),
    });
    await expectScrollableList(surface, 560);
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
