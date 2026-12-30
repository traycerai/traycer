import { expect, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./fixtures.ts";

export const TASK_COLUMN_USE = { viewport: { width: 1280, height: 800 } };

// A task's desktop side column, the real `EpicSidebarColumn`: the rail's row of
// icons over a header row and the open panel, and, collapsed, the same icons
// as a vertical strip at the pane's edge. Which icon shows and where it sits
// are the claims, so a real browser; the column's DOM order per side and its
// header's wiring are pinned in `epic-sidebar-column.test.tsx`.

declare global {
  interface Window {
    __taskColumnProbe?: {
      readonly startDiscovery: () => void;
      readonly offline: () => void;
      readonly drawerOpen: (open: boolean) => void;
      readonly openSession: () => void;
      readonly failSnapshot: () => void;
      readonly answerSnapshot: (populated: boolean) => void;
      readonly teamDiscovery: (state: "pending" | "ready" | "failed") => void;
      readonly answerBots: (
        answer: "rows" | "empty" | "failed" | "archived-pending",
      ) => void;
      readonly setCollapsed: (collapsed: boolean) => void;
      readonly setSidebarWidthPx: (widthPx: number) => void;
      readonly toggleSidebar: () => boolean;
      readonly showSimulators: () => void;
      readonly showAllPanelsIndividually: () => void;
      readonly showOverflowWithTrailingStack: () => void;
      readonly setActivePanel: (panelId: string) => void;
      readonly setWarningStatus: (warning: boolean) => void;
      readonly setSaving: (saving: boolean) => void;
      readonly setPendingChange: (present: boolean) => void;
      readonly setWorktrees: (count: number) => Promise<void>;
      readonly setRejectedChange: (present: boolean) => void;
      readonly setReparentFailure: (present: boolean) => void;
      readonly setMusicControls: (enabled: boolean) => void;
      readonly setMusicWaitingForLock: (waiting: boolean) => void;
      readonly setTeamSlug: (slug: string | null) => void;
      readonly setTaskTitleActions: (
        ids: ReadonlyArray<"dashboard" | "workerOffice" | "cleanUpWorktrees">,
      ) => void;
      readonly openedTiles: () => ReadonlyArray<string>;
    };
  }
}

const SHOTS_DIR = process.env.SHOTS_DIR;

export async function openColumn(page: Page): Promise<void> {
  await page.goto(fixture("task-column"));
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await expect(page.getByTestId("epic-sidebar-rail")).toBeVisible();
  await nextFrames(page, 4);
}

export async function setCollapsed(
  page: Page,
  collapsed: boolean,
): Promise<void> {
  await page.evaluate((value) => {
    window.__taskColumnProbe?.setCollapsed(value);
  }, collapsed);
  await nextFrames(page, 2);
}

export async function chooseMenuItemWithKeyboard(
  page: Page,
  testId: string,
): Promise<void> {
  const more = page.getByTestId("task-panel-more");
  const menu = page.getByRole("menu");
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();

  const item = page.getByTestId(testId);
  await expect(item).toBeVisible();
  const focusedTestId = () =>
    page.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? null,
    );
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute("role") ?? null),
    )
    .toBe("menuitem");

  let focused = await focusedTestId();
  const availableItems = await page.getByRole("menuitem").count();
  for (
    let move = 0;
    focused !== testId && move < availableItems + 1;
    move += 1
  ) {
    await page.keyboard.press("ArrowDown");
    await expect.poll(focusedTestId).not.toBe(focused);
    focused = await focusedTestId();
  }
  await expect.poll(focusedTestId).toBe(testId);
  await page.keyboard.press("Enter");
}

/** A menu or dialog grows as it opens, so its box is read only after that. */
export async function animationsEnded(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== "running"),
  );
}

export async function expectDialogSettled(page: Page): Promise<void> {
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toBeVisible();
  const focusIsInsideDialog = () =>
    page.evaluate(() =>
      Boolean(
        document.activeElement?.closest(
          '[role="dialog"], [role="alertdialog"]',
        ),
      ),
    );
  await expect.poll(focusIsInsideDialog).toBe(true);
  await animationsEnded(page);
  await nextFrames(page, 2);
  await expect.poll(focusIsInsideDialog).toBe(true);
}

export async function closeDialogAndRestoreMore(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("task-panel-more")).toBeFocused();
}

export async function cancelSweepDialogAndRestoreMore(
  page: Page,
): Promise<void> {
  const dialog = page.getByTestId("sweep-worktrees-dialog");
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  await cancel.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("task-panel-more")).toBeFocused();
}

export async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  await page.screenshot({ path: `${SHOTS_DIR}/task-column-${name}.png` });
}

export function panel(page: Page) {
  return page.getByTestId("epic-sidebar");
}

export async function openDrawer(page: Page, panel: string) {
  await page.goto(fixture("task-column") + "?hold&drawer");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(
    (id) => window.__taskColumnProbe?.setActivePanel(id),
    panel,
  );
  await expect(page.getByTestId("mobile-task-panel-drawer")).toBeVisible();
  await page.getByTestId("mobile-task-panel-drawer").evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((a) => a.finished));
  });
  await nextFrames(page, 4);
}
