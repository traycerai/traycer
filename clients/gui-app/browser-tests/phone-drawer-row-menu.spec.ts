import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { tabsState } from "./support/mobile-drawer.ts";

const TASK_ID = "fixture-history-2";
const ROW_ID = `mobile-nav-task-row`;
const TRIGGER_ID = `switcher-more-${TASK_ID}`;

async function openDrawer(
  page: Page,
  installedApp: boolean,
): Promise<{
  readonly drawer: Locator;
  readonly row: Locator;
  readonly trigger: Locator;
}> {
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `${fixture("phone-drawer")}?${installedApp ? "app=1&" : ""}history=1`,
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
      const { row, drawer } = await openDrawer(page, installedApp);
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

    test(`${surface}: a real scroll before the hold opens neither menu nor task`, async ({
      page,
    }) => {
      const { row, drawer } = await openDrawer(page, installedApp);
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
      const { row, drawer } = await openDrawer(page, installedApp);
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
      const { row, drawer } = await openDrawer(page, installedApp);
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
      const { row, drawer } = await openDrawer(page, installedApp);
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
        const { row, drawer } = await openDrawer(page, true);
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
        const { row, drawer } = await openDrawer(page, true);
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
        const { drawer } = await openDrawer(page, true);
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

      test("installed app: an ordinary row has a divider above Open in Background", async ({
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
        const openInBackground = ordinaryMenu.getByTestId(
          "epics-list-row-open-background",
        );
        await expect(
          openInBackground.locator("xpath=preceding-sibling::*[1]"),
        ).toHaveRole("separator");
        await expect(
          openInBackground.locator("xpath=preceding-sibling::*[1]"),
        ).toBeVisible();
        await endTouch(cdp);
      });

      test("installed app: a cancelled hold leaves the row to the next drag", async ({
        page,
      }) => {
        const { drawer, row } = await openDrawer(page, true);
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

      test("installed app: an assistant row has no leading menu divider", async ({
        page,
      }) => {
        await page.clock.install();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(
          `${fixture("phone-drawer")}?app=1&history=1&assistant=1`,
        );
        await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
        const drawer = page.getByTestId("mobile-nav-drawer");
        const assistantRow = drawer
          .getByTestId(ROW_ID)
          .filter({ hasText: "Assistant task" });
        await expect(assistantRow).toBeVisible();
        const assistantPoint = await rowPoint(assistantRow);
        const cdp = await touchStartAt(page, [{ ...assistantPoint, id: 1 }]);
        await page.clock.fastForward(700);
        const assistantMenu = page.getByRole("menu");
        await expect(assistantMenu.getByRole("menuitem")).toHaveCount(1);
        await expect(
          assistantMenu.getByRole("menuitem", { name: "Open in Background" }),
        ).toBeVisible();
        await expect(assistantMenu.getByRole("menuitemradio")).toHaveCount(0);
        await expect(
          assistantMenu.locator('[role="separator"]:visible'),
        ).toHaveCount(0);
        await endTouch(cdp);
      });
    }
  }
});
