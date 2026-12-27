import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames, settledLayer } from "./support/fixtures.ts";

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

test.use({ viewport: { width: 1280, height: 800 } });

async function openColumn(page: Page): Promise<void> {
  await page.goto(fixture("task-column"));
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await expect(page.getByTestId("epic-sidebar-rail")).toBeVisible();
  await nextFrames(page, 4);
}

async function setCollapsed(page: Page, collapsed: boolean): Promise<void> {
  await page.evaluate((value) => {
    window.__taskColumnProbe?.setCollapsed(value);
  }, collapsed);
  await nextFrames(page, 2);
}

async function chooseMenuItemWithKeyboard(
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
async function animationsEnded(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== "running"),
  );
}

async function expectDialogSettled(page: Page): Promise<void> {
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

async function closeDialogAndRestoreMore(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("task-panel-more")).toBeFocused();
}

async function cancelSweepDialogAndRestoreMore(page: Page): Promise<void> {
  const dialog = page.getByTestId("sweep-worktrees-dialog");
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  await cancel.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("task-panel-more")).toBeFocused();
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  await page.screenshot({ path: `${SHOTS_DIR}/task-column-${name}.png` });
}

function panel(page: Page) {
  return page.getByTestId("epic-sidebar");
}

test("expanded: the task's name row heads the column over the rail, with its menu at the right end and no Close button", async ({
  page,
}) => {
  await openColumn(page);

  const rail = page.getByTestId("epic-sidebar-rail");
  await expect(rail).toHaveAttribute("data-orientation", "horizontal");
  // A stack shows as its top member's icon, named for all its members.
  for (const name of [/^Bots/, /^Terminals/, /^Git Diff/]) {
    await expect(rail.getByRole("button", { name })).toBeVisible();
  }
  // Workers and Threads have no rail icons of their own.
  await expect(rail.getByRole("button", { name: /^Workers/ })).toHaveCount(0);
  await expect(rail.getByRole("button", { name: /^Threads$/ })).toHaveCount(0);
  await expect(panel(page)).toHaveAttribute("data-left-panel-id", "bots");
  await expect(page.getByTestId("epic-sidebar-task-header")).toContainText(
    "Task",
  );

  const more = page.getByTestId("task-panel-more");
  await expect(more).toBeVisible();
  await expect(page.getByTestId("task-column-header-icons")).toHaveCount(0);
  await shot(page, "expanded");

  await expect(page.getByTestId("epic-sidebar-close")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Close panel" })).toHaveCount(
    0,
  );
  const [columnBox, headerBox, moreBox, railBox] = await Promise.all([
    page.getByTestId("epic-sidebar-column").boundingBox(),
    page.getByTestId("epic-sidebar-task-header").boundingBox(),
    more.boundingBox(),
    rail.boundingBox(),
  ]);
  if (
    columnBox === null ||
    headerBox === null ||
    moreBox === null ||
    railBox === null
  ) {
    throw new Error("no layout");
  }
  // The name row is the column's first row, over the rail's icons.
  expect(headerBox.y + headerBox.height).toBeLessThanOrEqual(railBox.y + 1);
  expect(headerBox.y - columnBox.y).toBeLessThan(railBox.y - headerBox.y);
  // The More button is level with the name and past its text, at the row's right end.
  expect(moreBox.y).toBeGreaterThanOrEqual(headerBox.y - 1);
  expect(moreBox.y + moreBox.height).toBeLessThanOrEqual(railBox.y + 1);
  expect(moreBox.x).toBeGreaterThanOrEqual(headerBox.x);
  expect(
    columnBox.x + columnBox.width - (moreBox.x + moreBox.width),
  ).toBeLessThan(16);
});

test("the lit rail icon collapses the column, and any strip icon reopens it with its name row", async ({
  page,
}) => {
  await openColumn(page);
  const column = page.getByTestId("epic-sidebar-column");
  // Bots is the panel a task opens on, so its icon is the lit one.
  await expect(panel(page)).toHaveAttribute("data-left-panel-id", "bots");

  await page.getByTestId("epic-rail-bots").click();
  await expect(column).toBeHidden();
  await expect(page.getByTestId("epic-sidebar-task-header")).toHaveCount(0);
  await expect(page.getByTestId("epic-sidebar-rail")).toHaveAttribute(
    "data-orientation",
    "vertical",
  );

  await page.getByTestId("epic-rail-terminals").click();
  await expect(column).toBeVisible();
  await expect(page.getByTestId("epic-sidebar-task-header")).toBeVisible();
});

test.describe("collapsed", () => {
  test.beforeEach(async ({ page }) => {
    await openColumn(page);
    await setCollapsed(page, true);
  });

  test("draws a vertical strip of the rail's icons at the pane's edge, left of the main area", async ({
    page,
  }) => {
    const strip = page.getByTestId("epic-sidebar-rail");
    await expect(strip).toHaveAttribute("data-orientation", "vertical");
    await expect(strip).toBeVisible();
    await expect(page.getByTestId("epic-sidebar-column")).toBeHidden();
    const stripBox = await strip.boundingBox();
    const mainBox = await page.getByTestId("task-column-main").boundingBox();
    if (stripBox === null || mainBox === null) throw new Error("no layout");
    expect(stripBox.x).toBe(0);
    expect(stripBox.width).toBeLessThan(80);
    expect(stripBox.x + stripBox.width).toBeLessThanOrEqual(mainBox.x);
    await shot(page, "collapsed-strip");
  });

  test("heads the collapsed strip with the task menu above the icons, opens its entries, and returns it to the name row on reopen", async ({
    page,
  }) => {
    const collapsedMenu = page.getByTestId("epic-sidebar-collapsed-menu");
    const more = collapsedMenu.getByTestId("task-panel-more");
    const rail = page.getByTestId("epic-sidebar-rail");
    await expect(more).toBeVisible();
    await expect(page.getByTestId("task-panel-more")).toHaveCount(1);

    const [moreBox, firstIconBox] = await Promise.all([
      more.boundingBox(),
      rail.getByRole("button").first().boundingBox(),
    ]);
    if (moreBox === null || firstIconBox === null) {
      throw new Error("no layout for collapsed strip menu");
    }
    expect(moreBox.y + moreBox.height).toBeLessThanOrEqual(firstIconBox.y);

    await more.click();
    await expect(page.getByTestId("epic-connection-status")).toBeVisible();
    await expect(page.getByTestId("epic-sweep-menu-item")).toBeVisible();
    await page.keyboard.press("Escape");

    await setCollapsed(page, false);
    await expect(page.getByTestId("epic-sidebar-collapsed-menu")).toHaveCount(
      0,
    );
    await expect(page.getByTestId("task-panel-more")).toHaveCount(1);
    const header = page.getByTestId("epic-sidebar-task-header");
    await expect(header).toBeVisible();
    const expandedMore = page.getByTestId("task-panel-more");
    await expect(expandedMore).toBeVisible();
    const [headerBox, expandedMoreBox] = await Promise.all([
      header.boundingBox(),
      expandedMore.boundingBox(),
    ]);
    if (headerBox === null || expandedMoreBox === null) {
      throw new Error("no layout for expanded header menu");
    }
    const headerMid = headerBox.y + headerBox.height / 2;
    expect(expandedMoreBox.y).toBeLessThan(headerMid);
    expect(expandedMoreBox.y + expandedMoreBox.height).toBeGreaterThan(
      headerMid,
    );
  });

  for (const [testId, panelId] of [
    ["epic-rail-bots", "bots"],
    ["epic-rail-terminals", "terminals"],
    ["epic-rail-git-diff", "git-diff"],
  ] as const) {
    test(`the ${panelId} icon expands the column to that panel`, async ({
      page,
    }) => {
      await page.getByTestId(testId).click();

      await expect(page.getByTestId("epic-sidebar-column")).toBeVisible();
      await expect(panel(page)).toHaveAttribute("data-left-panel-id", panelId);
      await expect(page.getByTestId("epic-sidebar-rail")).toHaveAttribute(
        "data-orientation",
        "horizontal",
      );
    });
  }
});

test("shows Terminals as its own icon, and Browsers with Simulators as one icon named for Browsers", async ({
  page,
}) => {
  await openColumn(page);
  await page.evaluate(() => {
    window.__taskColumnProbe?.showSimulators();
    window.__taskColumnProbe?.setActivePanel("browsers");
  });
  await nextFrames(page, 2);

  const strip = page.getByTestId("epic-sidebar-rail");
  await expect(strip.getByRole("button", { name: /^Terminals/ })).toHaveCount(
    1,
  );
  await expect(strip.getByRole("button", { name: /^Browsers/ })).toHaveCount(1);
  await expect(
    strip.getByRole("button", { name: /^Mobile simulators/ }),
  ).toHaveCount(0);
  const lit = strip.locator('[aria-current="true"]');
  await expect(lit).toHaveCount(1);
  await expect(lit).toHaveAttribute("data-testid", "epic-rail-browsers");
  await expect(panel(page)).toHaveAttribute("data-left-panel-id", "browsers");
});

test.describe("collapsed warning status (dark)", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  test("shows the amber warning dot on the collapsed strip menu button", async ({
    page,
  }) => {
    await openColumn(page);
    await setCollapsed(page, true);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(true);
    });
    await expect(page.getByTestId("task-panel-more-status")).toBeVisible();
    await nextFrames(page, 2);
  });

  test("opens the collapsed strip warning menu showing the status line", async ({
    page,
  }) => {
    await openColumn(page);
    await setCollapsed(page, true);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(true);
    });
    await expect(page.getByTestId("task-panel-more-status")).toBeVisible();
    await page.getByTestId("task-panel-more").click();
    await expect(page.getByTestId("epic-connection-status")).toBeVisible();
    await nextFrames(page, 2);
  });
});

async function expectLitRailIconInView(
  page: Page,
  expectedTestId: string,
): Promise<void> {
  const rail = page.getByTestId("epic-sidebar-rail");
  await expect(rail).toHaveAttribute("data-orientation", "horizontal");
  const lit = rail.locator('[aria-current="true"]');
  await expect(lit).toHaveCount(1);
  await expect(lit).toHaveAttribute("data-testid", expectedTestId);
  await nextFrames(page, 2);
  const metrics = await rail.evaluate((el) => {
    const btn = el.querySelector<HTMLElement>('[aria-current="true"]');
    if (btn === null) throw new Error("no lit rail button");
    const railBox = el.getBoundingClientRect();
    const btnBox = btn.getBoundingClientRect();
    const style = getComputedStyle(el);
    const start = railBox.left + (Number.parseFloat(style.paddingLeft) || 0);
    const end = railBox.right - (Number.parseFloat(style.paddingRight) || 0);
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      btnLeft: btnBox.left,
      btnRight: btnBox.right,
      start,
      end,
    };
  });
  expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth);
  expect(metrics.btnLeft).toBeGreaterThanOrEqual(metrics.start - 1);
  expect(metrics.btnRight).toBeLessThanOrEqual(metrics.end + 1);
}

test.describe("overflowing horizontal rail reveal at 768 (dark)", () => {
  test.use({ viewport: { width: 768, height: 800 }, colorScheme: "dark" });

  test("clicking the last icon in the collapsed vertical strip brings the lit icon wholly into the horizontal rail", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.showAllPanelsIndividually();
    });
    await nextFrames(page, 2);
    await setCollapsed(page, true);

    await page.getByTestId("epic-rail-comments").click();

    await expect(page.getByTestId("epic-sidebar-column")).toBeVisible();
    await expectLitRailIconInView(page, "epic-rail-comments");
  });

  test("collapsing and reopening via app.sidebar.toggle keeps the last lit icon in view", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.showAllPanelsIndividually();
      window.__taskColumnProbe?.setActivePanel("comments");
    });
    await nextFrames(page, 2);

    const collapsed = await page.evaluate(
      () => window.__taskColumnProbe?.toggleSidebar() ?? false,
    );
    expect(collapsed).toBe(true);
    await expect(page.getByTestId("epic-sidebar-column")).toBeHidden();

    const reopened = await page.evaluate(
      () => window.__taskColumnProbe?.toggleSidebar() ?? false,
    );
    expect(reopened).toBe(true);
    await expect(page.getByTestId("epic-sidebar-column")).toBeVisible();
    await expectLitRailIconInView(page, "epic-rail-comments");
  });

  test("resizing from 1280 to 768 keeps the last lit icon in view", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.showAllPanelsIndividually();
      window.__taskColumnProbe?.setActivePanel("comments");
    });
    await nextFrames(page, 2);

    await page.setViewportSize({ width: 768, height: 800 });
    await nextFrames(page, 4);

    await expectLitRailIconInView(page, "epic-rail-comments");
  });

  test("reveals a trailing stack icon when a stacked member is lit on reopen and on resize to 768", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.showOverflowWithTrailingStack();
      window.__taskColumnProbe?.setActivePanel("comments");
    });
    await nextFrames(page, 2);

    await page.setViewportSize({ width: 768, height: 800 });
    await nextFrames(page, 4);
    await expectLitRailIconInView(page, "epic-rail-sharing");

    await page.evaluate(() => window.__taskColumnProbe?.toggleSidebar());
    await expect(page.getByTestId("epic-sidebar-column")).toBeHidden();
    await page.evaluate(() => window.__taskColumnProbe?.toggleSidebar());
    await expect(page.getByTestId("epic-sidebar-column")).toBeVisible();
    await expectLitRailIconInView(page, "epic-rail-sharing");
  });

  test("revealing the lit icon on panel change and on resize leaves document.activeElement unchanged", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.showAllPanelsIndividually();
    });
    await nextFrames(page, 2);

    const headerButton = page.getByTestId("epic-sidebar-task-header-rename");
    await headerButton.focus();
    await expect(headerButton).toBeFocused();

    await page.evaluate(() => {
      window.__taskColumnProbe?.setActivePanel("comments");
    });
    await expectLitRailIconInView(page, "epic-rail-comments");
    await expect(headerButton).toBeFocused();

    await page.setViewportSize({ width: 1280, height: 800 });
    await nextFrames(page, 2);
    await headerButton.focus();
    await expect(headerButton).toBeFocused();

    await page.setViewportSize({ width: 768, height: 800 });
    await nextFrames(page, 4);
    await expectLitRailIconInView(page, "epic-rail-comments");
    await expect(headerButton).toBeFocused();
  });
});

test("the Browsers stack draws Browsers and Simulators as two sections with one resize handle", async ({
  page,
}) => {
  await openColumn(page);
  await page.evaluate(() => {
    window.__taskColumnProbe?.showSimulators();
  });
  await page.getByTestId("epic-rail-browsers").click();

  await expect(
    page.getByTestId("epic-left-panel-section-browsers"),
  ).toBeVisible();
  await expect(
    page.getByTestId("epic-left-panel-section-simulators"),
  ).toBeVisible();
  await expect(
    page.getByTestId("epic-left-panel-section-terminals"),
  ).toHaveCount(0);
  await expect(page.getByTestId("split-resize-handle")).toHaveCount(1);
  await shot(page, "browsers-stack");
});

test("Browsers' Search browsers button opens the header search field", async ({
  page,
}) => {
  await openColumn(page);
  await page.getByTestId("epic-rail-browsers").click();

  await page.getByRole("button", { name: "Search browsers" }).click();

  await expect(page.getByPlaceholder("Search browsers…")).toBeVisible();
});

test("the Bots and Artifacts stack draws the bot row over the artifact tree", async ({
  page,
}) => {
  await openColumn(page);

  const bots = page.getByTestId("epic-left-panel-section-bots");
  const artifacts = page.getByTestId("epic-left-panel-section-artifacts");
  await expect(bots.getByText("Release helper")).toBeVisible();
  await expect(artifacts.getByText("Release plan")).toBeVisible();
  const botsBox = await bots.boundingBox();
  const artifactsBox = await artifacts.boundingBox();
  if (botsBox === null || artifactsBox === null) throw new Error("no layout");
  expect(botsBox.y).toBeLessThan(artifactsBox.y);
});

test("the Bots section has one heading: its count and add button sit on the title's row, over the search field and the first bot", async ({
  page,
}) => {
  await openColumn(page);

  const bots = page.getByTestId("epic-left-panel-section-bots");
  const title = bots.getByRole("button", { name: /^Bots/ });
  const add = bots.getByRole("button", { name: "Add a bot" });
  const search = bots.getByRole("textbox");
  const firstBot = bots.getByText("Release helper");
  await expect(add).toHaveCount(1);
  // The count is the title's neighbour inside the header's title button.
  await expect(title).toContainText("1");

  const [titleBox, addBox, searchBox, botBox] = await Promise.all([
    title.boundingBox(),
    add.boundingBox(),
    search.boundingBox(),
    firstBot.boundingBox(),
  ]);
  if (
    titleBox === null ||
    addBox === null ||
    searchBox === null ||
    botBox === null
  ) {
    throw new Error("no layout");
  }
  const titleMid = titleBox.y + titleBox.height / 2;
  expect(addBox.y).toBeLessThan(titleMid);
  expect(addBox.y + addBox.height).toBeGreaterThan(titleMid);
  expect(searchBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
  expect(botBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
  // Nothing between the search field and the first bot names the list again.
  await expect(bots.getByText(/^Bots\b/i)).toHaveCount(1);

  await title.focus();
  await page.keyboard.press("Tab");
  await expect(add).toBeFocused();
});

test("the Bots search bar leaves the first bot's top edge, and its focus ring, uncovered", async ({
  page,
}) => {
  await openColumn(page);

  const bots = page.getByTestId("epic-left-panel-section-bots");
  const bar = bots.getByTestId("task-panel-bots-search-bar");
  const row = bots.getByTestId("task-panel-bot-row").first();
  const [barBox, rowBox] = await Promise.all([
    bar.boundingBox(),
    row.boundingBox(),
  ]);
  if (barBox === null || rowBox === null) throw new Error("no layout");
  // The keyboard focus ring is 3px, so the bar must end at least that far
  // above the row.
  expect(rowBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height + 3);

  // Reach the row's name by keyboard, so its focus ring is the one showing.
  await bots.getByRole("textbox").focus();
  for (let step = 0; step < 6; step += 1) {
    if (await row.locator(":focus-visible").count()) break;
    await page.keyboard.press("Tab");
  }
  await expect(row.locator(":focus-visible")).toHaveCount(1);
  // The ring's top band, 1-3px above the row, is not under the search bar.
  const bandCoveredByBar = await row.evaluate((node) => {
    const bar = node.ownerDocument.querySelector(
      '[data-testid="task-panel-bots-search-bar"]',
    );
    const box = node.getBoundingClientRect();
    return [1, 2, 3].some((above) => {
      const hit = node.ownerDocument.elementFromPoint(
        box.left + box.width / 2,
        box.top - above,
      );
      return bar !== null && hit !== null && bar.contains(hit);
    });
  });
  expect(bandCoveredByBar).toBe(false);
});

test("Artifacts: a nested artifact sits one level below its parent", async ({
  page,
}) => {
  await openColumn(page);

  const tree = page.getByRole("tree", { name: "Task artifacts tree" });
  const plan = tree
    .getByRole("treeitem")
    .filter({ hasText: "Release plan" })
    .first();
  const child = tree
    .getByRole("treeitem")
    .filter({ hasText: "Rollback appendix" });
  await expect(child).toBeVisible();
  // Rows are siblings, so the nesting is the level each one states.
  const planLevel = Number(await plan.getAttribute("aria-level"));
  await expect(child).toHaveAttribute("aria-level", String(planLevel + 1));
  const planBox = await plan.getByText("Release plan").boundingBox();
  const childBox = await child.getByText("Rollback appendix").boundingBox();
  if (planBox === null || childBox === null) throw new Error("no layout");
  expect(childBox.x).toBeGreaterThan(planBox.x);
});

test("Bots: lists a bot with no worker under it, and its filter holds only Show archived", async ({
  page,
}) => {
  await openColumn(page);
  // Bots is the panel a task opens on, and its icon is the one that is lit:
  // pressing a lit icon would collapse the column.
  await expect(panel(page)).toHaveAttribute("data-left-panel-id", "bots");
  await expect(page.getByText("Release helper")).toBeVisible();
  await expect(page.getByText("Release reviewer")).toHaveCount(0);

  await page.getByTestId("task-panel-bots-filter").first().click();
  await expect(page.getByRole("menuitemcheckbox")).toHaveCount(1);
  await expect(
    page.getByRole("menuitemcheckbox", { name: "Show archived" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(page.getByText("Release reviewer")).toHaveCount(0);
});

test("the Artifacts header's menus open to the right of their buttons", async ({
  page,
}) => {
  await openColumn(page);

  await expectHeaderMenusBeside(page, [
    "More artifact actions",
    "Filter artifacts",
    "Add artifact",
  ]);
});

/** Each named header button opens a menu to the right of the button, as in a left column. */
async function expectHeaderMenusBeside(
  page: Page,
  names: ReadonlyArray<string>,
): Promise<void> {
  for (const name of names) {
    const button = page.getByRole("button", { name, exact: true });
    const trigger = await button.boundingBox();
    await button.click();
    const layer = await settledLayer(page, page.getByRole("menu"));
    const menu = await layer.boundingBox();
    if (trigger === null || menu === null) throw new Error(`${name}: no box`);
    expect(menu.x).toBeGreaterThanOrEqual(trigger.x + trigger.width - 1);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
}

test("a terminal row's actions wait for hover", async ({ page }) => {
  await openColumn(page);
  await page.getByTestId("epic-rail-terminals").click();

  const row = page.locator("[data-terminal-status='running']").first();
  await expect(row).toBeVisible();
  const actions = page
    .locator('[data-testid^="epic-terminal-sidebar-more-"]')
    .first()
    // The wrapper around the button is what fades in.
    .locator("xpath=..");
  const opacityOf = (): Promise<number> =>
    actions.evaluate((node) => Number(getComputedStyle(node).opacity));

  expect(await opacityOf()).toBe(0);
  await row.hover();
  await expect.poll(opacityOf).toBe(1);
});

test.describe("column header menu and status dot", () => {
  test("at default width shows only the task name and More, and reaches Usage, Office and Clean up worktrees through the menu", async ({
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

    // Office opens its tile from the menu.
    await more.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(
      page.getByTestId("epic-sidebar-more-open-comm-graph"),
    ).toBeVisible();
    await page.getByTestId("epic-sidebar-more-open-comm-graph").click();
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
  const OFFICE = "Office";
  const CLEAN_UP = "Clean up worktrees";

  test("go one by one from the menu's side as the column narrows, and leave the title about eight letters", async ({
    page,
  }) => {
    await openTitledColumn(page, "left");
    await page.evaluate(() => {
      window.__taskColumnProbe?.setTaskTitleActions([
        "dashboard",
        "workerOffice",
        "cleanUpWorktrees",
      ]);
    });
    const title = page
      .getByTestId("epic-sidebar-task-header")
      .getByText("Unify the Appearance");

    for (const [width, slug, shown] of [
      [400, null, [DASHBOARD, OFFICE, CLEAN_UP]],
      [320, null, [DASHBOARD, OFFICE, CLEAN_UP]],
      [274, null, [DASHBOARD, OFFICE, CLEAN_UP]],
      [260, null, [DASHBOARD, OFFICE]],
      [230, null, [DASHBOARD]],
      // As narrow as the column goes.
      [200, null, []],
      // A team's badge takes the title's room, so fewer fit.
      [400, "acme-engineering", [DASHBOARD, OFFICE, CLEAN_UP]],
      [345, "acme-engineering", [DASHBOARD, OFFICE]],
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

// Compare the same five controls before the task has a session, during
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
      ];
      const positions = async () =>
        Promise.all(actions.map((action) => action.boundingBox()));
      const start = await positions();
      await shot(page, "waiting-" + String(width));
      expect(start.filter(Boolean)).toHaveLength(actions.length);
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
        if (index === 1 || index === 4) {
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
async function openDrawer(page: Page, panel: string) {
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

test.describe("phone drawer while the first lists load", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const panel of ["bots", "artifacts"])
    test(
      "keeps the " + panel + " header in place until an answer",
      async ({ page }) => {
        await openDrawer(page, panel);
        const filter = page
          .locator('[aria-label^="Filter ' + panel + '"]')
          .first();
        const plus = page
          .locator(
            panel === "bots"
              ? '[aria-label="Add a bot"]'
              : '[aria-label="Add artifact"]',
          )
          .first();
        const positions = async () =>
          Promise.all(
            [plus, filter].map(async (el) =>
              (await el.count()) ? el.boundingBox() : null,
            ),
          );
        const drawer = page.getByTestId("mobile-task-panel-drawer");
        await expect
          .soft(drawer.getByRole("tablist"))
          .toBeVisible({ timeout: 1200 });
        if (panel === "bots")
          await expect
            .soft(drawer.getByTestId("task-panel-bots-search-bar"))
            .toBeVisible({ timeout: 1200 });
        const start = await positions();
        await shot(page, panel + "-drawer-start");
        await expect(plus).toBeDisabled();
        await filter.tap();
        await expect(page.getByRole("menu").first()).toBeVisible();
        await page.keyboard.press("Escape");
        await page.mouse.move(0, 0);

        expect.soft(start.filter(Boolean)).toHaveLength(2);
        const skeletons = async () =>
          drawer
            .locator("[data-slot=skeleton]")
            .evaluateAll((nodes) =>
              nodes.map((node) => node.getBoundingClientRect().top),
            );
        const loading = await skeletons();
        await page.evaluate(() => window.__taskColumnProbe?.openSession());
        await nextFrames(page, 6);
        if (panel === "bots") await expect(plus).toBeEnabled();
        await shot(page, panel + "-drawer-session");
        expect.soft(await skeletons()).toEqual(loading);
        expect.soft(await positions()).toEqual(start);
        if (panel === "bots") {
          await page.evaluate(() =>
            window.__taskColumnProbe?.answerSnapshot(false),
          );
          await nextFrames(page, 4);
          await shot(page, "bots-drawer-before-answer");
          expect
            .soft(await page.getByTestId("task-panel-view-bots").textContent())
            .not.toMatch(/Bots\s*0/);
        }
        await page.evaluate(() => {
          window.__taskColumnProbe?.failSnapshot();
          window.__taskColumnProbe?.answerBots("failed");
        });
        await nextFrames(page, 5);
        await shot(page, panel + "-drawer-failed");
        await expect
          .soft(
            page.getByText(
              panel === "bots"
                ? "Couldn’t load all bots."
                : "Failed to load task",
            ),
          )
          .toBeVisible({ timeout: 1500 });
        await page.evaluate(() => {
          window.__taskColumnProbe?.answerSnapshot(false);
          window.__taskColumnProbe?.answerBots("empty");
        });
        await nextFrames(page, 6);
        await shot(page, panel + "-drawer-empty");
        expect.soft(await positions()).toEqual(start);
        if (panel === "bots")
          await expect(page.getByTestId("task-panel-view-bots")).toHaveText(
            /Bots\s*0/,
          );
        else
          await expect(
            page.getByTestId("epic-artifact-sidebar-empty"),
          ).toBeVisible();
      },
    );

  for (const panel of ["bots", "artifacts"])
    test(
      "goes from placeholders to " + panel + " rows in one frame",
      async ({ page }) => {
        await openDrawer(page, panel);
        const drawer = page.getByTestId("mobile-task-panel-drawer");
        const frames = await drawer.evaluateHandle((root, selected) => {
          const states: string[] = [];
          let done = false;
          function read() {
            const labels = root.textContent;
            const bad = /Bots\s*0|No artifacts yet/.test(labels);
            const rendered = labels.includes(
              selected === "bots" ? "Release helper" : "Release plan",
            );
            const placeholders = Array.from(
              root.querySelectorAll("[data-slot=skeleton]"),
              (el) => el.getBoundingClientRect().top,
            );
            let state = placeholders.join(",");
            if (rendered) state = "ready" + state;
            if (
              bad ||
              !root.isConnected ||
              !root.querySelector("[role=tablist]")
            )
              state = "gap";
            if (states.at(-1) !== state) states.push(state);
            if (!done) requestAnimationFrame(read);
          }
          read();
          return () => {
            done = true;
            return states;
          };
        }, panel);
        await page.evaluate(() => window.__taskColumnProbe?.openSession());
        await nextFrames(page, 4);
        await page.evaluate(() =>
          window.__taskColumnProbe?.answerSnapshot(true),
        );
        await nextFrames(page, 4);
        await page.evaluate(() => window.__taskColumnProbe?.answerBots("rows"));
        await expect(
          drawer.getByText(
            panel === "bots" ? "Release helper" : "Release plan",
          ),
        ).toBeVisible();
        await nextFrames(page, 4);
        await shot(page, panel + "-drawer-ready");
        const states = await frames.evaluate((stop) => stop());
        await frames.dispose();
        expect(states).toEqual([expect.stringMatching(/^\d/), "ready"]);
      },
    );

  test("keeps text entered while the session opens", async ({ page }) => {
    await openDrawer(page, "bots");
    const search = page
      .getByTestId("task-panel-bots-search-bar")
      .locator("input");
    await search.fill("Release");
    await page.evaluate(() => window.__taskColumnProbe?.openSession());
    await nextFrames(page, 4);
    await expect(search).toHaveValue("Release");
    await page.evaluate(() => {
      window.__taskColumnProbe?.answerSnapshot(true);
      window.__taskColumnProbe?.answerBots("rows");
    });
    await expect(page.getByText("Release helper")).toBeVisible({
      timeout: 3000,
    });
    await expect(search).toHaveValue("Release");
  });
});

for (const drawer of [true, false]) {
  for (const moved of [true, false])
    test(
      "typing across session arrival " +
        (drawer ? "in the drawer" : "in the column") +
        (moved ? " after leaving search" : " in search"),
      async ({ page }) => {
        if (drawer) {
          await page.setViewportSize({ width: 390, height: 844 });
          await openDrawer(page, "bots");
        } else await page.goto(fixture("task-column") + "?hold");
        const search = page
          .getByTestId("task-panel-bots-search-bar")
          .locator("input");
        await search.fill("ReZse");
        await search.evaluate((input: HTMLInputElement) =>
          input.setSelectionRange(2, 3),
        );
        if (moved) await search.blur();
        await page.evaluate(() => window.__taskColumnProbe?.openSession());
        await nextFrames(page, 2);
        await page.keyboard.type("lea");
        await expect(search).toHaveValue(moved ? "ReZse" : "Release", {
          timeout: 1000,
        });
      },
    );
}

for (const phone of [false, true]) {
  const width = phone ? 390 : 960;
  test.describe("session recovery at " + width, () => {
    test.use({
      viewport: { width, height: phone ? 844 : 800 },
      hasTouch: phone,
    });
    for (const reason of [
      "deadline",
      "offline",
      "retry connects",
      "retry fails",
    ]) {
      test(reason, async ({ page }) => {
        await page.clock.install();
        await page.goto(
          fixture("task-column") + "?hold&recovery" + (phone ? "&drawer" : ""),
        );
        await page.waitForFunction(
          () => window.__taskColumnProbe !== undefined,
        );
        await page.evaluate(() => window.__taskColumnProbe?.startDiscovery());
        const card = page.getByTestId("epic-repoint-failure");
        const panel = page.getByTestId(
          phone ? "mobile-task-panel-drawer" : "epic-sidebar-column",
        );
        const retry = card.getByText("Retry", { exact: true });
        const select = async (id: string) => {
          if (phone)
            await page.evaluate(
              (name) => window.__taskColumnProbe?.setActivePanel(name),
              id,
            );
          await nextFrames(page, 4);
        };
        // This fixture mounts a standalone drawer beside the shell to exercise
        // its list bodies even when the real task surface is absent. The full
        // failure card cancels any queued opening, so open it explicitly.
        const openDrawer = async () => {
          if (phone)
            await page.evaluate(() =>
              window.__taskColumnProbe?.drawerOpen(true),
            );
        };
        await openDrawer();
        await select("bots");
        const rows = panel.locator("[data-slot=skeleton]");
        await expect(rows.first()).toBeVisible();
        await expect(card).toHaveCount(0, { timeout: 1200 });
        if (reason === "offline")
          await page.evaluate(() => window.__taskColumnProbe?.offline());
        else await page.clock.fastForward(15000);
        async function checkFailure(name: string) {
          await expect(retry).toHaveCount(1);
          await openDrawer();
          await select("bots");
          await shot(page, width + "-" + name + "-bots");
          await expect
            .soft(panel.getByText("Couldn’t load all bots.", { exact: true }))
            .toBeVisible({ timeout: 500 });
          await expect.soft(panel).not.toContainText(/Bots\s*0/);
          await select("artifacts");
          if (phone) await shot(page, width + "-" + name + "-artifacts");
          await expect
            .soft(panel.getByText("Couldn’t load artifacts.", { exact: true }))
            .toBeVisible({ timeout: 500 });
          await expect.soft(rows).toHaveCount(0, { timeout: 500 });
          await expect(panel.getByText("Retry", { exact: true })).toHaveCount(
            0,
          );
        }
        await checkFailure(reason);
        if (!reason.startsWith("retry")) return;
        if (phone)
          await page.evaluate(() =>
            window.__taskColumnProbe?.drawerOpen(false),
          );
        await retry.click();
        await expect(card).toHaveCount(0, { timeout: 1200 });
        await openDrawer();
        await expect(rows.first()).toBeVisible();
        if (reason === "retry fails") {
          await page.clock.fastForward(15000);
          await checkFailure("second");
          return;
        }
        await page.evaluate(() => {
          window.__taskColumnProbe?.openSession();
          window.__taskColumnProbe?.answerBots("rows");
          window.__taskColumnProbe?.answerSnapshot(true);
        });
        await select("artifacts");
        await expect(
          panel.getByText("Release plan", { exact: true }),
        ).toBeVisible();
        await select("bots");
        await expect(
          panel.getByText("Release helper", { exact: true }),
        ).toBeVisible();
        await expect(card).toHaveCount(0, { timeout: 1200 });
      });
    }
  });
}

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

test("search finds a known archived bot before the bot list answers", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => {
    window.__taskColumnProbe?.openSession();
    window.__taskColumnProbe?.answerBots("archived-pending");
    window.__taskColumnProbe?.answerSnapshot(false);
  });
  const bots = page.getByTestId("epic-left-panel-section-bots");
  await page.getByTestId("task-panel-bots-filter").first().click();
  await page.getByRole("menuitemcheckbox", { name: "Show archived" }).click();
  await page.keyboard.press("Escape");
  await expect(bots.getByText("Release helper", { exact: true })).toBeVisible();
  const search = bots
    .getByTestId("task-panel-bots-search-bar")
    .locator("input");
  await search.fill("Release helper");
  const result = bots.getByTestId("task-panel-bots-search-result");
  await expect(result).toContainText("Release helper");
  await expect(bots.getByText("Loading bots…")).toHaveCount(0);
  await expect(bots.getByText("Loading", { exact: true })).toHaveCount(0);
  await expect(bots.getByRole("button", { name: /^Bots/ })).not.toHaveText(
    /\d/,
  );
  await search.fill("No such title");
  await expect(result).toHaveCount(0);
  await expect(
    bots.locator('[aria-busy="true"]').getByText("Loading", { exact: true }),
  ).toBeVisible();
  await expect(bots.getByText("Loading bots…")).toHaveCount(0);
  const empty = bots.getByTestId("task-panel-bots-search-empty");
  await expect(empty).toHaveCount(0);
  await page.evaluate(() => window.__taskColumnProbe?.answerBots("empty"));
  await expect(empty).toBeVisible();
});

for (const phone of [false, true]) {
  test(`a search without hits waits only for the first list in the ${phone ? "drawer" : "column"}`, async ({
    page,
  }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      fixture("task-column") + "?teamPending" + (phone ? "&drawer" : ""),
    );
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await page.evaluate(() => window.__taskColumnProbe?.setActivePanel("bots"));
    const bots = page.getByTestId(
      phone ? "task-panel-view-bots" : "epic-left-panel-section-bots",
    );
    await bots
      .getByTestId("task-panel-bots-search-input")
      .fill("No such title");
    const empty = bots.getByTestId("task-panel-bots-search-empty");
    const loading = bots.getByText("Loading", { exact: true });
    await expect(loading).toHaveCount(1);
    await expect(empty).toHaveCount(0);
    await expect(bots.getByText("Loading bots…")).toHaveCount(0);
    await page.evaluate(() => window.__taskColumnProbe?.teamDiscovery("ready"));
    await expect(empty).toBeVisible();
    await page.evaluate(() =>
      window.__taskColumnProbe?.teamDiscovery("pending"),
    );
    await nextFrames(page, 3);
    await expect(empty).toBeVisible();
    await expect(loading).toHaveCount(0);
    await expect(bots.getByText("Loading bots…")).toHaveCount(0);
  });
}

test("a message from a hidden archived bot is searchable before inventory answers", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold&ownedHost");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => {
    window.__taskColumnProbe?.openSession();
    window.__taskColumnProbe?.answerBots("archived-pending");
    window.__taskColumnProbe?.answerSnapshot(false);
  });
  const bots = page.getByTestId("epic-left-panel-section-bots");
  await expect(bots.getByText("Release helper")).toHaveCount(0);
  await bots.getByTestId("task-panel-bots-search-input").fill("shipped");
  await expect(
    bots.getByTestId("task-panel-bots-search-message"),
  ).toContainText("The release shipped");
  await expect(
    bots.getByText("Other bots and threads in this task"),
  ).toBeVisible();
  await expect(bots.getByText("Loading bots…")).toHaveCount(0);
  await expect(bots.getByText("Loading", { exact: true })).toHaveCount(0);
  await expect(bots.getByRole("button", { name: /^Bots/ })).not.toHaveText(
    /\d/,
  );
  await expect(bots.getByTestId("task-panel-bots-search-empty")).toHaveCount(0);
});

test.describe("selected phone row", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const scenario of [
    "offline",
    "failed",
    "queued then failed",
    "queued then connected",
  ]) {
    test(scenario, async ({ page }) => {
      await page.clock.install();
      await page.goto(
        fixture("task-column") + "?hold&recovery&strip&title=Coastal+landmarks",
      );
      await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
      await page.evaluate(() => window.__taskColumnProbe?.startDiscovery());
      const tab = page.getByRole("tab", {
        name: /Coastal landmarks/,
        selected: true,
      });
      const toggle = page.getByTestId("task-row-panel-toggle");
      const retry = page
        .getByTestId("epic-repoint-failure")
        .getByText("Retry", { exact: true });
      const drawer = page.getByTestId("mobile-task-panel-drawer");
      await expect(tab).toBeVisible();
      await expect(toggle).toBeVisible();
      if (scenario.startsWith("queued")) await toggle.tap();
      if (scenario !== "queued then connected") {
        if (scenario === "offline")
          await page.evaluate(() => window.__taskColumnProbe?.offline());
        else await page.clock.fastForward(15_000);
        await expect(retry).toBeVisible();
        await nextFrames(page, 5);
        if (scenario === "failed" || scenario === "offline") {
          if (scenario === "offline") await shot(page, "offline-row");
          await expect.soft(toggle).toHaveCount(0, { timeout: 500 });
          await tab.tap();
          await expect(tab).toBeVisible();
          await expect(tab).toHaveAccessibleDescription(
            /Couldn.t load this task/,
            { timeout: 500 },
          );
        }
        await expect(drawer).toHaveCount(0);
        await expect(retry).toBeVisible();
        if (scenario === "offline") return;
        await retry.tap();
        await expect(retry).toHaveCount(0);
      }
      await page.evaluate(() => {
        window.__taskColumnProbe?.openSession();
        window.__taskColumnProbe?.answerBots("rows");
        window.__taskColumnProbe?.answerSnapshot(true);
      });
      await nextFrames(page, 6);
      if (scenario !== "queued then connected") {
        await expect(drawer).toHaveCount(0, { timeout: 500 });
        await toggle.tap();
      }
      await expect(
        drawer.getByText("Release helper", { exact: true }),
      ).toBeVisible();
      const search = drawer.getByTestId("task-panel-bots-search-input");
      await search.tap();
      await search.fill("Release helper");
      await expect(
        drawer.getByTestId("task-panel-bots-search-result"),
      ).toContainText("Release helper");
    });
  }
});
