import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

interface TerminalRowsWindow extends Window {
  __terminalRowsProbe?: {
    readonly openTileIds: () => ReadonlyArray<string>;
  };
}

interface TouchRowCase {
  readonly name: string;
  readonly url: string;
  readonly rowTestId: string;
  readonly otherRowTestId: string;
  readonly triggerTestId: string;
  readonly entries: ReadonlyArray<string>;
  /** What a tap opens. */
  readonly openedId: string;
}

const ROWS: ReadonlyArray<TouchRowCase> = [
  {
    name: "switcher terminal",
    url: `${fixture("switcher-terminal-rows")}?app=1`,
    rowTestId: "switcher-terminal-row-switcher-terminal-1",
    otherRowTestId: "switcher-terminal-row-switcher-terminal-2",
    triggerTestId: "switcher-more-switcher-terminal-1",
    entries: ["Rename", "Copy ID", "Close"],
    openedId: "switcher-terminal-1",
  },
  {
    name: "artifact",
    url: `${fixture("task-panel-tabs")}?drawer=1&view=artifacts&tree=1`,
    rowTestId: "epic-sidebar-item-task-panel-tabs-plan",
    otherRowTestId: "epic-sidebar-item-task-panel-tabs-ticket",
    triggerTestId: "epic-sidebar-more-task-panel-tabs-plan",
    entries: [
      "Export as Markdown",
      "Export as PDF",
      "Export with nested artifacts as Markdown ZIP",
      "Export with nested artifacts as PDF ZIP",
      "Rename",
      "Copy ID",
      "Delete",
    ],
    openedId: "task-panel-tabs-plan",
  },
  {
    name: "bot",
    url: `${fixture("task-panel-tabs")}?drawer=1&view=bots&thread=1&many=0`,
    rowTestId: "task-panel-bot-menu-host-task-panel-tabs-bot",
    otherRowTestId: "task-panel-thread-menu-host-task-panel-tabs-thread",
    triggerTestId: "epic-sidebar-more-task-panel-tabs-bot",
    entries: [
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
      "Archive",
      "Delete",
    ],
    openedId: "task-panel-tabs-bot",
  },
  {
    name: "live thread",
    url: `${fixture("task-panel-tabs")}?drawer=1&view=bots&thread=1&many=0`,
    rowTestId: "task-panel-thread-menu-host-task-panel-tabs-thread",
    otherRowTestId: "task-panel-bot-menu-host-task-panel-tabs-bot",
    triggerTestId: "epic-sidebar-more-task-panel-tabs-thread",
    entries: ["Rename", "Copy ID", "Archive", "Share with task", "Delete"],
    openedId: "task-panel-tabs-thread",
  },
  {
    name: "archived thread",
    url: `${fixture("task-panel-tabs")}?drawer=1&view=bots&thread=1&archived=1&many=0`,
    rowTestId: "task-panel-archived-thread-row",
    otherRowTestId: "task-panel-bot-menu-host-task-panel-tabs-bot",
    triggerTestId: "epic-sidebar-more-task-panel-tabs-archived-thread",
    entries: ["Rename", "Copy ID", "Unarchive", "Share with task", "Delete"],
    openedId: "task-panel-tabs-archived-thread",
  },
];

function menu(page: Page): Locator {
  return page.getByRole("menu");
}

function scrollUrl(rowCase: TouchRowCase): string {
  if (rowCase.name === "artifact") return `${rowCase.url}&scrolltree=1`;
  const many = rowCase.url.replace("&many=0", "&many=1");
  return rowCase.name === "bot" || rowCase.name === "live thread"
    ? `${many}&archived=1`
    : many;
}

function desktopUrl(rowCase: TouchRowCase): string {
  return rowCase.name === "switcher terminal"
    ? fixture("switcher-terminal-rows")
    : rowCase.url;
}

async function touchStart(page: Page, row: Locator): Promise<CDPSession> {
  const box = await row.boundingBox();
  if (box === null) throw new Error("touch row has no box");
  return touchStartAt(page, {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
  });
}

async function touchStartAt(
  page: Page,
  point: { readonly x: number; readonly y: number },
): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ ...point, id: 1 }],
  });
  return cdp;
}

async function touchTapAt(
  page: Page,
  point: { readonly x: number; readonly y: number },
): Promise<void> {
  await page.touchscreen.tap(point.x, point.y);
}

async function rowTapPoints(
  page: Page,
  rowCase: TouchRowCase,
  row: Locator,
): Promise<ReadonlyArray<{ readonly x: number; readonly y: number }>> {
  const box = await row.boundingBox();
  if (box === null) throw new Error("touch row has no box");
  const rightEdge = Math.round(box.x + box.width - 1);
  let edgeX = rightEdge;
  if (rowCase.name === "artifact") {
    const add = page.getByTestId("epic-sidebar-add-task-panel-tabs-plan");
    if ((await add.count()) > 0) {
      const y = Math.round(box.y + box.height / 2);
      while (
        edgeX > box.x &&
        (await add.evaluate(
          (node, point) => {
            const hit = document.elementFromPoint(point.x, point.y);
            return hit !== null && (hit === node || node.contains(hit));
          },
          { x: edgeX, y },
        ))
      ) {
        edgeX -= 1;
      }
    }
  }
  return [
    {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
    },
    { x: edgeX, y: Math.round(box.y + box.height / 2) },
  ];
}

async function endTouch(cdp: CDPSession): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await cdp.detach();
}

async function openTileIds(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => {
    const terminal = (window as TerminalRowsWindow).__terminalRowsProbe;
    if (terminal !== undefined) return terminal.openTileIds();
    return window.__taskPanelProbe?.openedTiles() ?? [];
  });
}

test.describe("coarse pointer rows", () => {
  test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 1 });

  for (const rowCase of ROWS) {
    test(`${rowCase.name}: touch hold opens its menu while the finger stays down`, async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(rowCase.url);
      const trigger = page.getByTestId(rowCase.triggerTestId);
      const row = page.getByTestId(rowCase.rowTestId).first();
      await expect(row).toBeVisible();
      await expect(trigger.locator("svg")).toHaveCount(0);
      await expect(trigger).toHaveAttribute("data-row-press-trigger", /.+/u);
      await expect(trigger).toHaveCSS("pointer-events", "none");
      await expect(menu(page)).toHaveCount(0);
      await expect(page.getByRole("menuitem")).toHaveCount(0);

      await trigger.evaluate((node) => {
        if (!(node instanceof HTMLButtonElement)) {
          throw new Error("row menu trigger is not a button");
        }
        node.click();
      });
      await expect(menu(page)).toBeVisible();
      await expect(menu(page).getByRole("menuitem")).toHaveText(
        rowCase.entries,
      );
      await page.keyboard.press("Escape");
      await expect(menu(page)).toBeHidden();

      const openedBefore = await openTileIds(page);
      const cdp = await touchStart(page, row);
      await page.clock.fastForward(700);
      await expect(menu(page)).toBeVisible();
      await expect(menu(page).getByRole("menuitem")).toHaveText(
        rowCase.entries,
      );
      if (rowCase.name === "archived thread") {
        expect(
          await page.evaluate(() => window.getSelection()?.toString()),
        ).toBe("");
      }
      await endTouch(cdp);
      await expect(menu(page)).toBeVisible();
      expect(await openTileIds(page)).toEqual(openedBefore);

      await page.keyboard.press("Escape");
      await expect(menu(page)).toBeHidden();
      await trigger.evaluate((node) => {
        if (!(node instanceof HTMLButtonElement)) {
          throw new Error("row menu trigger is not a button");
        }
        node.click();
      });
      await expect(menu(page)).toBeVisible();
      await expect(menu(page).getByRole("menuitem")).toHaveText(
        rowCase.entries,
      );
    });

    for (const [pointName, pointIndex] of [
      ["middle", 0],
      ["right edge", 1],
    ] as const) {
      test(`${rowCase.name}: a tap at the ${pointName} opens its row`, async ({
        page,
      }) => {
        await page.clock.install();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(rowCase.url);
        const row = page.getByTestId(rowCase.rowTestId).first();
        await expect(row).toBeVisible();
        const before = await openTileIds(page);
        const points = await rowTapPoints(page, rowCase, row);
        const point = points.at(pointIndex);
        if (point === undefined) throw new Error("tap point is missing");
        const pageNow = await page.evaluate(() => Date.now());
        await page.clock.pauseAt(pageNow + 5_000);
        const cdp = await touchStartAt(page, point);
        await page.clock.runFor(600);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await cdp.detach();
        await page.clock.runFor(700);
        const { openedId } = rowCase;
        expect(before.some((id) => id.includes(openedId))).toBe(false);
        await expect
          .poll(async () =>
            (await openTileIds(page)).some((id) => id.includes(openedId)),
          )
          .toBe(true);
        await expect(menu(page)).toHaveCount(0);
      });
    }

    test(`${rowCase.name}: real scroll and sideways drag cancel the hold`, async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width: 844, height: 390 });
      await page.goto(scrollUrl(rowCase));
      const row = page.getByTestId(rowCase.rowTestId).first();
      await expect(row).toBeVisible();
      const beforeOpen = await openTileIds(page);
      const scrollFound = await row.evaluate((node) => {
        let ancestor = node.parentElement;
        while (ancestor !== null) {
          const style = getComputedStyle(ancestor);
          if (
            ancestor.scrollHeight > ancestor.clientHeight + 1 &&
            (style.overflowY === "auto" || style.overflowY === "scroll")
          ) {
            ancestor.dataset.rowMenuScrollProbe = "true";
            return true;
          }
          ancestor = ancestor.parentElement;
        }
        return false;
      });
      const scrollMetrics = await row.evaluate((node) => {
        const ancestors: Array<{
          readonly tag: string;
          readonly className: string;
          readonly overflowY: string;
          readonly clientHeight: number;
          readonly scrollHeight: number;
        }> = [];
        let ancestor = node.parentElement;
        while (ancestor !== null) {
          const style = getComputedStyle(ancestor);
          ancestors.push({
            tag: ancestor.tagName,
            className: String(ancestor.className),
            overflowY: style.overflowY,
            clientHeight: ancestor.clientHeight,
            scrollHeight: ancestor.scrollHeight,
          });
          ancestor = ancestor.parentElement;
        }
        return ancestors;
      });
      expect(scrollFound, JSON.stringify(scrollMetrics)).toBe(true);
      const scrollContainer = page.locator(
        '[data-row-menu-scroll-probe="true"]',
      );
      const scrollTopBefore = await scrollContainer.evaluate(
        (node) => node.scrollTop,
      );
      const box = await row.boundingBox();
      if (box === null) throw new Error("scroll row has no box");
      const point = {
        x: Math.round(box.x + box.width / 2),
        y: Math.round(box.y + box.height / 2),
      };
      const cdp = await touchStartAt(page, point);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: point.x, y: point.y - 2, id: 1 }],
      });
      await page.clock.fastForward(700);
      await expect(menu(page)).toHaveCount(0);
      expect(await openTileIds(page)).toEqual(beforeOpen);
      for (const offset of [20, 40, 60, 80]) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: point.x, y: point.y - offset, id: 1 }],
        });
      }
      const scrollTopAfter = await scrollContainer.evaluate(
        (node) => node.scrollTop,
      );
      expect(scrollTopAfter).toBeGreaterThan(scrollTopBefore);
      await page.clock.fastForward(700);
      await expect(menu(page)).toHaveCount(0);
      expect(await openTileIds(page)).toEqual(beforeOpen);
      await endTouch(cdp);
      await expect(menu(page)).toHaveCount(0);
      expect(await openTileIds(page)).toEqual(beforeOpen);

      await page.goto(rowCase.url);
      const sidewaysRow = page.getByTestId(rowCase.rowTestId).first();
      await expect(sidewaysRow).toBeVisible();
      const sidewaysBefore = await openTileIds(page);
      const sidewaysBox = await sidewaysRow.boundingBox();
      if (sidewaysBox === null) throw new Error("drag row has no box");
      const sidewaysPoint = {
        x: Math.round(sidewaysBox.x + sidewaysBox.width / 2),
        y: Math.round(sidewaysBox.y + sidewaysBox.height / 2),
      };
      const sidewaysCdp = await touchStartAt(page, sidewaysPoint);
      await sidewaysCdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: sidewaysPoint.x + 24, y: sidewaysPoint.y, id: 1 }],
      });
      await page.clock.fastForward(700);
      await expect(menu(page)).toHaveCount(0);
      await endTouch(sidewaysCdp);
      expect(await openTileIds(page)).toEqual(sidewaysBefore);
    });

    test(`${rowCase.name}: a later second finger cancels a pending hold and cannot open another menu`, async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(rowCase.url);
      const first = page.getByTestId(rowCase.rowTestId).first();
      const second = page.getByTestId(rowCase.otherRowTestId).first();
      await expect(first).toBeVisible();
      await expect(second).toBeVisible();
      const firstBox = await first.boundingBox();
      const secondBox = await second.boundingBox();
      if (firstBox === null || secondBox === null)
        throw new Error("one of the two rows has no box");
      const firstPoint = {
        x: Math.round(firstBox.x + firstBox.width / 2),
        y: Math.round(firstBox.y + firstBox.height / 2),
      };
      const secondPoint = {
        x: Math.round(secondBox.x + secondBox.width / 2),
        y: Math.round(secondBox.y + secondBox.height / 2),
      };
      const cdp = await touchStartAt(page, firstPoint);
      await page.clock.fastForward(300);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { ...firstPoint, id: 1 },
          { ...secondPoint, id: 2 },
        ],
      });
      await page.clock.fastForward(700);
      await expect(menu(page)).toHaveCount(0);
      await endTouch(cdp);

      await page.goto(rowCase.url);
      const heldRow = page.getByTestId(rowCase.rowTestId).first();
      const heldOther = page.getByTestId(rowCase.otherRowTestId).first();
      await expect(heldRow).toBeVisible();
      await expect(heldOther).toBeVisible();
      const heldBox = await heldRow.boundingBox();
      const otherBox = await heldOther.boundingBox();
      if (heldBox === null || otherBox === null)
        throw new Error("one of the two held rows has no box");
      const heldPoint = {
        x: Math.round(heldBox.x + heldBox.width / 2),
        y: Math.round(heldBox.y + heldBox.height / 2),
      };
      const otherPoint = {
        x: Math.round(otherBox.x + otherBox.width / 2),
        y: Math.round(otherBox.y + otherBox.height / 2),
      };
      const heldCdp = await touchStartAt(page, heldPoint);
      await page.clock.fastForward(700);
      await expect(menu(page)).toHaveCount(1);
      await heldCdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { ...heldPoint, id: 1 },
          { ...otherPoint, id: 2 },
        ],
      });
      await page.clock.fastForward(700);
      await expect(menu(page)).toHaveCount(1);
      await expect(menu(page).getByRole("menuitem")).toHaveText(
        rowCase.entries,
      );
      await endTouch(heldCdp);
    });

    test(`${rowCase.name}: a second finger tapping the row under its open menu never opens the row`, async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(rowCase.url);
      const row = page.getByTestId(rowCase.rowTestId).first();
      await expect(row).toBeVisible();
      const openedBefore = await openTileIds(page);
      const box = await row.boundingBox();
      if (box === null) throw new Error("row has no touch position");
      const firstPoint = {
        x: Math.round(box.x + box.width / 2),
        y: Math.round(box.y + box.height / 2),
      };
      const secondPoint = { x: firstPoint.x + 16, y: firstPoint.y };
      const cdp = await touchStartAt(page, firstPoint);
      await page.clock.fastForward(700);
      await expect(menu(page)).toHaveCount(1);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { ...firstPoint, id: 1 },
          { ...secondPoint, id: 2 },
        ],
      });
      await expect(menu(page)).toHaveCount(1);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [{ ...secondPoint, id: 2 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
      await nextFrames(page, 2);
      // The open menu takes the row's touches, so that tap is one outside the
      // menu and may close it.
      expect(await menu(page).count()).toBeLessThanOrEqual(1);
      expect(await openTileIds(page)).toEqual(openedBefore);
    });

    test(`${rowCase.name}: Tab and Enter opens its menu with the first item focused`, async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(rowCase.url);
      const trigger = page.getByTestId(rowCase.triggerTestId);
      await expect(page.getByTestId(rowCase.rowTestId).first()).toBeVisible();
      let reached = false;
      for (let index = 0; index < 100; index += 1) {
        await page.keyboard.press("Tab");
        reached = await trigger.evaluate(
          (node) => node === document.activeElement,
        );
        if (reached) break;
      }
      expect(reached).toBe(true);
      await page.keyboard.press("Enter");
      await expect(menu(page)).toBeVisible();
      await expect(menu(page).getByRole("menuitem").first()).toBeFocused();
    });
  }

  for (const rowCase of [
    {
      name: "Release plan",
      url: `${fixture("task-panel-tabs")}?drawer=1&sheet=1&view=artifacts&tree=1`,
      rowTestId: "epic-sidebar-item-task-panel-tabs-plan",
      triggerTestId: "epic-sidebar-more-task-panel-tabs-plan",
      confirmsDelete: false,
    },
    {
      name: "Review thread",
      url: `${fixture("task-panel-tabs")}?drawer=1&sheet=1&view=bots&thread=1&many=0`,
      rowTestId: "task-panel-thread-menu-host-task-panel-tabs-thread",
      triggerTestId: "epic-sidebar-more-task-panel-tabs-thread",
      confirmsDelete: true,
    },
  ]) {
    const action = rowCase.confirmsDelete
      ? "Cancel in the drawer"
      : "Delete without confirmation in the drawer";
    test(`${rowCase.name}: ${action} restores its first Tab focus ring`, async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(rowCase.url);
      const sheet = page.getByTestId("mobile-task-panel-drawer");
      const row = page.getByTestId(rowCase.rowTestId);
      const trigger = page.getByTestId(rowCase.triggerTestId);
      await expect(sheet).toBeVisible();
      await expect(row).toBeVisible();
      const cdp = await touchStart(page, row);
      await page.clock.fastForward(700);
      await expect(menu(page)).toBeVisible();
      await endTouch(cdp);

      const deleteItem = menu(page).getByRole("menuitem", { name: "Delete" });
      const deleteBox = await deleteItem.boundingBox();
      if (deleteBox === null) throw new Error("Delete has no touch position");
      await touchTapAt(page, {
        x: Math.round(deleteBox.x + deleteBox.width / 2),
        y: Math.round(deleteBox.y + deleteBox.height / 2),
      });
      const cancel = page.getByRole("button", { name: "Cancel" });
      if (rowCase.confirmsDelete) {
        await expect(cancel).toBeVisible();
        const cancelBox = await cancel.boundingBox();
        if (cancelBox === null) throw new Error("Cancel has no touch position");
        await touchTapAt(page, {
          x: Math.round(cancelBox.x + cancelBox.width / 2),
          y: Math.round(cancelBox.y + cancelBox.height / 2),
        });
      } else {
        await expect(menu(page)).toHaveCount(0);
        await expect(row).toBeInViewport();
        await expect(trigger).toBeFocused();
      }
      await expect(cancel).toBeHidden();
      expect(
        await trigger.evaluate((node) =>
          node.getAttribute("data-row-press-trigger"),
        ),
      ).toBe("no-ring");
      expect(
        await trigger.evaluate((node) => {
          const host = node.closest<HTMLElement>(".touch-chrome");
          if (host === null) throw new Error("row host is missing");
          return getComputedStyle(host).outlineStyle;
        }),
      ).toBe("none");

      let reached = false;
      let previousFocusWasInsideSheet = false;
      for (let index = 0; index < 150; index += 1) {
        previousFocusWasInsideSheet = await sheet.evaluate((node) =>
          node.contains(document.activeElement),
        );
        await page.keyboard.press("Tab");
        reached = await trigger.evaluate(
          (node) => node === document.activeElement,
        );
        if (reached) break;
      }
      expect(reached).toBe(true);
      expect(previousFocusWasInsideSheet).toBe(true);
      await expect(trigger).toBeFocused();
      expect(
        await trigger.evaluate((node) => node.matches(":focus-visible")),
      ).toBe(true);
      await expect(trigger).toHaveAttribute("data-row-press-trigger", "ring");
      expect(
        await trigger.evaluate((node) => {
          const host = node.closest<HTMLElement>(".touch-chrome");
          if (host === null) throw new Error("row host is missing");
          const style = getComputedStyle(host);
          return {
            outlineStyle: style.outlineStyle,
            outlineWidth: style.outlineWidth,
          };
        }),
      ).toEqual({ outlineStyle: "solid", outlineWidth: "2px" });
    });
  }

  test("a touch outside the menu in the drawer returns focus with no outline", async ({
    page,
  }) => {
    await page.clock.install();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `${fixture("task-panel-tabs")}?drawer=1&sheet=1&view=artifacts&tree=1`,
    );
    const sheet = page.getByTestId("mobile-task-panel-drawer");
    const row = page.getByTestId("epic-sidebar-item-task-panel-tabs-plan");
    const trigger = page.getByTestId("epic-sidebar-more-task-panel-tabs-plan");
    await expect(sheet).toBeVisible();
    const cdp = await touchStart(page, row);
    await page.clock.fastForward(700);
    await expect(menu(page)).toBeVisible();
    await endTouch(cdp);

    const sheetBox = await sheet.boundingBox();
    const menuBox = await menu(page).boundingBox();
    if (sheetBox === null || menuBox === null)
      throw new Error("sheet or menu has no touch position");
    const outside = {
      x: Math.round(sheetBox.x + sheetBox.width / 2),
      y: Math.round(sheetBox.y + sheetBox.height - 20),
    };
    expect(
      outside.x < menuBox.x ||
        outside.x > menuBox.x + menuBox.width ||
        outside.y < menuBox.y ||
        outside.y > menuBox.y + menuBox.height,
    ).toBe(true);
    await touchTapAt(page, outside);
    await expect(menu(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(
      await trigger.evaluate((node) => {
        const host = node.closest<HTMLElement>(".touch-chrome");
        if (host === null) throw new Error("row host is missing");
        return getComputedStyle(host).outlineStyle;
      }),
    ).toBe("none");
  });
});

test.describe("fine pointer rows", () => {
  test.use({ isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  for (const rowCase of ROWS.filter(
    ({ name }) => name === "bot" || name === "live thread",
  )) {
    test(`${rowCase.name}: mouse keeps its dots in the phone drawer`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(rowCase.url);
      const trigger = page.getByTestId(rowCase.triggerTestId);
      await expect(page.getByTestId(rowCase.rowTestId).first()).toBeVisible();
      await expect(trigger.locator("svg")).toHaveCount(1);
      await expect(trigger).not.toHaveAttribute(
        "data-row-press-trigger",
        /.+/u,
      );
      expect(
        await trigger.evaluate((node) => getComputedStyle(node).opacity),
      ).toBe("1");
      await trigger.hover();
      await trigger.click();
      await expect(menu(page)).toBeVisible();
      await expect(menu(page).getByRole("menuitem")).toHaveText(
        rowCase.entries,
      );
    });
  }
});

test.describe("desktop pointer rows", () => {
  test.use({ isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  for (const rowCase of ROWS.filter(
    ({ name }) => name === "artifact" || name === "switcher terminal",
  )) {
    test(`${rowCase.name}: mouse shows its dots and opens the same menu`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(desktopUrl(rowCase));
      const row = page.getByTestId(rowCase.rowTestId).first();
      const trigger = page.getByTestId(rowCase.triggerTestId);
      await expect(row).toBeVisible();
      await expect(trigger.locator("svg")).toHaveCount(1);
      await expect(trigger).not.toHaveAttribute(
        "data-row-press-trigger",
        /.+/u,
      );
      const atRest = await trigger.evaluate(
        (node) => getComputedStyle(node).opacity,
      );
      if (rowCase.name === "artifact") {
        expect(atRest).toBe("0");
        await row.hover();
        await expect(trigger).toHaveCSS("opacity", "1");
      } else {
        expect(atRest).toBe("1");
      }
      await trigger.click();
      await expect(menu(page)).toBeVisible();
      await expect(menu(page).getByRole("menuitem")).toHaveText(
        rowCase.entries,
      );
    });
  }
});
