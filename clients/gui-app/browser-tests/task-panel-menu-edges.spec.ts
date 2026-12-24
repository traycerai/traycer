import { expect, test, type Locator } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

test("terminal row and Git menus clear either task-panel edge", async ({
  context: browserContext,
}) => {
  for (const edge of ["left", "right"] as const) {
    for (const panelId of ["terminals", "git-diff"] as const) {
      // A tab per load: this page fetches some 870 files, and Chrome can run
      // out of room for them by the fourth load in one tab.
      const page = await browserContext.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(
        `${fixture("task-panel-tabs")}?panel=${panelId}&edge=${edge}`,
      );
      await page.waitForFunction(() => window.__taskPanelProbe?.ready === true);
      const panel = page.getByTestId("task-panel-column");
      const trigger =
        panelId === "terminals"
          ? page.locator('[data-testid^="epic-terminal-sidebar-more-"]').first()
          : page.getByTestId("git-diff-panel-more");
      if (panelId === "terminals")
        await page.locator('[data-terminal-status="running"]').first().hover();
      await trigger.click();
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      const [bounds, menuBounds] = await Promise.all([
        panel.boundingBox(),
        menu.boundingBox(),
      ]);
      if (bounds === null || menuBounds === null)
        throw new Error("Missing panel or menu bounds");
      if (edge === "right")
        expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(
          bounds.x + 1,
        );
      else
        expect(menuBounds.x).toBeGreaterThanOrEqual(
          bounds.x + bounds.width - 1,
        );
      expect(menuBounds.x).toBeGreaterThanOrEqual(0);
      expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(1440);
      if (panelId === "terminals") {
        await page.keyboard.press("Escape");
        await page
          .locator('[data-terminal-status="running"]')
          .first()
          .click({ button: "right" });
        const context = page.getByRole("menu");
        await expect(context).toBeVisible();
        if (edge === "right")
          await expect
            .poll(async () => {
              const box = await context.boundingBox();
              return box === null ? Infinity : box.x + box.width;
            })
            .toBeLessThanOrEqual(bounds.x + 1);
        else
          await expect
            .poll(async () => (await context.boundingBox())?.x ?? -Infinity)
            .toBeGreaterThanOrEqual(bounds.x + bounds.width - 1);
      }
      await page.close();
    }
  }
});

test("bot actions clear either edge of the task panel and return focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 900 });
  for (const edge of ["left", "right"] as const) {
    await page.goto(`${fixture("task-panel-bot-row")}?col=280&edge=${edge}`);
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "20px";
    });
    const panel = page.getByTestId("panel-column");
    const row = page.locator(
      '[data-testid="task-panel-bot-row"][data-chat-id="bot-row-idle"]',
    );
    const trigger = row.getByTestId("epic-sidebar-more-bot-row-idle");
    await row.hover();
    await trigger.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await nextFrames(page, 2);
    const [panelBox, menuBox] = await Promise.all([
      panel.boundingBox(),
      menu.boundingBox(),
    ]);
    if (panelBox === null || menuBox === null)
      throw new Error("Panel or menu has no bounds");
    if (edge === "left")
      expect(menuBox.x).toBeGreaterThanOrEqual(panelBox.x + panelBox.width - 1);
    else expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(panelBox.x + 1);
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(960);
    await page.screenshot({
      path: test.info().outputPath(`bot-menu-${edge}.png`),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});

test("new terminal stays in the window when neither side fits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 900 });
  for (const edge of ["left", "right"] as const) {
    await page.goto(
      `${fixture("task-panel-bot-row")}?col=280&edge=${edge}&terminal=1&reserve=1`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "20px";
    });
    const trigger = page.getByTestId("epic-terminals-panel-add");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const picker = page.getByTestId("new-terminal-picker-popover");
    await expect(picker).toBeVisible();
    await nextFrames(page, 2);
    await expect(picker).toHaveAttribute("data-side", /^(top|bottom)$/);
    const box = await picker.boundingBox();
    if (box === null) throw new Error("Picker has no bounds");
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(960);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    await expect(picker.locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(picker.locator(":focus")).toHaveCount(1);
    await page.screenshot({
      path: test.info().outputPath(`terminal-${edge}.png`),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});

test("new terminal flips with the panel and stays beside it after a divider move", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const edge of ["left", "right"] as const) {
    await page.goto(
      `${fixture("task-panel-bot-row")}?col=280&edge=${edge}&terminal=1`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "20px";
    });
    const panel = page.getByTestId("panel-column");
    const move = async (left: number) => {
      await panel.evaluate((element, x) => {
        if (!(element instanceof HTMLElement))
          throw new Error("Expected panel");
        element.style.marginLeft = `${x}px`;
        element.style.marginRight = "0";
      }, left);
      await nextFrames(page, 4);
    };
    await move(edge === "right" ? 360 : 640);
    const trigger = page.getByTestId("epic-terminals-panel-add");
    await trigger.click();
    const picker = page.getByTestId("new-terminal-picker-popover");
    await expect(picker).toBeVisible();
    for (const x of edge === "right" ? [360, 640] : [640, 360]) {
      await move(x);
      const [panelBox, box] = await Promise.all([
        panel.boundingBox(),
        picker.boundingBox(),
      ]);
      if (panelBox === null || box === null)
        throw new Error("Missing overlay bounds");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1280);
      if (x === 360)
        expect(box.x).toBeGreaterThanOrEqual(panelBox.x + panelBox.width - 1);
      else expect(box.x + box.width).toBeLessThanOrEqual(panelBox.x + 1);
    }
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});

test("artifact selection controls fit a narrow panel at large text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await page.goto(fixture("task-column"));
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "20px";
    window.__taskColumnProbe?.setSidebarWidthPx(280);
    window.__taskColumnProbe?.setActivePanel("artifacts");
  });
  const panel = page.getByTestId("epic-sidebar-column");
  await page.getByRole("button", { name: "More artifact actions" }).click();
  await page.getByRole("menuitem", { name: "Select artifacts" }).click();
  await page.getByRole("button", { name: "Select all", exact: true }).click();
  const header = page.locator('[data-panel-header-mode="selection"]');
  await expect(
    header.getByTestId("epic-sidebar-artifact-selection-count"),
  ).toBeVisible();
  const box = await panel.boundingBox();
  if (box === null) throw new Error("Missing panel bounds");
  const controls = header.locator(
    "button, [data-testid=epic-sidebar-artifact-selection-count]",
  );
  for (const control of await controls.all()) {
    const bounds = await control.boundingBox();
    if (bounds === null) throw new Error("Missing selection control bounds");
    expect(bounds.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(bounds.y).toBeGreaterThanOrEqual(
      (await header.boundingBox())?.y ?? 0,
    );
  }
  const exit = await header
    .getByRole("button", { name: "Exit selection" })
    .boundingBox();
  const deselect = await header
    .getByRole("button", { name: "Deselect all" })
    .boundingBox();
  if (exit === null || deselect === null)
    throw new Error("Missing selection actions");
  expect(
    Math.abs(exit.y + exit.height / 2 - (deselect.y + deselect.height / 2)),
  ).toBeLessThan(2);
  await page.screenshot({
    path: test.info().outputPath("artifact-selection-20px.png"),
    animations: "disabled",
  });
});

/** The open menu's rows in order, "---" for a separator. */
function menuRows(menu: Locator): Promise<ReadonlyArray<string | null>> {
  return menu
    .locator(":scope > *")
    .evaluateAll((rows) =>
      rows.map((row) =>
        row.getAttribute("role") === "separator" ? "---" : row.textContent,
      ),
    );
}

test("artifact actions omit mark all as read when nothing is unread", async ({
  page,
}) => {
  await page.goto(`${fixture("task-column")}?unread=none`);
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => {
    window.__taskColumnProbe?.setActivePanel("artifacts");
  });
  await page.getByRole("button", { name: "More artifact actions" }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  expect(await menuRows(menu)).toEqual(["Select artifacts", "Collapse all"]);
});

test("artifact actions open beyond either task panel edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const side of ["left", "right"] as const) {
    await page.goto(`${fixture("task-column")}?side=${side}&unread=notes`);
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(280);
      window.__taskColumnProbe?.setActivePanel("artifacts");
    });
    const panel = page.getByTestId("epic-sidebar-column");
    const trigger = page.getByRole("button", { name: "More artifact actions" });
    await trigger.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    expect(await menuRows(menu)).toEqual([
      "Select artifacts",
      "Collapse all",
      "---",
      "Mark all as read (1)",
    ]);
    await nextFrames(page, 2);
    const [panelBox, menuBox] = await Promise.all([
      panel.boundingBox(),
      menu.boundingBox(),
    ]);
    if (panelBox === null || menuBox === null)
      throw new Error("Missing artifact menu bounds");
    if (side === "left")
      expect(menuBox.x).toBeGreaterThanOrEqual(panelBox.x + panelBox.width - 1);
    else expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(panelBox.x + 1);
    await page.screenshot({
      path: test.info().outputPath(`artifact-menu-${side}.png`),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});

test("artifact filter shows the All choice and checkbox column", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${fixture("task-column")}?side=left`);
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => {
    window.__taskColumnProbe?.setSidebarWidthPx(280);
    window.__taskColumnProbe?.setActivePanel("artifacts");
  });
  await page.getByRole("button", { name: "Filter artifacts" }).click();
  await page.getByRole("menuitem", { name: /Status/ }).click();
  const all = page.getByRole("menuitemcheckbox", { name: "All" });
  await expect(all).toHaveAttribute("aria-checked", "true");
  const todo = page.getByRole("menuitemcheckbox", { name: "Todo" });
  await expect(
    todo.locator('[data-slot="dropdown-menu-checkbox-item-indicator"]'),
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("artifact-status-filter.png"),
    animations: "disabled",
  });
  await todo.click();
  await expect(all).toHaveAttribute("aria-checked", "false");
  await all.click();
  await expect(all).toHaveAttribute("aria-checked", "true");
});

test("compact row menus use the available side beside a split panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  for (const edge of ["left", "right"] as const) {
    await page.goto(`${fixture("task-panel-bot-row")}?col=420&edge=${edge}`);
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const panel = page.getByTestId("panel-column");
    await panel.evaluate((element) => {
      element.style.marginLeft = "182px";
      element.style.marginRight = "0";
    });
    const row = page.locator(
      '[data-testid="task-panel-bot-row"][data-chat-id="bot-row-idle"]',
    );
    const trigger = row.getByTestId("epic-sidebar-more-bot-row-idle");
    await row.hover();
    await trigger.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await nextFrames(page, 4);
    const [panelBox, menuBox] = await Promise.all([
      panel.boundingBox(),
      menu.boundingBox(),
    ]);
    if (panelBox === null || menuBox === null)
      throw new Error("Missing menu bounds");
    expect(menuBox.width).toBeLessThanOrEqual(170);
    if (edge === "left")
      expect(menuBox.x).toBeGreaterThanOrEqual(panelBox.x + panelBox.width - 1);
    else expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(panelBox.x + 1);
    await page.screenshot({
      path: test.info().outputPath(`compact-menu-${edge}.png`),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
  }
});

test("open panel and notification menus stop measuring when idle", async ({
  page,
}) => {
  const idleReads = async (selectors: readonly string[]) =>
    page.evaluate(async (targets) => {
      const elements = targets.map((selector) =>
        document.querySelector<HTMLElement>(selector),
      );
      if (elements.some((element) => element === null))
        throw new Error("Missing geometry target");
      let reads = 0;
      const restore = elements.flatMap((element) => {
        if (element === null) return [];
        const previous = element.getBoundingClientRect.bind(element);
        element.getBoundingClientRect = () => {
          reads += 1;
          return previous();
        };
        return [
          () => {
            element.getBoundingClientRect = previous;
          },
        ];
      });
      try {
        for (let index = 0; index < 12; index += 1) {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        }
        return reads;
      } finally {
        restore.forEach((reset) => reset());
      }
    }, selectors);
  await page.setViewportSize({ width: 960, height: 900 });
  await page.goto(`${fixture("task-panel-bot-row")}?col=280&edge=left`);
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  const row = page.locator(
    '[data-testid="task-panel-bot-row"][data-chat-id="bot-row-idle"]',
  );
  await row.hover();
  await row.getByTestId("epic-sidebar-more-bot-row-idle").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await nextFrames(page, 8);
  const panelReads = await idleReads([
    '[data-testid="epic-sidebar-more-bot-row-idle"]',
    '[data-testid="panel-column"]',
  ]);
  await page.goto(`${fixture("app-column-top")}?placement=top&account=1`);
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  await page.getByTestId("notifications-bell").click();
  await page.getByTestId("notifications-filter-trigger").click();
  await expect(page.getByTestId("notifications-filter-menu")).toBeVisible();
  await nextFrames(page, 8);
  const filterReads = await idleReads([
    '[data-testid="notifications-filter-trigger"]',
    "[data-notification-center]",
  ]);
  expect(
    Math.max(panelReads, filterReads),
    `panel ${panelReads}, filter ${filterReads}`,
  ).toBeLessThan(8);
});

test("panel header menus leave their lists visible on both edges", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const side of ["left", "right"] as const) {
    await page.goto(`${fixture("task-column")}?side=${side}`);
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(280);
      window.__taskColumnProbe?.setActivePanel("artifacts");
    });
    const panel = page.getByTestId("epic-sidebar-column");
    for (const label of ["Add artifact", "Filter artifacts", "Filter bots"]) {
      if (label === "Filter bots") {
        await page.evaluate(() =>
          window.__taskColumnProbe?.setActivePanel("bots"),
        );
      }
      const trigger = page
        .getByRole("button", { name: label, exact: true })
        .first();
      await trigger.click();
      const menu = page.getByRole("menu").first();
      await expect(menu).toBeVisible();
      await expect
        .poll(
          async () => {
            const [column, box] = await Promise.all([
              panel.boundingBox(),
              menu.boundingBox(),
            ]);
            if (column === null || box === null) return false;
            return side === "left"
              ? box.x >= column.x + column.width - 1
              : box.x + box.width <= column.x + 1;
          },
          { message: `${side}: ${label}` },
        )
        .toBe(true);
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
  }
});
