import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";
import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { tabsState } from "./support/mobile-drawer.ts";

const TASK_ID = "fixture-history-2";
const ROW_ID = `mobile-nav-task-row`;
const TRIGGER_ID = `switcher-more-${TASK_ID}`;

async function openDrawer(
  page: Page,
  installedApp: boolean,
  hostActions: boolean,
): Promise<{
  readonly drawer: Locator;
  readonly row: Locator;
  readonly trigger: Locator;
}> {
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `${fixture("phone-drawer")}?${installedApp ? "app=1&" : ""}history=1${hostActions ? "&host=1" : ""}`,
  );
  await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
  const drawer = page.getByTestId("mobile-nav-drawer");
  const row = drawer
    .getByTestId(ROW_ID)
    .filter({ hasText: "Pinned · Onboarding copy" });
  const trigger = page.getByTestId(TRIGGER_ID);
  await expect(drawer).toBeVisible();
  await expect(row).toBeVisible();
  await expect(trigger).toHaveAttribute(
    "aria-label",
    "Actions for Pinned · Onboarding copy",
  );
  await nextFrames(page, 2);
  return { drawer, row, trigger };
}

async function touchStartAt(
  page: Page,
  points: Array<{
    readonly x: number;
    readonly y: number;
    readonly id: number;
  }>,
): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: points,
  });
  return cdp;
}

async function endTouch(cdp: CDPSession): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await cdp.detach();
}

async function cancelTouch(cdp: CDPSession): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchCancel",
    touchPoints: [],
  });
  await cdp.detach();
}

async function moveTouch(
  page: Page,
  cdp: CDPSession,
  start: { readonly x: number; readonly y: number },
  end: { readonly x: number; readonly y: number },
): Promise<void> {
  for (let step = 1; step <= 5; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: Math.round(start.x + ((end.x - start.x) * step) / 5),
          y: Math.round(start.y + ((end.y - start.y) * step) / 5),
          id: 1,
        },
      ],
    });
    await nextFrames(page, 1);
  }
}

async function rowPoint(
  row: Locator,
): Promise<{ readonly x: number; readonly y: number }> {
  const box = await row.boundingBox();
  if (box === null) throw new Error("task row has no box");
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
  };
}

async function proveHoldOpensMenu(page: Page, row: Locator): Promise<void> {
  const point = await rowPoint(row);
  const cdp = await touchStartAt(page, [{ ...point, id: 1 }]);
  await page.clock.fastForward(700);
  await expect(page.getByRole("menu")).toBeVisible();
  await endTouch(cdp);
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

async function openTaskMenuByHold(
  page: Page,
  drawer: Locator,
  epicId: string,
  title: string,
): Promise<{
  readonly row: Locator;
  readonly trigger: Locator;
  readonly menu: Locator;
}> {
  const row = drawer.getByTestId(ROW_ID).filter({ hasText: title });
  const trigger = drawer.getByTestId(`switcher-more-${epicId}`);
  const cdp = await touchStartAt(page, [{ ...(await rowPoint(row)), id: 1 }]);
  await page.clock.fastForward(700);
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await endTouch(cdp);
  return { row, trigger, menu };
}

async function openNoticeDrawer(
  page: Page,
  fail: "rename" | "delete" | "sweep" | "pin",
  historyUnderlay: boolean,
): Promise<{ readonly drawer: Locator; readonly row: Locator }> {
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  const params = new URLSearchParams({
    app: "1",
    history: "1",
    host: "1",
    notices: "1",
    fail,
    ...(historyUnderlay ? { underlay: "history" } : {}),
  });
  await page.goto(`${fixture("phone-drawer")}?${params.toString()}`);
  await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
  const drawer = page.getByTestId("mobile-nav-drawer");
  const row = drawer
    .getByTestId(ROW_ID)
    .filter({ hasText: "Recent 1 · Delta migration" });
  await expect(drawer).toBeVisible();
  await expect(row).toBeVisible();
  await nextFrames(page, 2);
  return { drawer, row };
}

async function openLandscapeSidebar(page: Page): Promise<{
  readonly drawer: Locator;
  readonly search: Locator;
  readonly sort: Locator;
  readonly filter: Locator;
}> {
  await page.setViewportSize({ width: 568, height: 320 });
  const params = new URLSearchParams({
    app: "1",
    history: "1",
    host: "1",
    notices: "1",
    sidebar: "1",
  });
  await page.goto(`${fixture("phone-drawer")}?${params.toString()}`);
  await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
  const drawer = page.getByTestId("mobile-nav-drawer");
  const search = drawer.getByRole("searchbox", { name: "Search tasks" });
  const sort = drawer.getByRole("button", { name: /^Sort:/u });
  const filter = drawer.getByTestId("sidebar-task-history-filter");
  await expect(drawer).toBeInViewport();
  await expect(search).toBeVisible();
  await expect(sort).toBeVisible();
  await expect(filter).toBeVisible();
  return { drawer, search, sort, filter };
}

async function expectCenterHitInside(control: Locator): Promise<void> {
  const hitInside = await control.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const target = document.elementFromPoint(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    );
    return target !== null && (target === element || element.contains(target));
  });
  expect(hitInside).toBe(true);
}

async function expectNoticeButtonReachable(
  notice: Locator,
  button: Locator,
): Promise<void> {
  await expect(notice).toBeVisible();
  await expect(button).toBeVisible();
  const state = await button.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const target = document.elementFromPoint(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    );
    const noticeElement = element.closest<HTMLElement>("[data-sonner-toast]");
    return {
      hasInertAncestor: element.closest("[inert]") !== null,
      hitInsideNotice:
        noticeElement !== null &&
        target !== null &&
        noticeElement.contains(target),
    };
  });
  expect(state).toEqual({ hasInertAncestor: false, hitInsideNotice: true });
}

// A finger can land while the notice is entering. Chrome hit-tests the
// synthesized click again on release, after the notice has settled.
async function tapEnteringNoticeButton(
  notice: Locator,
  button: Locator,
): Promise<void> {
  const touch = await touchStartAt(button.page(), [
    { ...(await centreOf(button)), id: 1 },
  ]);
  await notice.evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations().map((a) => a.finished));
  });
  await endTouch(touch);
}

async function expectDialogButtonReachable(
  dialog: Locator,
  button: Locator,
): Promise<void> {
  await expect(dialog).toBeVisible();
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  const state = await button.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const target = document.elementFromPoint(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    );
    const dialogBounds = element
      .closest('[role="dialog"], [role="alertdialog"]')
      ?.getBoundingClientRect();
    return {
      hasInertAncestor: element.closest("[inert]") !== null,
      insideDialog:
        dialogBounds !== undefined &&
        bounds.left >= dialogBounds.left &&
        bounds.right <= dialogBounds.right,
      hit: target !== null && element.contains(target),
    };
  });
  expect(state).toEqual({
    hasInertAncestor: false,
    insideDialog: true,
    hit: true,
  });
}

async function deleteRequests(page: Page): Promise<string[][]> {
  return page.evaluate(() => {
    const probe = (
      window as Window & {
        __phoneDrawerProbe?: {
          readonly deleteRequests: ReadonlyArray<ReadonlyArray<string>>;
        };
      }
    ).__phoneDrawerProbe;
    return probe?.deleteRequests.map((ids) => [...ids]) ?? [];
  });
}

async function menuEntryNames(menu: Locator): Promise<string[]> {
  return menu
    .locator('[role="menuitem"], [role="menuitemradio"]')
    .evaluateAll((entries) =>
      entries.map((entry) =>
        entry instanceof HTMLElement
          ? (entry.innerText.split("\n")[0]?.trim() ?? "")
          : "",
      ),
    );
}

test.describe("phone drawer task row menu", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  for (const installedApp of [true, false]) {
    const surface = installedApp ? "installed app" : "narrow window";

    test(`${surface}: a hold opens the menu and lifting opens no task`, async ({
      page,
    }) => {
      const { row, drawer } = await openDrawer(page, installedApp, false);
      const before = await tabsState(page);
      const cdp = await touchStartAt(page, [
        { ...(await rowPoint(row)), id: 1 },
      ]);
      await page.clock.fastForward(700);
      await expect(page.getByRole("menu")).toBeVisible();
      await endTouch(cdp);
      await expect(page.getByRole("menu")).toBeVisible();
      await expect(drawer).toBeInViewport();
      expect(await tabsState(page)).toEqual(before);
    });

    test(`${surface}: a held task menu has the complete action order`, async ({
      page,
    }) => {
      await openDrawer(page, installedApp, true);
      const { menu } = await openTaskMenuByHold(
        page,
        page.getByTestId("mobile-nav-drawer"),
        // The full menu needs a cloud task with a worktree on this computer.
        "fixture-history-6",
        "Recent 4 · Launch notes",
      );
      expect(await menuEntryNames(menu)).toEqual([
        "Rename",
        "Pin",
        "Move to…",
        "Task",
        "Factory",
        "Spending limit",
        "Labels",
        "Sweep Worktrees…",
        "Delete",
      ]);
    });

    test(`${surface}: a real scroll before the hold opens neither menu nor task`, async ({
      page,
    }) => {
      const { row, drawer } = await openDrawer(page, installedApp, false);
      await proveHoldOpensMenu(page, row);
      const before = await tabsState(page);
      const point = await rowPoint(row);
      const scroller = drawer.getByTestId("mobile-nav-task-scroller");
      const scrollTopBefore = await scroller.evaluate((node) => node.scrollTop);
      const cdp = await touchStartAt(page, [{ ...point, id: 1 }]);
      await moveTouch(page, cdp, point, { x: point.x, y: point.y - 180 });
      await page.clock.fastForward(750);
      const scrollTopAfter = await scroller.evaluate((node) => node.scrollTop);
      expect(scrollTopAfter).toBeGreaterThan(scrollTopBefore);
      await endTouch(cdp);
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(drawer).toBeInViewport();
      expect(await tabsState(page)).toEqual(before);
    });

    test(`${surface}: a real pull to refresh before the hold opens neither menu nor task`, async ({
      page,
    }) => {
      const { row, drawer } = await openDrawer(page, installedApp, false);
      await proveHoldOpensMenu(page, row);
      const before = await tabsState(page);
      const scroller = drawer.getByTestId("mobile-nav-task-scroller");
      const listBox = await scroller.boundingBox();
      if (listBox === null) throw new Error("task scroller has no box");
      const top = {
        x: Math.round(listBox.x + listBox.width / 2),
        y: Math.round(listBox.y + 24),
      };
      const pull = await touchStartAt(page, [{ ...top, id: 1 }]);
      await moveTouch(page, pull, top, { x: top.x, y: top.y + 100 });
      await page.clock.fastForward(750);
      const transform = await scroller.evaluate(
        (node) => getComputedStyle(node).transform,
      );
      expect(transform).not.toBe("none");
      expect(
        Number(
          transform.match(
            /matrix\([^,]+,[^,]+,[^,]+,[^,]+,[^,]+,([^)]+)/u,
          )?.[1],
        ),
      ).toBeGreaterThan(0);
      await endTouch(pull);
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(drawer).toBeInViewport();
      expect(await tabsState(page)).toEqual(before);
    });

    test(`${surface}: a second finger cancels the hold`, async ({ page }) => {
      const { row, drawer } = await openDrawer(page, installedApp, false);
      await proveHoldOpensMenu(page, row);
      const before = await tabsState(page);
      const point = await rowPoint(row);
      const cdp = await touchStartAt(page, [{ ...point, id: 1 }]);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { ...point, id: 1 },
          { x: point.x + 20, y: point.y, id: 2 },
        ],
      });
      await page.clock.fastForward(700);
      await endTouch(cdp);
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(drawer).toBeInViewport();
      expect(await tabsState(page)).toEqual(before);
    });

    test(`${surface}: dragging the open menu's finger down does not pull to refresh`, async ({
      page,
    }) => {
      const { row, drawer } = await openDrawer(page, installedApp, false);
      const point = await rowPoint(row);
      const cdp = await touchStartAt(page, [{ ...point, id: 1 }]);
      await page.clock.fastForward(700);
      await expect(page.getByRole("menu")).toBeVisible();
      const list = drawer.getByTestId("mobile-nav-task-scroller");
      const listBefore = await list.boundingBox();
      if (listBefore === null) throw new Error("task scroller has no box");
      await moveTouch(page, cdp, point, { x: point.x, y: point.y + 120 });
      await page.clock.fastForward(750);
      const listAfter = await list.boundingBox();
      expect(listAfter).toEqual(listBefore);
      await endTouch(cdp);
      await expect(page.getByRole("menu")).toBeVisible();
      await expect(drawer).toBeVisible();
    });

    if (installedApp) {
      test("installed app: dragging the drawer closed before the hold opens neither menu nor task", async ({
        page,
      }) => {
        const { row, drawer } = await openDrawer(page, true, false);
        await proveHoldOpensMenu(page, row);
        const before = await tabsState(page);
        const rowCenter = await rowPoint(row);
        const start = { x: 270, y: rowCenter.y };
        const end = { x: 30, y: rowCenter.y };
        const cdp = await touchStartAt(page, [{ ...start, id: 1 }]);
        const drawerBefore = await drawer.boundingBox();
        if (drawerBefore === null) throw new Error("drawer has no box");
        await moveTouch(page, cdp, start, end);
        await expect
          .poll(async () => (await drawer.boundingBox())?.x ?? 0)
          .toBeLessThan(-120);
        await endTouch(cdp);
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect(drawer).not.toBeInViewport();
        expect(await tabsState(page)).toEqual(before);
      });

      test("installed app: dragging the open menu's finger left does not close the drawer", async ({
        page,
      }) => {
        const { row, drawer } = await openDrawer(page, true, false);
        const before = await tabsState(page);
        const rowCenter = await rowPoint(row);
        const start = { x: 270, y: rowCenter.y };
        const end = { x: 30, y: rowCenter.y };
        const cdp = await touchStartAt(page, [{ ...start, id: 1 }]);
        await page.clock.fastForward(700);
        await expect(page.getByRole("menu")).toBeVisible();
        const drawerBefore = await drawer.boundingBox();
        if (drawerBefore === null) throw new Error("drawer has no box");
        await moveTouch(page, cdp, start, end);
        await page.clock.fastForward(750);
        const drawerAfter = await drawer.boundingBox();
        expect(drawerAfter).toEqual(drawerBefore);
        await endTouch(cdp);
        await expect(page.getByRole("menu")).toBeVisible();
        await expect(drawer).toBeInViewport();
        expect(await tabsState(page)).toEqual(before);
      });

      test("installed app: dragging from Sort still moves the drawer", async ({
        page,
      }) => {
        const { drawer } = await openDrawer(page, true, false);
        const sortButton = drawer.getByRole("button", { name: /^Sort:/u });
        const box = await sortButton.boundingBox();
        if (box === null) throw new Error("Sort button has no box");
        const start = {
          x: Math.round(box.x + box.width / 2),
          y: Math.round(box.y + box.height / 2),
        };
        const end = { x: start.x - 180, y: start.y };
        const cdp = await touchStartAt(page, [{ ...start, id: 1 }]);
        await expect(page.getByRole("menu")).toBeVisible();
        await moveTouch(page, cdp, start, end);
        await expect
          .poll(async () => (await drawer.boundingBox())?.x ?? 0)
          .toBeLessThan(-90);
        await endTouch(cdp);
      });

      test("installed app: an ordinary row has one divider before its last menu group", async ({
        page,
      }) => {
        await page.clock.install();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`${fixture("phone-drawer")}?app=1&history=1`);
        await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
        const drawer = page.getByTestId("mobile-nav-drawer");
        const ordinary = drawer.getByTestId("switcher-more-fixture-history-2");
        await expect(ordinary).toBeVisible();
        const ordinaryPoint = await rowPoint(
          drawer
            .getByTestId(ROW_ID)
            .filter({ hasText: "Pinned · Onboarding copy" }),
        );
        const cdp = await touchStartAt(page, [{ ...ordinaryPoint, id: 1 }]);
        await page.clock.fastForward(700);
        const ordinaryMenu = page.getByRole("menu");
        await expect(
          ordinaryMenu.getByTestId("epics-list-row-open-background"),
        ).toHaveCount(0);
        const separators = ordinaryMenu.getByRole("separator");
        const divider = separators.last();
        await expect(divider).toBeVisible();
        await expect(
          divider.locator("xpath=following-sibling::*[1]"),
        ).toHaveAttribute("data-testid", "epics-list-row-delete-menu");
        await expect(
          divider.locator("xpath=preceding-sibling::*[1]"),
        ).not.toHaveRole("separator");
        await endTouch(cdp);
      });

      test("installed app: a cancelled hold leaves the row to the next drag", async ({
        page,
      }) => {
        const { drawer, row } = await openDrawer(page, true, false);
        const point = await rowPoint(row);
        const cdp = await touchStartAt(page, [{ ...point, id: 1 }]);
        await page.clock.fastForward(700);
        await expect(page.getByRole("menu")).toBeVisible();
        await cancelTouch(cdp);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);

        const drawerBefore = await drawer.boundingBox();
        if (drawerBefore === null) throw new Error("drawer has no box");
        const mouseStart = { x: 289, y: point.y };
        await page.mouse.move(mouseStart.x, mouseStart.y);
        await page.mouse.down();
        await page.mouse.move(109, point.y, { steps: 6 });
        await expect
          .poll(async () => (await drawer.boundingBox())?.x ?? 0)
          .toBeLessThan(-90);
        await page.mouse.move(mouseStart.x, point.y, { steps: 6 });
        await page.mouse.up();
        await expect
          .poll(async () => (await drawer.boundingBox())?.x ?? null)
          .toBeCloseTo(drawerBefore.x, 0);

        const touchStart = { x: 270, y: point.y };
        const touch = await touchStartAt(page, [{ ...touchStart, id: 1 }]);
        await moveTouch(page, touch, touchStart, { x: 90, y: point.y });
        await expect
          .poll(async () => (await drawer.boundingBox())?.x ?? 0)
          .toBeLessThan(-90);
        await endTouch(touch);
      });

      test("installed app: Rename saves, and Sweep and Delete can be cancelled, with focus back on the row", async ({
        page,
      }) => {
        const { drawer } = await openDrawer(page, true, true);
        const taskId = "fixture-history-3";
        let title = "Recent 1 · Delta migration";

        let held = await openTaskMenuByHold(page, drawer, taskId, title);
        await held.menu.getByRole("menuitem", { name: "Rename" }).tap();
        const renameInput = page.getByTestId(`switcher-rename-input-${taskId}`);
        await expect(renameInput).toBeVisible();
        title = "Renamed from phone";
        await renameInput.fill(title);
        await page.getByTestId(`switcher-rename-save-${taskId}`).tap();
        const renamedRow = drawer
          .getByTestId(ROW_ID)
          .filter({ hasText: title });
        await expect(renamedRow).toBeVisible();
        await expect(held.trigger).toBeFocused();

        held = await openTaskMenuByHold(page, drawer, taskId, title);
        await held.menu
          .getByRole("menuitem", { name: "Sweep Worktrees…" })
          .tap();
        await expect(page.getByTestId("sweep-worktrees-dialog")).toBeVisible();
        await page.getByTestId("sweep-worktrees-cancel").tap();
        await expect(page.getByTestId("sweep-worktrees-dialog")).toHaveCount(0);
        await expect(held.trigger).toBeFocused();

        held = await openTaskMenuByHold(page, drawer, taskId, title);
        await held.menu.getByRole("menuitem", { name: "Delete" }).tap();
        const dialog = page.getByRole("alertdialog");
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: "Cancel" }).tap();
        await expect(dialog).toHaveCount(0);
        await expect(held.trigger).toBeFocused();
        await expect(drawer).toBeInViewport();
      });

      test("installed app: Pin and Unpin move the task in the drawn list", async ({
        page,
      }) => {
        const { drawer } = await openDrawer(page, true, true);
        const rows = drawer.getByTestId(ROW_ID);
        const taskId = "fixture-history-6";
        const title = "Recent 4 · Launch notes";
        await expect(rows.nth(6)).toContainText(title);
        await expect(drawer.getByTestId("mobile-nav-task-pin")).toHaveCount(3);

        let held = await openTaskMenuByHold(page, drawer, taskId, title);
        await held.menu.getByRole("menuitem", { name: "Pin" }).tap();
        await expect(rows.nth(3)).toContainText(title);
        await expect(drawer.getByTestId("mobile-nav-task-pin")).toHaveCount(4);

        held = await openTaskMenuByHold(page, drawer, taskId, title);
        await held.menu.getByRole("menuitem", { name: "Unpin" }).tap();
        await expect(rows.nth(6)).toContainText(title);
        await expect(drawer.getByTestId("mobile-nav-task-pin")).toHaveCount(3);
      });

      test("installed app: a phase row has Delete alone and no menu divider", async ({
        page,
      }) => {
        await page.clock.install();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`${fixture("phone-drawer")}?app=1&history=1&phase=1`);
        await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
        const drawer = page.getByTestId("mobile-nav-drawer");
        const phaseRow = drawer
          .getByTestId(ROW_ID)
          .filter({ hasText: "Phase row" });
        await expect(phaseRow).toBeVisible();
        const phasePoint = await rowPoint(phaseRow);
        const cdp = await touchStartAt(page, [{ ...phasePoint, id: 1 }]);
        await page.clock.fastForward(700);
        const phaseMenu = page.getByRole("menu");
        await expect(phaseMenu.getByRole("menuitem")).toHaveCount(1);
        await expect(
          phaseMenu.getByRole("menuitem", { name: "Delete" }),
        ).toBeVisible();
        await expect(phaseMenu.getByRole("menuitemradio")).toHaveCount(0);
        await expect(
          phaseMenu.locator('[role="separator"]:visible'),
        ).toHaveCount(0);
        await endTouch(cdp);
      });

      test("installed app: a rejected Rename remains visible and tappable", async ({
        page,
      }) => {
        const { drawer, row } = await openNoticeDrawer(page, "rename", false);
        const held = await openTaskMenuByHold(
          page,
          drawer,
          "fixture-history-3",
          "Recent 1 · Delta migration",
        );
        await held.menu.getByRole("menuitem", { name: "Rename" }).tap();
        const renameInput = page.getByTestId(
          "switcher-rename-input-fixture-history-3",
        );
        await expect(renameInput).toBeVisible();
        await renameInput.fill("Rejected phone rename");
        await page.getByTestId("switcher-rename-save-fixture-history-3").tap();

        const notice = page
          .locator("[data-sonner-toast]")
          .filter({ hasText: "Couldn't rename task." });
        const closeButton = notice.getByRole("button");
        await expectNoticeButtonReachable(notice, closeButton);
        await tapEnteringNoticeButton(notice, closeButton);
        await expect(notice).toHaveCount(0);
        await expect(row).toContainText("Recent 1 · Delta migration");
        await expect(row).not.toContainText("Rejected phone rename");
        await expect(drawer).toBeInViewport();
      });

      test("installed app: failed Delete retries through the History already under the drawer", async ({
        page,
      }) => {
        const { drawer } = await openNoticeDrawer(page, "delete", true);
        await expect(page.getByTestId("history-underlay")).toBeVisible();
        const held = await openTaskMenuByHold(
          page,
          drawer,
          "fixture-history-3",
          "Recent 1 · Delta migration",
        );
        await held.menu.getByRole("menuitem", { name: "Delete" }).tap();
        const firstDialog = page.getByRole("alertdialog");
        await expect(firstDialog).toBeVisible();
        await firstDialog.getByRole("button", { name: /Delete/u }).tap();
        await page.waitForFunction(
          "window.__phoneDrawerProbe?.deleteRequests.length === 1",
        );
        expect(await deleteRequests(page)).toEqual([["fixture-history-3"]]);

        const notice = page
          .locator("[data-sonner-toast]")
          .filter({ has: page.getByRole("button", { name: "Try again" }) });
        const retryButton = notice.getByRole("button", { name: "Try again" });
        await expectNoticeButtonReachable(notice, retryButton);
        await retryButton.tap();

        const retryDialog = page.getByRole("alertdialog");
        await expect(retryDialog).toHaveCount(1);
        await expect(retryDialog).toContainText("Recent 1 · Delta migration");
        const retryConfirm = retryDialog.getByRole("button", {
          name: /Delete/u,
        });
        await expectDialogButtonReachable(retryDialog, retryConfirm);
        await retryConfirm.tap();
        await page.waitForFunction(
          "window.__phoneDrawerProbe?.deleteRequests.length === 2",
        );
        expect(await deleteRequests(page)).toEqual([
          ["fixture-history-3"],
          ["fixture-history-3"],
        ]);
      });

      test("installed app: Review sweep opens a reachable review after the worktree changes", async ({
        page,
      }) => {
        const { drawer } = await openNoticeDrawer(page, "sweep", false);
        const held = await openTaskMenuByHold(
          page,
          drawer,
          "fixture-history-3",
          "Recent 1 · Delta migration",
        );
        await held.menu
          .getByRole("menuitem", { name: "Sweep Worktrees…" })
          .tap();
        const chooseDialog = page.getByTestId("sweep-worktrees-dialog");
        await expect(chooseDialog).toBeVisible();
        await expect(
          chooseDialog.getByTestId("sweep-worktrees-safe-summary"),
        ).toBeVisible();
        await expect(
          chooseDialog.getByTestId("sweep-worktrees-checkbox"),
        ).toBeChecked();
        await page.evaluate(
          "window.__phoneDrawerProbe.sweepProofShouldChange = true",
        );
        const confirm = page.getByTestId("sweep-worktrees-confirm");
        await expect(confirm).toBeEnabled();
        await confirm.tap();

        const notice = page
          .locator("[data-sonner-toast]")
          .filter({ has: page.getByRole("button", { name: "Review sweep" }) });
        const reviewButton = notice.getByRole("button", {
          name: "Review sweep",
        });
        await expectNoticeButtonReachable(notice, reviewButton);
        await expect(page.getByTestId("sweep-worktrees-dialog")).toHaveCount(0);
        await tapEnteringNoticeButton(notice, reviewButton);

        const reviewDialog = page.getByTestId("sweep-worktrees-dialog");
        // The dialog opens on its first step for a moment, whose button has the
        // same test id and is gone once the review replaces it.
        const reviewConfirm = reviewDialog.getByRole("button", {
          name: "Confirm and remove 1 worktree",
        });
        await expectDialogButtonReachable(reviewDialog, reviewConfirm);

        // The narrowest phone with the largest interface text.
        await page.setViewportSize({ width: 320, height: 568 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "20px";
        });
        await nextFrames(page, 2);
        await expectDialogButtonReachable(reviewDialog, reviewConfirm);
      });
    }
  }

  test("landscape sidebar: an unrelated warning stays behind its controls", async ({
    page,
  }) => {
    const { drawer, search, sort, filter } = await openLandscapeSidebar(page);
    await page.evaluate("window.__phoneDrawerProbe.raiseUnrelatedWarning()");

    const notice = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Unrelated draft warning" });
    await expect(notice).toHaveCount(1);
    await expect(notice).not.toBeVisible();
    await expectCenterHitInside(search);
    await expectCenterHitInside(sort);
    await expectCenterHitInside(filter);

    await search.tap();
    await expect(search).toBeFocused();
    await drawer.getByRole("button", { name: "Hide sidebar" }).tap();
    await expect(drawer).not.toBeInViewport();

    const action = notice.getByRole("button", { name: "Review draft" });
    await expectNoticeButtonReachable(notice, action);
    await action.tap();
    await page.waitForFunction(
      "window.__phoneDrawerProbe.unrelatedWarningActionPressed() === true",
    );
  });

  test("an unrelated warning does not dim a rejected Rename notice", async ({
    page,
  }) => {
    const { drawer } = await openNoticeDrawer(page, "rename", false);
    const held = await openTaskMenuByHold(
      page,
      drawer,
      "fixture-history-3",
      "Recent 1 · Delta migration",
    );
    await held.menu.getByRole("menuitem", { name: "Rename" }).tap();
    await page
      .getByTestId("switcher-rename-input-fixture-history-3")
      .fill("Rejected phone rename");
    await page.getByTestId("switcher-rename-save-fixture-history-3").tap();

    const renameNotice = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Couldn't rename task." });
    const renameClose = renameNotice.getByRole("button");
    await expectNoticeButtonReachable(renameNotice, renameClose);
    await page.evaluate("window.__phoneDrawerProbe.raiseUnrelatedWarning()");

    const warning = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Unrelated draft warning" });
    await expect(warning).toHaveCount(1);
    await expect(warning).not.toBeVisible();
    const renameContent = renameNotice.locator("[data-content]");
    await expect(renameContent).toHaveCSS("opacity", "1");
    await expectNoticeButtonReachable(renameNotice, renameClose);
    await renameClose.tap();
  });

  test("a refused Pin result stays reachable above the open drawer", async ({
    page,
  }) => {
    const { drawer } = await openNoticeDrawer(page, "pin", false);
    const taskId = "fixture-history-3";
    const title = "Recent 1 · Delta migration";
    const held = await openTaskMenuByHold(page, drawer, taskId, title);
    await held.menu.getByRole("menuitem", { name: "Pin" }).tap();
    const pinNotice = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Couldn't update pinned task." });
    const pinNoticeButton = pinNotice.getByRole("button").last();
    await expectNoticeButtonReachable(pinNotice, pinNoticeButton);
    await pinNoticeButton.tap();
    await expect(pinNotice).toHaveCount(0);
  });
});
