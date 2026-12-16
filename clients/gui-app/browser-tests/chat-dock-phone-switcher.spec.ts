import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const CHIP_ROW = '[data-testid="chat-dock-chip-row"]';
const PILL = '[data-testid="chat-dock-compact-strip"]';
const PHONE_CHIP = "[data-dock-phone-chip]";
const WORKING_STATUS = '[data-testid="courier-working-status"]';
const DOCK = '[data-testid="chat-lower-dock"]';
const DOCK_FRAME = '[data-testid="chat-dock-frame"]';
const SWITCHER = '[data-testid="chat-dock-switcher"]';
const ATTACHED_SLOT = '[data-testid="chat-dock-attached-panel-slot"]';
const COMPOSER = "[data-composer-shell]";
const RECONNECTING = '[data-testid="chat-composer-reconnecting"]';

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

async function waitForStableBoxAcrossFrames(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const settled = await locator.evaluate(
    (element) =>
      new Promise<boolean>((resolve) => {
        let previous: ReadonlyArray<number> | null = null;
        let stableFrames = 0;
        let frameCount = 0;
        const sample = (): void => {
          frameCount += 1;
          if (frameCount > 600) {
            resolve(false);
            return;
          }
          const rect = element.getBoundingClientRect();
          const current = [rect.x, rect.y, rect.width, rect.height];
          const previousBox = previous;
          if (
            previousBox !== null &&
            current.every((value, index) => value === previousBox[index])
          ) {
            stableFrames += 1;
          } else {
            stableFrames = 0;
          }
          previous = current;
          if (stableFrames >= 4) {
            resolve(true);
            return;
          }
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }),
  );
  expect(settled).toBe(true);
}

const right = (box: Box): number => box.x + box.width;
const bottom = (box: Box): number => box.y + box.height;

async function openDock(
  page: Page,
  params: Record<string, string>,
): Promise<void> {
  const query = new URLSearchParams({
    theme: "dark",
    doing: "thinking",
    ...params,
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator(COMPOSER)).toBeVisible();
  await expect(page.locator(PILL)).toBeVisible();
  await nextFrames(page, 4);
}

async function openKeyboardRow(
  page: Page,
  params: Record<string, string>,
): Promise<void> {
  const query = new URLSearchParams({
    theme: "dark",
    doing: "thinking",
    keyboardRow: "1",
    ...params,
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(
    page.locator('[data-testid="keyboard-row-fallback"]'),
  ).toBeVisible();
  await nextFrames(page, 4);
}

async function setDockState(
  page: Page,
  patch: {
    readonly agents?: number;
    readonly failed?: number;
    readonly chips?: "none" | "one" | "many";
  },
): Promise<void> {
  await page.evaluate((next) => window.__lowerDock?.set(next), patch);
  await nextFrames(page, 4);
}

for (const width of [390, 360] as const) {
  test.describe(`phone single chip and switcher at ${String(width)}px`, () => {
    test.use({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });

    test("shows one chip chosen by urgency order (failed, then working, then activeAgents)", async ({
      page,
    }) => {
      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "3",
        chips: "many",
        view: "bots",
      });

      const pillButtons = page.locator(`${PILL} button[data-chat-dock-chip]`);
      await expect(pillButtons).toHaveCount(1);
      await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
        "data-dock-phone-chip",
        "failed",
      );
      await expect(pillButtons.first()).toHaveAttribute(
        "data-testid",
        "courier-failed-workers-chip",
      );
      await expect(page.locator(`${PILL} [data-chip-more]`)).toHaveText("+4");

      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "0",
        chips: "many",
        view: "bots",
      });

      await expect(pillButtons).toHaveCount(1);
      await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
        "data-dock-phone-chip",
        "working",
      );
      await expect(pillButtons.first()).toHaveAttribute(
        "data-testid",
        "courier-workers-chip",
      );
      await expect(page.locator(`${PILL} [data-chip-more]`)).toHaveText("+3");

      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "0",
        chips: "many",
        view: "detailed",
        chat: "agent",
      });

      await expect(pillButtons).toHaveCount(1);
      await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
        "data-dock-phone-chip",
        "activeAgents",
      );
      await expect(pillButtons.first()).toHaveAttribute(
        "data-testid",
        "chat-dock-chip-activeAgents",
      );
      await expect(page.locator(`${PILL} [data-chip-more]`)).toHaveText("+3");
    });

    test("keeps one line with the status text left of the single chip", async ({
      page,
    }) => {
      await openDock(page, {
        working: "waiting",
        agents: "13",
        failed: "2",
        chips: "many",
        view: "bots",
      });

      await expect(
        page.locator(`${PILL} button[data-chat-dock-chip]`),
      ).toHaveCount(1);

      const line = await boxOf(page.locator(CHIP_ROW));
      const pill = await boxOf(page.locator(PILL));
      const status = await boxOf(page.locator(WORKING_STATUS));
      expect(line.height).toBeLessThanOrEqual(pill.height + 1);
      expect(right(status)).toBeLessThanOrEqual(pill.x + 0.5);
      expect(status.y).toBeLessThan(bottom(pill));
      expect(pill.y).toBeLessThan(bottom(status));
      expect(pill.x).toBeGreaterThanOrEqual(0);
      expect(right(pill)).toBeLessThanOrEqual(width + 0.5);
    });

    test("tapping the chip opens the switcher in the frame above the list, tabs swap in place, and tapping the chip closes it", async ({
      page,
    }) => {
      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "2",
        chips: "many",
        view: "bots",
      });

      const chip = page.locator(`${PHONE_CHIP} button`);
      await expect(chip).toHaveCount(1);
      await chip.click();
      await nextFrames(page, 4);

      const switcher = page.locator(SWITCHER);
      const failedList = page.locator('[data-worker-list="failed"]');
      await expect(switcher).toBeVisible();
      await expect(failedList).toBeVisible();

      const switcherInFrame = await page.evaluate(
        ([frameSelector, switcherSelector]) => {
          const frame = document.querySelector(frameSelector);
          const node = document.querySelector(switcherSelector);
          return frame !== null && node !== null && frame.contains(node);
        },
        [DOCK_FRAME, SWITCHER] as const,
      );
      expect(switcherInFrame).toBe(true);

      const switcherBox = await boxOf(switcher);
      const listBox = await boxOf(failedList);
      expect(bottom(switcherBox)).toBeLessThanOrEqual(listBox.y + 1);

      const filesTab = page.locator(
        '[data-testid="chat-dock-switcher-filesChanged"]',
      );
      await filesTab.click();
      await nextFrames(page, 4);

      await expect(filesTab).toHaveAttribute("aria-selected", "true");
      await expect(
        page.locator('[data-testid="chat-dock-switcher-failed"]'),
      ).toHaveAttribute("aria-selected", "false");
      await expect(page.locator("[data-worker-list]")).toHaveCount(0);
      await expect(
        page.locator('[data-testid="chat-dock-attached-panel"]'),
      ).toHaveAttribute("data-dock-section", "filesChanged");

      await chip.click();
      await nextFrames(page, 4);

      await expect(switcher).toHaveCount(0);
      await expect(page.locator("[data-worker-list]")).toHaveCount(0);
      await expect(
        page.locator('[data-testid="chat-dock-attached-panel"]'),
      ).toHaveCount(0);
    });

    test("keeps both top corners of the message box rounded when the reconnecting notice sits under the one chip", async ({
      page,
    }) => {
      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "2",
        chips: "many",
        view: "bots",
        reconnecting: "1",
      });

      await expect(page.locator(RECONNECTING)).toBeVisible();
      await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
        "data-dock-phone-chip",
        "failed",
      );

      const radii = await page.locator(COMPOSER).evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          topLeft: style.borderTopLeftRadius,
          topRight: style.borderTopRightRadius,
        };
      });
      expect(radii.topLeft).not.toBe("0px");
      expect(radii.topRight).not.toBe("0px");
    });
  });
}

test.describe("phone single chip and switcher in short landscape 667x375", () => {
  test.use({ viewport: { width: 667, height: 375 }, deviceScaleFactor: 1 });

  test("keeps one width with the box, flush right chip, one line, and switcher inside the frame", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
    });

    await expect(
      page.locator(`${PILL} button[data-chat-dock-chip]`),
    ).toHaveCount(1);
    await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
      "data-dock-phone-chip",
      "failed",
    );

    const column = await boxOf(page.locator(`${DOCK} > div`));
    const composer = await boxOf(page.locator(COMPOSER));
    const pill = await boxOf(page.locator(PILL));
    const line = await boxOf(page.locator(CHIP_ROW));

    expect(Math.abs(column.x - composer.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(right(column) - right(composer))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(right(pill) - right(composer))).toBeLessThanOrEqual(0.5);
    expect(line.height).toBeLessThanOrEqual(pill.height + 1);

    await page.locator(`${PHONE_CHIP} button`).click();
    await nextFrames(page, 4);

    await expect(page.locator(SWITCHER)).toBeVisible();
    const switcherInFrame = await page.evaluate(
      ([frameSelector, switcherSelector]) => {
        const frame = document.querySelector(frameSelector);
        const node = document.querySelector(switcherSelector);
        return frame !== null && node !== null && frame.contains(node);
      },
      [DOCK_FRAME, SWITCHER] as const,
    );
    expect(switcherInFrame).toBe(true);
  });

  test("keeps the first Failed row inside the visible short-landscape dock strip", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "3",
      chips: "many",
      view: "bots",
      list: "failed",
    });

    const firstRow = page
      .locator('[data-worker-list="failed"] [data-testid="courier-worker-row"]')
      .first();
    await expect(firstRow).toBeVisible();
    const visibleBounds = await firstRow.evaluate((row) => {
      let clip = row.parentElement;
      while (clip !== null) {
        const style = getComputedStyle(clip);
        if (
          !clip.hasAttribute("data-worker-list") &&
          (style.overflowY === "auto" || style.overflowY === "scroll")
        )
          break;
        clip = clip.parentElement;
      }
      if (clip === null)
        throw new Error("short-landscape scroll strip is missing");
      const rowBox = row.getBoundingClientRect();
      const clipBox = clip.getBoundingClientRect();
      return {
        rowTop: rowBox.top,
        rowBottom: rowBox.bottom,
        clipTop: clipBox.top,
        clipBottom: clipBox.bottom,
      };
    });
    expect(visibleBounds.rowTop).toBeGreaterThanOrEqual(
      visibleBounds.clipTop - 0.5,
    );
    expect(visibleBounds.rowBottom).toBeLessThanOrEqual(
      visibleBounds.clipBottom + 0.5,
    );
  });
});

test.describe("phone switcher tabs", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

  test("exposes one tab stop, selected tabs label the panel, and arrows/Home/End navigate", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
    });
    await page.locator(`${PHONE_CHIP} button`).click();

    const tablist = page.getByRole("tablist", { name: "Lists" });
    const tabs = tablist.getByRole("tab");
    await expect(tablist).toBeVisible();
    await expect(tabs).toHaveCount(5);
    const failed = page.locator('[data-testid="chat-dock-switcher-failed"]');
    const working = page.locator('[data-testid="chat-dock-switcher-working"]');
    await expect(failed).toHaveAttribute("aria-selected", "true");

    await page.locator(`${PHONE_CHIP} button`).focus();
    await page.keyboard.press("Tab");
    await expect(failed).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator(':focus[role="tab"]')).toHaveCount(0);

    const assertPanelNamesSelectedTab = async (): Promise<void> => {
      const selected = page.locator('[role="tab"][aria-selected="true"]');
      const selectedId = await selected.getAttribute("id");
      await expect(page.locator('[role="tabpanel"]')).toHaveAttribute(
        "aria-labelledby",
        selectedId ?? "",
      );
    };
    await assertPanelNamesSelectedTab();

    await failed.focus();
    await page.keyboard.press("ArrowRight");
    await expect(failed).toHaveAttribute("aria-selected", "true");
    await expect(working).toBeFocused();
    await assertPanelNamesSelectedTab();

    await page.keyboard.press("Enter");
    await expect(working).toHaveAttribute("aria-selected", "true");
    await assertPanelNamesSelectedTab();
    await page.keyboard.press("Home");
    await expect(failed).toBeFocused();
    await expect(working).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Space");
    await expect(failed).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    const lastTab = tabs.last();
    await expect(lastTab).toBeFocused();
    await expect(failed).toHaveAttribute("aria-selected", "true");
  });

  test("moves an emptied open list to the nearest section, closes when the last section empties, and omits a one-section switcher", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
    });
    await page.locator(`${PHONE_CHIP} button`).click();
    await expect(
      page.locator('[data-testid="chat-dock-switcher-failed"]'),
    ).toHaveAttribute("aria-selected", "true");

    const chip = page.locator(`${PHONE_CHIP} button`);
    await chip.click();
    await expect(page.locator(SWITCHER)).toHaveCount(0);
    await setDockState(page, { failed: 0 });
    await expect(page.locator(SWITCHER)).toHaveCount(0);
    await setDockState(page, { failed: 2 });
    await chip.click();

    await setDockState(page, { failed: 0 });
    await expect(
      page.locator('[data-testid="chat-dock-switcher-working"]'),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-worker-list="working"]')).toBeVisible();

    await setDockState(page, { agents: 0 });
    await expect(
      page.locator('[data-testid="chat-dock-switcher-filesChanged"]'),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      page.locator('[data-testid="chat-dock-attached-panel"]'),
    ).toBeVisible();

    await setDockState(page, { chips: "none" });
    await expect(page.locator(SWITCHER)).toHaveCount(0);
    await expect(
      page.locator('[data-testid="chat-dock-attached-panel"]'),
    ).toHaveCount(0);

    await setDockState(page, { chips: "one" });
    const singleChip = page.locator(`${PHONE_CHIP} button`);
    await singleChip.click();
    await expect(page.locator(SWITCHER)).toHaveCount(0);
    await expect(
      page.locator('[data-testid="chat-dock-attached-panel"]'),
    ).toBeVisible();
    await singleChip.click();
    await expect(
      page.locator('[data-testid="chat-dock-attached-panel"]'),
    ).toHaveCount(0);
  });

  test("keeps focus on the matching segment or tab across the 768px breakpoint and reveals Todo at 360px", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
    });
    await page.locator(`${PHONE_CHIP} button`).click();
    const todoTab = page.locator('[data-testid="chat-dock-switcher-todo"]');
    await todoTab.click();

    await page.setViewportSize({ width: 900, height: 800 });
    const todoSegment = page.locator('[data-testid="chat-dock-chip-todo"]');
    await expect(todoSegment).toBeFocused();

    await page.setViewportSize({ width: 360, height: 844 });
    const returnedTodoTab = page.locator(
      '[data-testid="chat-dock-switcher-todo"]',
    );
    await expect(returnedTodoTab).toBeFocused();
    const visibleEdges = await returnedTodoTab.evaluate((tab) => {
      const viewport = tab.parentElement?.parentElement;
      if (viewport === null || viewport === undefined) {
        throw new Error("switcher scroll viewport is missing");
      }
      const tabBox = tab.getBoundingClientRect();
      const viewportBox = viewport.getBoundingClientRect();
      return {
        tabLeft: tabBox.left,
        tabRight: tabBox.right,
        viewLeft: viewportBox.left,
        viewRight: viewportBox.right,
      };
    });
    expect(visibleEdges.tabLeft).toBeGreaterThanOrEqual(
      visibleEdges.viewLeft - 0.5,
    );
    expect(visibleEdges.tabRight).toBeLessThanOrEqual(
      visibleEdges.viewRight + 0.5,
    );
  });

  test("returns focus to the Todo segment after the phone chip stands in for it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDock(page, {
      working: "none",
      agents: "0",
      failed: "0",
      chips: "many",
      view: "detailed",
    });
    const todoSegment = page.locator('[data-testid="chat-dock-chip-todo"]');
    await todoSegment.focus();

    await page.setViewportSize({ width: 767, height: 844 });
    await expect(page.locator(`${PHONE_CHIP} button`)).toBeFocused();

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(todoSegment).toBeFocused();
  });

  test("restores each worker list's scroll position when switching back", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "30",
      failed: "3",
      chips: "many",
      view: "bots",
      list: "working",
    });
    const workersTab = page.locator(
      '[data-testid="chat-dock-switcher-working"]',
    );
    await expect(workersTab).toHaveAttribute("aria-selected", "true");
    const workers = page.locator('[data-worker-list="working"]');
    await expect(workers).toBeVisible();
    await workers.evaluate((list) => {
      list.scrollTop = 175;
    });
    await expect
      .poll(() => workers.evaluate((list) => list.scrollTop))
      .toBe(175);

    const failedTab = page.locator('[data-testid="chat-dock-switcher-failed"]');
    await failedTab.focus();
    await page.keyboard.press("Enter");
    await expect(failedTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-worker-list="failed"]')).toBeVisible();
    await workersTab.focus();
    await page.keyboard.press("Enter");
    await expect(workersTab).toHaveAttribute("aria-selected", "true");
    await expect(workers).toBeVisible();
    await expect
      .poll(() => workers.evaluate((list) => list.scrollTop))
      .toBe(175);
  });

  test("keeps an open Todo list's scroll position across the desktop and phone breakpoint", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 844 });
    await openDock(page, {
      working: "none",
      agents: "0",
      failed: "0",
      chips: "many",
      view: "detailed",
      longTodo: "1",
    });
    const todoSegment = page.locator('[data-testid="chat-dock-chip-todo"]');
    await todoSegment.click();
    const list = page.locator(
      '[data-testid="chat-dock-attached-panel"] [data-dock-panel-body]',
    );
    await expect(list).toBeVisible();
    // The dock records the position on scroll, after scrollTop changes.
    await list.evaluate(
      (node) =>
        new Promise<void>((resolve) => {
          node.addEventListener("scroll", () => resolve(), { once: true });
          node.scrollTop = 139;
        }),
    );
    await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBe(139);

    await page.setViewportSize({ width: 767, height: 844 });
    await expect(page.locator(SWITCHER)).toBeVisible();
    await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBe(139);

    await page.setViewportSize({ width: 768, height: 844 });
    await expect(todoSegment).toBeVisible();
    await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBe(139);
  });

  test("Escape cancels a captured dock resize while leaving the selected list open", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
      longTodo: "1",
    });
    await page.locator(`${PHONE_CHIP} button`).click();
    await page.locator('[data-testid="chat-dock-switcher-todo"]').click();
    const handle = page.locator(
      '[data-testid="chat-dock-attached-panel-resize"]',
    );
    await expect(handle).toBeVisible();
    await waitForStableBoxAcrossFrames(page.locator(ATTACHED_SLOT));
    await handle.evaluate((element) => {
      element.addEventListener(
        "pointerdown",
        (event) => {
          if (!(event instanceof PointerEvent)) return;
          element.setAttribute(
            "data-captured-pointer",
            String(event.pointerId),
          );
        },
        { once: true },
      );
    });
    const handleBox = await boxOf(handle);
    await page.mouse.move(
      handleBox.x + handleBox.width / 2,
      handleBox.y + handleBox.height / 2,
    );
    await handle.focus();
    await page.mouse.down();
    const captured = await handle.evaluate((element) => {
      const pointerId = Number(element.getAttribute("data-captured-pointer"));
      return Number.isFinite(pointerId) && element.hasPointerCapture(pointerId);
    });
    expect(captured).toBe(true);

    await page.keyboard.press("Shift+Tab");
    await expect(page.locator(':focus[role="tab"]')).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(SWITCHER)).toBeVisible();
    await expect(
      page.locator('[data-testid="chat-dock-attached-panel"]'),
    ).toBeVisible();
    const stillCaptured = await handle.evaluate((element) => {
      const pointerId = Number(element.getAttribute("data-captured-pointer"));
      return Number.isFinite(pointerId) && element.hasPointerCapture(pointerId);
    });
    expect(stillCaptured).toBe(false);
    await page.mouse.up();
  });

  test("names the other Detailed sections once in the phone chip", async ({
    page,
  }) => {
    await openDock(page, {
      working: "none",
      agents: "3",
      failed: "0",
      chips: "many",
      view: "detailed",
    });
    await expect(page.locator(`${PHONE_CHIP} button`)).toHaveAttribute(
      "aria-label",
      "Files changed. 3 files, 47 lines added, 9 removed; also Background, Todo",
    );
  });
});

test.describe("phone outside taps close the open list", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    hasTouch: true,
  });

  test("keeps a dialog tap and closes on a transcript tap with focus returned to the chip", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
      layeredSurface: "1",
    });
    const chip = page.locator(`${PHONE_CHIP} button`);
    await chip.tap();
    await expect(page.locator(SWITCHER)).toBeVisible();

    const dialog = page.getByRole("dialog", { name: "Fixture dialog" });
    await dialog.getByRole("button", { name: "Dialog action" }).tap();
    await expect(page.locator(SWITCHER)).toBeVisible();

    await page.touchscreen.tap(60, 110);
    await expect(page.locator(SWITCHER)).toHaveCount(0);
    await expect(chip).toBeFocused();
  });

  test("keeps the list open when a transcript tap lands while the dock is hidden", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
    });
    const chip = page.locator(`${PHONE_CHIP} button`);
    await chip.tap();
    await expect(page.locator(SWITCHER)).toBeVisible();

    const dock = page.locator(DOCK);
    await dock.evaluate((node) => {
      if (!(node instanceof HTMLElement)) {
        throw new Error("the dock is not an HTML element");
      }
      node.style.display = "none";
      node.inert = true;
    });
    await page.touchscreen.tap(60, 110);
    await dock.evaluate((node) => {
      if (!(node instanceof HTMLElement)) {
        throw new Error("the dock is not an HTML element");
      }
      node.style.display = "";
      node.inert = false;
    });

    await expect(page.locator(SWITCHER)).toBeVisible();
    await expect(page.locator('[data-worker-list="failed"]')).toBeVisible();
  });
});

test.describe("keyboard fallback row fits the phone pane", () => {
  test.use({
    viewport: { width: 874, height: 402 },
    deviceScaleFactor: 1,
    hasTouch: true,
  });

  test("keeps the phone chip and both worker tabs tappable while either long list scrolls inside its card", async ({
    page,
  }) => {
    await openKeyboardRow(page, {
      working: "agents",
      agents: "12",
      failed: "4",
      chips: "many",
      view: "bots",
    });

    const row = page.locator('[data-testid="keyboard-row-fallback"]');
    const chip = row.locator(`${PHONE_CHIP} button`);
    await expect(row.locator(PHONE_CHIP)).toHaveAttribute(
      "data-dock-phone-chip",
      "failed",
    );
    await chip.tap();

    const assertPhoneControlsFit = async (): Promise<void> => {
      const result = await page.evaluate(() => {
        const pane = document.querySelector("[data-chat-pane]");
        const row = document.querySelector(
          '[data-testid="keyboard-row-fallback"]',
        );
        const chipButton = row?.querySelector<HTMLElement>(
          "[data-dock-phone-chip] button",
        );
        if (
          !(pane instanceof HTMLElement) ||
          row === null ||
          !(chipButton instanceof HTMLElement)
        ) {
          throw new Error("keyboard row pane or phone chip is missing");
        }
        const paneBox = pane.getBoundingClientRect();
        const controls = [
          chipButton,
          ...row.querySelectorAll<HTMLElement>(
            '[data-testid="chat-dock-switcher"] [role="tab"]',
          ),
        ];
        return controls.map((control) => {
          const box = control.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const hit = document.elementFromPoint(x, y);
          return {
            top: box.top,
            bottom: box.bottom,
            paneTop: paneBox.top,
            paneBottom: paneBox.bottom,
            hit: hit === control || (hit !== null && control.contains(hit)),
          };
        });
      });
      expect(result).toHaveLength(3);
      for (const control of result) {
        expect(control.top).toBeGreaterThanOrEqual(0);
        expect(control.top).toBeGreaterThanOrEqual(control.paneTop);
        expect(control.bottom).toBeLessThanOrEqual(control.paneBottom);
        expect(control.hit).toBe(true);
      }
    };

    const failed = row.locator('[data-worker-list="failed"]');
    await expect(failed).toBeVisible();
    await assertPhoneControlsFit();
    const failedHasScroll = await failed.evaluate((list) => {
      if (list.scrollHeight <= list.clientHeight) return false;
      list.scrollTop = list.scrollHeight;
      return list.scrollTop > 0;
    });
    expect(failedHasScroll).toBe(true);

    await row.locator('[data-testid="chat-dock-switcher-working"]').tap();
    const working = row.locator('[data-worker-list="working"]');
    await expect(working).toBeVisible();
    await assertPhoneControlsFit();
    const workingHasScroll = await working.evaluate((list) => {
      if (list.scrollHeight <= list.clientHeight) return false;
      list.scrollTop = list.scrollHeight;
      return list.scrollTop > 0;
    });
    expect(workingHasScroll).toBe(true);
  });

  test("does not open another dock list when the hidden row list closes on Escape", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "12",
      failed: "4",
      chips: "many",
      view: "bots",
      phoneLayout: "1",
    });

    const chip = page.locator(`${PHONE_CHIP} button`);
    await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
      "data-dock-phone-chip",
      "failed",
    );
    await chip.tap();
    await expect(page.locator(SWITCHER)).toBeVisible();
    await page.evaluate(() => window.__lowerDock?.enterKeyboard());
    const row = page.locator('[data-testid="keyboard-row-fallback"]');
    await expect(row).toBeVisible();
    await expect(row.locator('[data-worker-list="failed"]')).toBeVisible();
    const selectedTab = row.locator(
      '[data-testid="chat-dock-switcher-failed"]',
    );
    await selectedTab.focus();
    await page.keyboard.press("Escape");
    await expect(row.locator('[data-worker-list="failed"]')).toHaveCount(0);

    await page.evaluate(() => window.__lowerDock?.dismissKeyboard());
    await nextFrames(page, 4);
    await expect(
      page.locator('[data-testid="chat-dock-attached-panel"]'),
    ).toHaveCount(0);
    await expect(page.locator("[data-worker-list]")).toHaveCount(0);
    await expect(page.locator(`${PHONE_CHIP} button`)).toHaveAttribute(
      "aria-label",
      /Files changed/,
    );
  });
});

test.describe("desktop outside clicks close the open list", () => {
  test.use({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });

  test("closes a desktop list when the conversation is clicked and lets the click reach it", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
      list: "failed",
    });
    await expect(page.locator('[data-worker-list="failed"]')).toBeVisible();
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-testid="lower-dock-transcript"]',
      );
      if (el === null) throw new Error("transcript missing");
      el.dataset.outsideClickCount = "0";
      el.addEventListener("click", () => {
        const prev = Number(el.dataset.outsideClickCount ?? "0");
        el.dataset.outsideClickCount = String(prev + 1);
      });
    });
    const transcript = await boxOf(
      page.locator('[data-testid="lower-dock-transcript"]'),
    );
    await page.mouse.click(60, transcript.y + 24);
    await expect(page.locator('[data-worker-list="failed"]')).toHaveCount(0);
    const clicks = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-testid="lower-dock-transcript"]',
      );
      return Number(el?.dataset.outsideClickCount ?? "0");
    });
    expect(clicks).toBe(1);
  });
});
