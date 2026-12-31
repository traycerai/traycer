import { expect, test, type Page } from "@playwright/test";

import { expectBotsMenuLayout } from "./support/bots-menu.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";
import {
  TASK_COLUMN_USE,
  animationsEnded,
  cancelSweepDialogAndRestoreMore,
  chooseMenuItemWithKeyboard,
  closeDialogAndRestoreMore,
  expectDialogSettled,
  openColumn,
  setCollapsed,
  shot,
} from "./support/task-column.ts";

test.use(TASK_COLUMN_USE);

test.describe("column header menu and status dot", () => {
  test("at default width shows only the task name and More, and reaches Usage and Clean up worktrees through the menu", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(false);
    });

    const more = page.getByTestId("task-panel-more");
    await expect(more).toBeVisible();
    await expect(more).toHaveAccessibleName("More");
    await expect(page.getByTestId("task-column-header-icons")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Usage", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Office", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Clean up worktrees", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByTestId("epic-sweep-icon-count")).toHaveCount(0);

    // Usage opens after the menu has closed and returned focus to More.
    await chooseMenuItemWithKeyboard(page, "epic-usage-menu-item");
    await expectDialogSettled(page);
    await closeDialogAndRestoreMore(page);

    // Clean up worktrees is in the menu (disabled when the task has no worktrees).
    await more.click();
    await expect(page.getByRole("menu")).toBeVisible();
    const sweepItem = page.getByTestId("epic-sweep-menu-item");
    await expect(sweepItem).toBeVisible();
    await expect(sweepItem).toHaveAttribute("aria-disabled", "true");
    await expect(
      sweepItem.locator('[data-slot="dropdown-menu-shortcut"]'),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(more).toBeFocused();

    // Office left the task menu; the Bots heading owns its replacement.
    await more.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(
      page.getByTestId("epic-sidebar-more-open-comm-graph"),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    const botsMore = page.getByTestId("task-panel-bots-more");
    await expect(botsMore).toBeVisible();
    await botsMore.click();
    await expect(
      page.getByRole("menuitem", { name: "Workers in 3D" }),
    ).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Office" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Office" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__taskColumnProbe
              ?.openedTiles()
              .some((tile) => tile.startsWith("comm-graph:")) ?? false,
        ),
      )
      .toBe(true);
  });

  for (const collapsed of [false, true]) {
    test(`keeps the open menu's rows in place while a change saves and syncs (collapsed: ${collapsed})`, async ({
      page,
    }) => {
      await openColumn(page);
      await setCollapsed(page, collapsed);
      await page.evaluate(() => {
        window.__taskColumnProbe?.setSaving(true);
      });
      await page.getByTestId("task-panel-more").click();
      const status = page.getByTestId("epic-connection-status");
      await expect(status).toHaveText("Saving changes");
      await animationsEnded(page);

      // Every frame from the save to the settled claim, which comes later.
      const seen = await page.evaluate(async () => {
        const line = document.querySelector(
          '[data-testid="epic-connection-status"]',
        );
        const row = document.querySelector(
          '[data-testid="epic-usage-menu-item"]',
        );
        if (line === null || row === null) throw new Error("no menu rows");
        const tops = new Set([row.getBoundingClientRect().top]);
        window.__taskColumnProbe?.setSaving(false);
        while (!line.textContent.startsWith("All changes synced")) {
          await new Promise(requestAnimationFrame);
          tops.add(row.getBoundingClientRect().top);
        }
        return { tops: [...tops], text: line.textContent };
      });
      expect(seen.text).toBe("All changes synced");
      expect(seen.tops).toHaveLength(1);
    });
  }

  test("opens Pending changes from the menu by keyboard and restores focus on close", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(false);
      window.__taskColumnProbe?.setPendingChange(true);
    });

    await chooseMenuItemWithKeyboard(page, "epic-write-commands-menu-item");
    await expectDialogSettled(page);
    await closeDialogAndRestoreMore(page);
  });

  test("shows the cleanup count and restores focus after its dialog closes", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(async () => {
      window.__taskColumnProbe?.setWarningStatus(false);
      await window.__taskColumnProbe?.setWorktrees(3);
    });

    await page.getByTestId("task-panel-more").click();
    await expect(page.getByRole("menu")).toBeVisible();
    const sweepItem = page.getByTestId("epic-sweep-menu-item");
    const count = sweepItem.locator('[data-slot="dropdown-menu-shortcut"]');
    await expect(sweepItem).toBeVisible();
    await expect(sweepItem).not.toHaveAttribute("aria-disabled", "true");
    await expect(count).toHaveText("3");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.getByTestId("task-panel-more")).toBeFocused();

    await chooseMenuItemWithKeyboard(page, "epic-sweep-menu-item");
    await expectDialogSettled(page);
    await cancelSweepDialogAndRestoreMore(page);
  });

  test("shows the four dot states (none, amber, red, grey) with matching accessible names", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(false);
    });

    const more = page.getByTestId("task-panel-more");
    const dot = page.getByTestId("task-panel-more-status");

    // Calm: no dot, named "More".
    await expect(dot).toHaveCount(0);
    await expect(more).toHaveAccessibleName("More");

    // Amber (warning).
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(true);
    });
    await expect(dot).toBeVisible();
    await expect(dot).toHaveClass(/bg-warning/);
    await expect(more).toHaveAccessibleName("More: Reconnecting…");

    // Red (danger) via a rejected write command.
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(false);
      window.__taskColumnProbe?.setRejectedChange(true);
    });
    await expect(dot).toBeVisible();
    await expect(dot).toHaveClass(/bg-destructive/);
    await expect(more).toHaveAccessibleName("More: Change not saved");

    // Grey (activity) via a held failed move while calm.
    await page.evaluate(() => {
      window.__taskColumnProbe?.setRejectedChange(false);
      window.__taskColumnProbe?.setWarningStatus(false);
      window.__taskColumnProbe?.setReparentFailure(true);
    });
    await expect(dot).toBeVisible();
    await expect(dot).toHaveClass(/bg-muted-foreground/);
    await expect(more).toHaveAccessibleName("More: 1 pending change");

    // Back to calm.
    await page.evaluate(() => {
      window.__taskColumnProbe?.setReparentFailure(false);
    });
    await expect(dot).toHaveCount(0);
    await expect(more).toHaveAccessibleName("More");
  });

  test("opens by keyboard, moves between items with ArrowDown, and returns focus to More on Escape", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setPendingChange(true);
    });

    const more = page.getByTestId("task-panel-more");
    await more.focus();
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");

    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();

    const focusedMenuItem = () =>
      page.evaluate(() => {
        return document.activeElement?.getAttribute("data-testid") ?? null;
      });

    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.getAttribute("role") ?? null,
        ),
      )
      .toBe("menuitem");
    const firstHighlighted = await focusedMenuItem();
    expect(firstHighlighted).not.toBeNull();

    await page.keyboard.press("ArrowDown");
    await expect.poll(focusedMenuItem).not.toBe(firstHighlighted);
    const secondHighlighted = await focusedMenuItem();
    expect(secondHighlighted).not.toBeNull();

    await page.keyboard.press("ArrowDown");
    await expect.poll(focusedMenuItem).not.toBe(secondHighlighted);

    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  test("keeps More and its menu working at 260px and omits Files, Comments and Sharing", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(260);
    });

    const more = page.getByTestId("task-panel-more");
    await expect(more).toBeVisible();

    await more.click();
    await expect(page.getByRole("menuitem").first()).toBeVisible();
    for (const name of ["Files", "Comments", "Sharing"]) {
      await expect(page.getByRole("menuitem", { name })).toHaveCount(0);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    await more.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("shows the grey dot and pending-change name on the collapsed strip", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(false);
    });
    await setCollapsed(page, true);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setReparentFailure(true);
    });

    const collapsedMenu = page.getByTestId("epic-sidebar-collapsed-menu");
    const more = collapsedMenu.getByTestId("task-panel-more");
    const dot = more.getByTestId("task-panel-more-status");
    await expect(more).toBeVisible();
    await expect(dot).toBeVisible();
    await expect(dot).toHaveClass(/bg-muted-foreground/);
    await expect(more).toHaveAccessibleName("More: 1 pending change");
  });
});

test.describe("the buttons beside the task's title", () => {
  /** The column of a task whose computer offers Dashboard, at the app's own type size. */
  async function openTitledColumn(
    page: Page,
    side: "left" | "right",
  ): Promise<void> {
    await page.goto(
      `${fixture("task-column")}?dashboard=1&side=${side}&title=${encodeURIComponent("Unify the Appearance and Layout settings pages")}`,
    );
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "15px";
    });
    await nextFrames(page, 4);
  }

  const visibleButtons = (page: Page): Promise<ReadonlyArray<string | null>> =>
    page
      .getByTestId(/^task-title-action-/)
      .evaluateAll((buttons) =>
        buttons
          .filter((button) => button.checkVisibility())
          .map((button) => button.getAttribute("aria-label")),
      );

  const DASHBOARD = "Dashboard";
  const CLEAN_UP = "Clean up worktrees";

  test("go one by one from the menu's side as the column narrows, and leave the title about eight letters", async ({
    page,
  }) => {
    await openTitledColumn(page, "left");
    await page.evaluate(() => {
      window.__taskColumnProbe?.setTaskTitleActions([
        "dashboard",
        "cleanUpWorktrees",
      ]);
    });
    const title = page
      .getByTestId("epic-sidebar-task-header")
      .getByText("Unify the Appearance");

    for (const [width, slug, shown] of [
      [400, null, [DASHBOARD, CLEAN_UP]],
      [320, null, [DASHBOARD, CLEAN_UP]],
      [274, null, [DASHBOARD, CLEAN_UP]],
      [260, null, [DASHBOARD, CLEAN_UP]],
      [230, null, [DASHBOARD]],
      // As narrow as the column goes.
      [200, null, []],
      // A team's badge takes the title's room, so fewer fit.
      [400, "acme-engineering", [DASHBOARD, CLEAN_UP]],
      [345, "acme-engineering", [DASHBOARD, CLEAN_UP]],
      [317, "acme-engineering", [DASHBOARD]],
      [274, "acme-engineering", []],
    ] as const) {
      await page.evaluate(
        ([widthPx, teamSlug]) => {
          window.__taskColumnProbe?.setTeamSlug(teamSlug);
          window.__taskColumnProbe?.setSidebarWidthPx(widthPx);
        },
        [width, slug] as const,
      );
      await expect(page.getByTestId("team-task-chip")).toHaveCount(
        slug === null ? 0 : 1,
      );
      await expect
        .poll(() => visibleButtons(page), `${width}px, ${slug ?? "no team"}`)
        .toEqual(shown);
      if (shown.length > 0) {
        const box = await title.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(60);
      }
      await expect(page.getByTestId("task-panel-more")).toBeVisible();
    }
  });

  for (const side of ["left", "right"] as const) {
    test(`the menu opens under the row of a ${side} column, so a button pinned in it shows at once`, async ({
      page,
    }) => {
      await openTitledColumn(page, side);
      const more = page.getByTestId("task-panel-more");
      await more.focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await animationsEnded(page);

      const [menuBox, moreBox, headerBox] = await Promise.all([
        menu.boundingBox(),
        more.boundingBox(),
        page.getByTestId("epic-sidebar-task-header").boundingBox(),
      ]);
      if (menuBox === null || moreBox === null || headerBox === null) {
        throw new Error("no layout");
      }
      expect(menuBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
      expect(
        Math.abs(menuBox.x + menuBox.width - (moreBox.x + moreBox.width)),
      ).toBeLessThan(1);

      // Dashboard is the first row; its pin is one ArrowRight away.
      await expect(page.getByTestId("task-dashboard-menu-item")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(page.getByTestId("task-title-pin-dashboard")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(menu).toBeVisible();
      const button = page.getByTestId("task-title-action-dashboard");
      await expect(button).toBeVisible();
      const buttonBox = await button.boundingBox();
      if (buttonBox === null) throw new Error("no button box");
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(menuBox.y);
      expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(moreBox.x);
    });
  }

  test("a dialog opened from a button gives it the focus back", async ({
    page,
  }) => {
    await openTitledColumn(page, "left");
    await page.evaluate(async () => {
      window.__taskColumnProbe?.setTaskTitleActions(["cleanUpWorktrees"]);
      await window.__taskColumnProbe?.setWorktrees(3);
    });
    const button = page.getByTestId("task-title-action-cleanUpWorktrees");
    await expect(button).not.toHaveAttribute("aria-disabled", "true");

    await button.click();
    await expectDialogSettled(page);
    const dialog = page.getByTestId("sweep-worktrees-dialog");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
  });
});

test.describe("right-edge column drag-to-collapse", () => {
  async function openRightColumn(page: Page): Promise<void> {
    await page.goto(`${fixture("task-column")}?side=right`);
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await expect(page.getByTestId("epic-sidebar-rail")).toBeVisible();
    await nextFrames(page, 4);
  }

  test("dims at the floor while dragged past the collapse point, collapses on release, and reopens at the pre-drag width", async ({
    page,
  }) => {
    await openRightColumn(page);

    const column = page.getByTestId("epic-sidebar-column");
    const handle = page.getByTestId("epic-sidebar-resize-handle");
    const rail = page.getByTestId("epic-sidebar-rail");

    const beforeBox = await column.boundingBox();
    const handleBox = await handle.boundingBox();
    const floorPx = Number(await handle.getAttribute("aria-valuemin"));
    if (beforeBox === null || handleBox === null) {
      throw new Error("no layout for right sidebar");
    }
    expect(floorPx).toBeGreaterThanOrEqual(200);

    const startX = handleBox.x + handleBox.width / 2;
    const startY = handleBox.y + handleBox.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 480, startY, { steps: 10 });

    await expect(column).toBeVisible();
    await expect
      .poll(() => column.evaluate((el) => Number(getComputedStyle(el).opacity)))
      .toBe(0.5);
    await expect
      .poll(async () => Math.round((await column.boundingBox())?.width ?? 0))
      .toBe(floorPx);

    await page.mouse.up();
    await expect(column).toBeHidden();
    await expect(rail).toHaveAttribute("data-orientation", "vertical");

    await page.getByTestId("epic-rail-bots").click();
    await expect(column).toBeVisible();
    await expect(rail).toHaveAttribute("data-orientation", "horizontal");
    await expect
      .poll(async () => Math.round((await column.boundingBox())?.width ?? 0))
      .toBe(Math.round(beforeBox.width));
  });

  test("stops at the floor without collapsing when released above the collapse point", async ({
    page,
  }) => {
    await openRightColumn(page);

    const column = page.getByTestId("epic-sidebar-column");
    const handle = page.getByTestId("epic-sidebar-resize-handle");
    const rail = page.getByTestId("epic-sidebar-rail");

    const handleBox = await handle.boundingBox();
    const floorPx = Number(await handle.getAttribute("aria-valuemin"));
    if (handleBox === null) {
      throw new Error("no layout for right sidebar handle");
    }
    expect(floorPx).toBeGreaterThanOrEqual(200);

    const startX = handleBox.x + handleBox.width / 2;
    const startY = handleBox.y + handleBox.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    // 230px toward the right edge from 400px leaves 170px: below the floor
    // and above the collapse point, the midpoint of the floor and the strip.
    await page.mouse.move(startX + 230, startY, { steps: 10 });

    await expect(column).toBeVisible();
    await expect
      .poll(() => column.evaluate((el) => Number(getComputedStyle(el).opacity)))
      .toBe(1);
    await expect
      .poll(async () => Math.round((await column.boundingBox())?.width ?? 0))
      .toBe(floorPx);

    await page.mouse.up();
    await expect(column).toBeVisible();
    await expect(rail).toHaveAttribute("data-orientation", "horizontal");
    await expect
      .poll(async () => Math.round((await column.boundingBox())?.width ?? 0))
      .toBe(floorPx);
  });
});

test("one waiting picture until the task and bot list answer separately", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  const bots = page.getByTestId("epic-left-panel-section-bots");
  const artifacts = page.getByTestId("epic-left-panel-section-artifacts");
  await expect(bots).toBeVisible();
  const pictures = await page.evaluateHandle(() => {
    const frames: {
      rows: number;
      skeletons: number[];
      zero: boolean;
      empty: boolean;
    }[] = [];
    const sample = () => {
      const panel = document.querySelector(
        '[data-left-panel-section-id="bots"]',
      );
      frames.push({
        rows:
          panel?.querySelectorAll('[data-testid="task-panel-bot-row"]')
            .length ?? -1,
        skeletons: Array.from(
          panel?.querySelectorAll('[data-slot="skeleton"]') ?? [],
          (element) => element.getBoundingClientRect().top,
        ),
        zero: [...(panel?.querySelectorAll("button") ?? [])].some((button) =>
          /Bots\s*0/i.test(button.textContent),
        ),
        empty:
          document.querySelector(
            '[data-testid="epic-artifact-sidebar-empty"]',
          ) !== null,
      });
      if (frames.at(-1)?.rows === 0) requestAnimationFrame(sample);
    };
    sample();
    return frames;
  });
  await shot(page, "before-session");
  await page.evaluate(() => window.__taskColumnProbe?.openSession());
  await nextFrames(page, 3);
  await shot(page, "before-snapshot");
  await page.evaluate(() => window.__taskColumnProbe?.answerSnapshot(true));
  await nextFrames(page, 3);
  await expect(artifacts.getByText("Release plan")).toBeVisible();
  await nextFrames(page, 3);
  await shot(page, "before-bots");
  const pending = await pictures.jsonValue();
  expect.soft(pending.length).toBeGreaterThan(5);
  expect.soft(pending.filter((frame) => frame.zero || frame.empty)).toEqual([]);
  expect.soft(pending[0]?.skeletons).toHaveLength(9);
  expect
    .soft(
      pending.filter(
        (frame) =>
          JSON.stringify(frame.skeletons) !==
          JSON.stringify(pending[0]?.skeletons),
      ),
    )
    .toEqual([]);
  await page.evaluate(() => window.__taskColumnProbe?.answerBots("rows"));
  await expect(bots.getByText("Release helper")).toBeVisible();
  await nextFrames(page, 2);
  await shot(page, "answered");
  await pictures.dispose();
  await expect(bots.getByRole("button", { name: /^Bots/ })).toContainText("1");
});

for (const phone of [false, true]) {
  test(`known bots stand alone during team discovery in the ${phone ? "drawer" : "column"}`, async ({
    page,
  }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      fixture("task-column") + "?teamPending" + (phone ? "&drawer" : ""),
    );
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await page.evaluate(() => window.__taskColumnProbe?.setActivePanel("bots"));
    const panel = page.getByTestId(
      phone ? "task-panel-view-bots" : "epic-left-panel-section-bots",
    );
    const heading = phone
      ? panel
      : panel.getByRole("button", { name: /^Bots/ });
    const notice = panel.getByText("Loading bots…");
    await expect(panel.getByTestId("task-panel-bot-row")).toHaveCount(2);
    await expect(heading).not.toHaveText(/Bots\s*\d/);
    await expect(notice).toHaveCount(0);
    await expect(panel.getByText("Loading", { exact: true })).toHaveCount(0);
    await page.evaluate(() => window.__taskColumnProbe?.teamDiscovery("ready"));
    await expect(heading).toHaveText(/Bots\s*2/);
    await page.evaluate(() =>
      window.__taskColumnProbe?.teamDiscovery("pending"),
    );
    await nextFrames(page, 3);
    await expect(heading).toHaveText(/Bots\s*2/);
    await expect(notice).toHaveCount(0);
    await expect(panel.getByText("Loading", { exact: true })).toHaveCount(0);
    await page.evaluate(() =>
      window.__taskColumnProbe?.teamDiscovery("failed"),
    );
    await expect(panel.getByText("Couldn’t load all bots.")).toBeVisible();
    await expect(heading).not.toHaveText(/Bots\s*\d/);
  });
}

test("an empty answer permits zero, a failed answer does not", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => window.__taskColumnProbe?.openSession());
  const bots = page.getByTestId("epic-left-panel-section-bots");
  const heading = bots.getByRole("button", { name: /^Bots/ });
  const empty = page.getByTestId("epic-artifact-sidebar-empty");
  await expect(page.getByTestId("artifacts-panel-skeleton")).toBeVisible();
  await expect(empty).toHaveCount(0);
  await page.evaluate(() => window.__taskColumnProbe?.answerSnapshot(false));
  await nextFrames(page, 3);
  await expect(empty).toBeVisible();
  expect.soft(await heading.textContent()).not.toContain("0");
  await page.evaluate(() => window.__taskColumnProbe?.answerBots("failed"));
  await nextFrames(page, 2);
  expect.soft(await heading.textContent()).not.toContain("0");
  await page.evaluate(() => window.__taskColumnProbe?.answerBots("empty"));
  await expect(heading).toContainText("0");
});

test("a bot answer can appear while the artifact tree still waits", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => window.__taskColumnProbe?.openSession());
  await page.evaluate(() => window.__taskColumnProbe?.answerBots("rows"));
  await expect(page.getByText("Release helper", { exact: true })).toBeVisible();
  await expect(page.getByTestId("artifacts-panel-skeleton")).toBeVisible();
  await expect(page.getByTestId("epic-artifact-sidebar-empty")).toHaveCount(0);
  await page.evaluate(() => window.__taskColumnProbe?.answerSnapshot(true));
  await expect(page.getByText("Release plan", { exact: true })).toBeVisible();
  await expect(page.getByText("Release helper", { exact: true })).toBeVisible();
});

test("an artifact load error replaces the waiting tree and never says empty", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => window.__taskColumnProbe?.openSession());
  await expect(page.getByTestId("artifacts-panel-skeleton")).toBeVisible();
  await page.evaluate(() => window.__taskColumnProbe?.failSnapshot());
  const panel = page.getByTestId("epic-left-panel-section-artifacts");
  await expect(panel.getByTestId("snapshot-error-banner")).toBeVisible();
  await expect(panel.getByTestId("epic-artifact-sidebar-empty")).toHaveCount(0);
  await page.evaluate(() => window.__taskColumnProbe?.answerSnapshot(true));
  await expect(panel.getByText("Release plan")).toBeVisible();
});

// Compare the same six controls before the task has a session, during
// recovery and after an empty result. Include a column at the width limit.
for (const width of [1280, 390]) {
  test(
    "the waiting column holds the final header controls at " +
      String(width) +
      "px",
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(fixture("task-column") + "?hold");
      await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
      const bots = page.getByTestId("epic-left-panel-section-bots");
      const artifacts = page.getByTestId("epic-left-panel-section-artifacts");
      await expect(bots).toBeVisible();
      const actions = [
        bots.locator('[aria-label="Add a bot"]'),
        bots.getByTestId("task-panel-bots-filter"),
        artifacts.locator('[aria-label="Add artifact"]'),
        artifacts.getByTestId("epic-sidebar-more-artifacts"),
        artifacts.locator('[aria-label^="Filter artifacts"]'),
        bots.getByTestId("task-panel-bots-more"),
      ];
      const positions = async () =>
        Promise.all(actions.map((action) => action.boundingBox()));
      const start = await positions();
      await shot(page, "waiting-" + String(width));
      expect(start.filter(Boolean)).toHaveLength(actions.length);
      expect(start[0]?.x).toBe(width === 1280 ? 288 : 83);
      expect(start[1]?.x).toBe(width === 1280 ? 360 : 155);
      const originalTiles = await page.evaluate(() =>
        window.__taskColumnProbe?.openedTiles(),
      );
      await expect(
        bots.getByTestId("task-panel-bots-search-bar"),
      ).toBeVisible();
      for (const [index, action] of actions.entries()) {
        const box = start[index];
        if (!box) throw new Error("missing action");
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        if (index === 1 || index === 4 || index === 5) {
          await action.click();
          await expect(page.getByRole("menu").first()).toBeVisible();
          await page.keyboard.press("Escape");
          continue;
        }
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(page.getByRole("menu")).toHaveCount(0);
      }
      expect(
        await page.evaluate(() => window.__taskColumnProbe?.openedTiles()),
      ).toEqual(originalTiles);
      await page.mouse.move(0, 0);
      await page.evaluate(() => window.__taskColumnProbe?.openSession());
      await nextFrames(page, 3);
      expect(await positions()).toEqual(start);
      await expect(
        bots.getByRole("button", { name: "Add a bot" }),
      ).toBeEnabled();
      await expect(
        bots.getByTestId("task-panel-bots-search-bar"),
      ).toBeVisible();
      await page.evaluate(() => {
        window.__taskColumnProbe?.failSnapshot();
        window.__taskColumnProbe?.answerBots("failed");
      });
      await expect(
        artifacts.getByTestId("snapshot-error-banner"),
      ).toBeVisible();
      await expect(bots.getByText("Couldn’t load all bots.")).toBeVisible();
      await expect(
        bots.getByRole("button", { name: /^Bots/ }),
      ).not.toContainText("0");
      await expect(
        artifacts.getByTestId("epic-artifact-sidebar-empty"),
      ).toHaveCount(0);
      await shot(page, "failed-" + String(width));
      expect(await positions()).toEqual(start);
      await page.evaluate(() => {
        window.__taskColumnProbe?.answerSnapshot(false);
        window.__taskColumnProbe?.answerBots("empty");
      });
      await expect(
        artifacts.getByTestId("epic-artifact-sidebar-empty"),
      ).toBeVisible();
      await expect(bots.getByRole("button", { name: /^Bots/ })).toContainText(
        "0",
      );
      await nextFrames(page, 3);
      await shot(page, "empty-" + String(width));
      expect(await positions()).toEqual(start);
      await bots.getByTestId("task-panel-bots-filter").click();
      await expect(page.getByRole("menu")).toBeVisible();
      await page.keyboard.press("Escape");
      await artifacts.getByTestId("epic-sidebar-more-artifacts").click();
      await expect(page.getByRole("menu")).toBeVisible();
    },
  );
}

for (const width of [1280, 390]) {
  for (const rootSize of [15, 16]) {
    test(
      "the Bots heading menu takes one icon and gap in every frame at " +
        String(width) +
        "px with a " +
        String(rootSize) +
        "px root",
      async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(fixture("task-column") + "?hold&recovery");
        await page.waitForFunction(
          () => window.__taskColumnProbe !== undefined,
        );
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = `${String(size)}px`;
        }, rootSize);
        const bots = page.getByTestId("epic-left-panel-section-bots");
        const add = bots.locator('[aria-label="Add a bot"]');
        const filter = bots.getByTestId("task-panel-bots-filter");
        const more = bots.getByTestId("task-panel-bots-more");
        const addBefore = await add.boundingBox();
        const moreBefore = await more.boundingBox();
        const filterBefore = await filter.boundingBox();
        if (addBefore === null || moreBefore === null || filterBefore === null)
          throw new Error("Bots heading controls have no layout box");
        await page.evaluate(() => window.__taskColumnProbe?.startDiscovery());
        await expect(more).toBeEnabled();
        await page.evaluate(() => window.__taskColumnProbe?.offline());
        // Its views open with no session: they read nothing of the task.
        for (const [label, kind] of [
          ["Workers in 3D", "bots-depth:"],
          ["Office", "comm-graph:"],
        ] as const) {
          await more.click();
          await page.getByRole("menuitem", { name: label }).click();
          await expect
            .poll(() =>
              page.evaluate(
                (prefix) =>
                  window.__taskColumnProbe
                    ?.openedTiles()
                    .some((tile) => tile.startsWith(prefix)) ?? false,
                kind,
              ),
            )
            .toBe(true);
        }
        expect((await add.boundingBox())?.x).toBe(addBefore.x);
        expect((await more.boundingBox())?.x).toBe(moreBefore.x);
        expect((await filter.boundingBox())?.x).toBe(filterBefore.x);
        await page.evaluate(() => {
          window.__taskColumnProbe?.openSession();
          window.__taskColumnProbe?.answerSnapshot(true);
        });
        await expect(more).toBeVisible();
        const addShown = await add.boundingBox();
        const moreShown = await more.boundingBox();
        const filterShown = await filter.boundingBox();
        if (addShown === null || moreShown === null || filterShown === null)
          throw new Error("shown Bots heading controls have no layout box");
        if (rootSize === 16) {
          expect(addShown.x).toBe(width === 1280 ? 288 : 83);
          expect(filterShown.x).toBe(width === 1280 ? 360 : 155);
        }
        expect(addShown.x).toBe(addBefore.x);
        expect(moreShown.x).toBe(moreBefore.x);
        expect(filterShown.x).toBe(filterBefore.x);
        expect(addShown.x + addShown.width).toBeLessThan(moreShown.x);
        expect(moreShown.x + moreShown.width).toBeLessThan(filterShown.x);
        const rootFontSize = await page.evaluate(() =>
          Number.parseFloat(
            getComputedStyle(document.documentElement).fontSize,
          ),
        );
        expect(rootFontSize).toBe(rootSize);
        expect(moreShown.width).toBeCloseTo(rootFontSize * 1.75, 1);
        const baseline = await page.evaluate(() => {
          const more = document.querySelector<HTMLElement>(
            '[data-testid="task-panel-bots-more"]',
          );
          const add = document.querySelector<HTMLElement>(
            '[aria-label="Add a bot"]',
          );
          const filter = document.querySelector<HTMLElement>(
            '[data-testid="task-panel-bots-filter"]',
          );
          if (more === null || add === null || filter === null) return null;
          const display = more.style.display;
          more.style.display = "none";
          const result = {
            addX: add.getBoundingClientRect().x,
            filterX: filter.getBoundingClientRect().x,
          };
          more.style.display = display;
          return result;
        });
        if (baseline === null)
          throw new Error("Bots heading baseline is missing");
        expect(baseline.filterX).toBe(filterShown.x);
        expect(baseline.addX - addShown.x).toBeCloseTo(
          moreShown.width + rootFontSize * 0.5,
          1,
        );
        expect(moreShown.x - (addShown.x + addShown.width)).toBeCloseTo(
          rootFontSize * 0.5,
          1,
        );
        await expectBotsMenuLayout(page, "click");
      },
    );
  }
}

test("Collapse all closes stored worker rows while the bot inventory is loading", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => {
    window.__taskColumnProbe?.openSession();
    window.__taskColumnProbe?.answerSnapshot(true);
    window.__taskColumnProbe?.answerBots("rows");
  });

  const bots = page.getByTestId("epic-left-panel-section-bots");
  await expect(bots.getByTestId("task-panel-bot-row")).toBeVisible();
  await bots.getByTestId("task-panel-bots-filter").click();
  await page.getByRole("menuitemcheckbox", { name: "Show workers" }).click();
  await page.keyboard.press("Escape");
  // A closing menu hands focus back to its button once it has faded out. Until
  // then, that takes the keys `fill` sends to the search box.
  await expect(bots.getByTestId("task-panel-bots-filter")).toBeFocused();
  await expect(bots.getByTestId("task-panel-worker-row")).toBeVisible();

  await page.evaluate(() =>
    window.__taskColumnProbe?.answerBots("archived-pending"),
  );
  const search = bots
    .getByTestId("task-panel-bots-search-bar")
    .locator("input");
  await search.fill("No such title");
  await expect(bots.getByText("Loading", { exact: true })).toBeVisible();
  await bots.getByTestId("task-panel-bots-more").click();
  const collapseAll = page.getByRole("menuitem", { name: "Collapse all" });
  await expect(
    page.getByRole("menuitem", { name: "Workers in 3D" }),
  ).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Office" })).toBeVisible();
  await expect(collapseAll).toBeVisible();
  await expect(collapseAll).not.toHaveAttribute("aria-disabled", "true");
  await collapseAll.click();

  await bots.getByTestId("task-panel-bots-more").click();
  await expect(
    page.getByRole("menuitem", { name: "Collapse all" }),
  ).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(bots.getByTestId("task-panel-bots-more")).toBeFocused();
  await page.evaluate(() => window.__taskColumnProbe?.answerBots("rows"));
  await search.fill("");
  await expect(bots.getByText("Release helper", { exact: true })).toBeVisible();
  await expect(
    bots.getByRole("button", { name: "Show workers of Release helper" }),
  ).toBeVisible();
  await expect(bots.getByTestId("task-panel-worker-row")).toHaveCount(0);
});

for (const answer of ["empty", "rows"] as const) {
  test(
    "snapshot failure after the bot list answered " + answer,
    async ({ page }) => {
      await page.goto(fixture("task-column") + "?hold");
      await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
      await page.evaluate((kind) => {
        window.__taskColumnProbe?.openSession();
        window.__taskColumnProbe?.answerBots(kind);
      }, answer);
      const bots = page.getByTestId("epic-left-panel-section-bots");
      const heading = bots.getByRole("button", { name: /^Bots/ });
      const row = bots.getByText("Release helper", { exact: true });
      await expect(page.getByTestId("artifacts-panel-skeleton")).toBeVisible();
      await page.evaluate(() => window.__taskColumnProbe?.failSnapshot());
      const failure = bots.getByText("Couldn’t load all bots.", {
        exact: true,
      });
      await expect(failure).toBeVisible();
      await expect(bots.locator("[data-slot=skeleton]")).toHaveCount(0);
      await expect(heading).not.toHaveText(/\d/);
      if (answer === "rows") await expect(row).toBeVisible();
      await page.evaluate(() =>
        window.__taskColumnProbe?.answerSnapshot(false),
      );
      await expect(failure).toHaveCount(0);
      await expect(heading).toContainText(answer === "rows" ? "1" : "0");
      if (answer === "rows") await expect(row).toBeVisible();
    },
  );
}
