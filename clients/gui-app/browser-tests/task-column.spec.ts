import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A task's desktop side column, the real `EpicSidebarColumn`: the rail's row of
// icons over a header row and the open panel, and, collapsed, the same icons
// as a vertical strip at the pane's edge. Which icon shows and where it sits
// are the claims, so a real browser; the column's DOM order per side and its
// header's wiring are pinned in `epic-sidebar-column.test.tsx`.

declare global {
  interface Window {
    __taskColumnProbe?: {
      readonly setCollapsed: (collapsed: boolean) => void;
      readonly setSidebarWidthPx: (widthPx: number) => void;
      readonly toggleSidebar: () => boolean;
      readonly showSimulators: () => void;
      readonly showAllPanelsIndividually: () => void;
      readonly showOverflowWithTrailingStack: () => void;
      readonly setActivePanel: (panelId: string) => void;
      readonly setWarningStatus: (warning: boolean) => void;
      readonly setPendingChange: (present: boolean) => void;
      readonly setReparentFailure: (present: boolean) => void;
      readonly setMusicControls: (enabled: boolean) => void;
      readonly setMusicWaitingForLock: (waiting: boolean) => void;
      readonly setTeamSlug: (slug: string | null) => void;
    };
  }
}

const SHOTS_DIR = process.env.SHOTS_DIR;
const EMPTY_THREADS =
  "No threads yet. Start one with New thread in a bot's menu, or hover a message and choose Create thread.";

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
  for (const name of [/^Bots/, /^Threads$/, /^Terminals/, /^Git Diff/]) {
    await expect(rail.getByRole("button", { name })).toBeVisible();
  }
  // The workers are listed under their bots, so the rail has no icon of its own.
  await expect(rail.getByRole("button", { name: /^Workers/ })).toHaveCount(0);
  await expect(panel(page)).toHaveAttribute("data-left-panel-id", "bots");
  await expect(page.getByTestId("epic-sidebar-task-header")).toContainText(
    "Task",
  );

  const headerIcons = page.getByTestId("task-column-header-icons");
  await expect(headerIcons).toBeVisible();
  await expect(page.getByTestId("task-panel-more")).toBeHidden();
  await shot(page, "expanded");

  await expect(page.getByTestId("epic-sidebar-close")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Close panel" })).toHaveCount(
    0,
  );
  const [columnBox, headerBox, iconsBox, railBox] = await Promise.all([
    page.getByTestId("epic-sidebar-column").boundingBox(),
    page.getByTestId("epic-sidebar-task-header").boundingBox(),
    headerIcons.boundingBox(),
    rail.boundingBox(),
  ]);
  if (
    columnBox === null ||
    headerBox === null ||
    iconsBox === null ||
    railBox === null
  ) {
    throw new Error("no layout");
  }
  // The name row is the column's first row, over the rail's icons.
  expect(headerBox.y + headerBox.height).toBeLessThanOrEqual(railBox.y + 1);
  expect(headerBox.y - columnBox.y).toBeLessThan(railBox.y - headerBox.y);
  // The upkeep icons are level with the name and past its text, at the row's right end.
  expect(iconsBox.y).toBeGreaterThanOrEqual(headerBox.y - 1);
  expect(iconsBox.y + iconsBox.height).toBeLessThanOrEqual(railBox.y + 1);
  expect(iconsBox.x).toBeGreaterThanOrEqual(headerBox.x);
  expect(
    columnBox.x + columnBox.width - (iconsBox.x + iconsBox.width),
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
    const headerIcons = page.getByTestId("task-column-header-icons");
    await expect(headerIcons).toBeVisible();
    const [headerBox, expandedIconsBox] = await Promise.all([
      header.boundingBox(),
      headerIcons.boundingBox(),
    ]);
    if (headerBox === null || expandedIconsBox === null) {
      throw new Error("no layout for expanded header icons");
    }
    const headerMid = headerBox.y + headerBox.height / 2;
    expect(expandedIconsBox.y).toBeLessThan(headerMid);
    expect(expandedIconsBox.y + expandedIconsBox.height).toBeGreaterThan(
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

  test("shows the Terminals, Browsers and Simulators stack as one icon named for Terminals", async ({
    page,
  }) => {
    await page.evaluate(() => {
      window.__taskColumnProbe?.showSimulators();
    });
    await nextFrames(page, 2);

    const strip = page.getByTestId("epic-sidebar-rail");
    await expect(strip.getByRole("button", { name: /^Terminals/ })).toHaveCount(
      1,
    );
    await expect(strip.getByRole("button", { name: /^Browsers/ })).toHaveCount(
      0,
    );
    await expect(
      strip.getByRole("button", { name: /^Mobile simulators/ }),
    ).toHaveCount(0);
  });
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

test("a three-member stack draws three sections with a resize handle between each", async ({
  page,
}) => {
  await openColumn(page);
  await page.evaluate(() => {
    window.__taskColumnProbe?.showSimulators();
  });
  await page.getByTestId("epic-rail-terminals").click();

  for (const id of ["terminals", "browsers", "simulators"]) {
    await expect(
      page.getByTestId(`epic-left-panel-section-${id}`),
    ).toBeVisible();
  }
  await expect(page.getByTestId("split-resize-handle")).toHaveCount(2);
  await shot(page, "three-member-stack");
});

test("Browsers' Search browsers button opens the header search field", async ({
  page,
}) => {
  await openColumn(page);
  await page.getByTestId("epic-rail-terminals").click();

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

test("the Threads panel says hover", async ({ page }) => {
  await openColumn(page);

  await page.getByTestId("epic-rail-threads").click();
  await expect(page.getByText(EMPTY_THREADS)).toBeVisible();
});

test("Artifacts: a nested artifact sits inside its parent's group, one level down", async ({
  page,
}) => {
  await openColumn(page);

  const tree = page.getByRole("tree", { name: "Task artifacts tree" });
  const plan = tree.getByRole("treeitem").filter({ hasText: "Release plan" });
  const child = plan
    .first()
    .getByRole("group")
    .getByRole("treeitem")
    .filter({ hasText: "Rollback appendix" });
  await expect(child).toBeVisible();
  const planBox = await plan.first().getByText("Release plan").boundingBox();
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
    const menu = await page.getByRole("menu").boundingBox();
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

test.describe("column header upkeep icons and container fold", () => {
  test("shows icons at default width, folds into More below 19rem out of tab order and accessibility tree, and unfolds when widened", async ({
    page,
  }) => {
    await openColumn(page);

    const icons = page.getByTestId("task-column-header-icons");
    const more = page.getByTestId("task-panel-more");
    await expect(icons).toBeVisible();
    await expect(more).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Usage", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Worker office", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Clean up worktrees", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "More", exact: true }),
    ).toHaveCount(0);

    // Narrow below 19rem (304px): icons hide, More menu button appears.
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(260);
    });
    await expect(more).toBeVisible();
    await expect(icons).toBeHidden();

    // Hidden icons are out of the accessibility tree while More is in it.
    await expect(
      page.getByRole("button", { name: "Usage", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Worker office", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Clean up worktrees", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "More", exact: true }),
    ).toHaveCount(1);

    // Tabbing from the task title's rename button reaches More and never lands
    // inside the hidden icon group.
    const renameButton = page.getByTestId("epic-sidebar-task-header-rename");
    await renameButton.focus();
    await expect(renameButton).toBeFocused();
    let landedOnMore = false;
    for (let step = 0; step < 6; step += 1) {
      await page.keyboard.press("Tab");
      const active = await page.evaluate(() => {
        const el = document.activeElement;
        const iconsEl = document.querySelector(
          '[data-testid="task-column-header-icons"]',
        );
        return {
          inIcons: iconsEl !== null && el !== null && iconsEl.contains(el),
          testId: el?.getAttribute("data-testid") ?? null,
        };
      });
      expect(active.inIcons).toBe(false);
      if (active.testId === "task-panel-more") {
        landedOnMore = true;
        break;
      }
    }
    expect(landedOnMore).toBe(true);

    // Widen back past 19rem: icons return, More hides and leaves the tab order.
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(400);
    });
    await expect(icons).toBeVisible();
    await expect(more).toBeHidden();
    await expect(
      page.getByRole("button", { name: "More", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Worker office", exact: true }),
    ).toHaveCount(1);

    await renameButton.focus();
    for (let step = 0; step < 6; step += 1) {
      await page.keyboard.press("Tab");
      const testId = await page.evaluate(
        () => document.activeElement?.getAttribute("data-testid") ?? null,
      );
      expect(testId).not.toBe("task-panel-more");
    }
  });

  test("status dot opens its popover with pending changes and Escape returns focus to the dot", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(true);
      window.__taskColumnProbe?.setPendingChange(true);
    });

    const dot = page.getByTestId("task-column-status-dot");
    await expect(dot).toBeVisible();
    await expect(dot).toHaveAttribute("data-severity", "warning");

    await dot.click();
    const popover = page.getByTestId("task-column-status-popover");
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId("epic-connection-status")).toBeVisible();
    const pendingButton = popover.getByTestId(
      "epic-write-commands-labelled-button",
    );
    await expect(pendingButton).toBeVisible();
    await expect(pendingButton).toContainText("1 pending change");

    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(dot).toBeFocused();
  });

  test("shows the grey status dot for held failed moves and the Music menu when offered in dark theme", async ({
    page,
  }) => {
    await page.goto(`${fixture("task-column")}?theme=dark`);
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await expect(page.getByTestId("epic-sidebar-rail")).toBeVisible();

    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(false);
      window.__taskColumnProbe?.setReparentFailure(true);
      window.__taskColumnProbe?.setMusicControls(true);
    });

    const dot = page.getByTestId("task-column-status-dot");
    await expect(dot).toBeVisible();
    await expect(dot).toHaveAttribute("data-severity", "activity");

    const musicMore = page.getByTestId("soundtrack-menu-button");
    await expect(musicMore).toBeVisible();
    await musicMore.click();
    await expect(page.getByTestId("soundtrack-menu-items")).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Next track" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });

  for (const dir of ["ltr", "rtl"] as const) {
    for (const teamSlug of [null, "core", "platform-engineering"] as const) {
      test(`folds by content with no overlap across widths (${dir}, team=${teamSlug ?? "none"})`, async ({
        page,
      }) => {
        await page.goto(
          dir === "rtl"
            ? `${fixture("task-column")}?dir=rtl`
            : fixture("task-column"),
        );
        await page.waitForFunction(
          () => window.__taskColumnProbe !== undefined,
        );
        await expect(page.getByTestId("epic-sidebar-rail")).toBeVisible();
        await nextFrames(page, 4);

        for (const warning of [false, true]) {
          for (const music of [false, true]) {
            await page.evaluate(
              ({ slug, warn, mus }) => {
                window.__taskColumnProbe?.setTeamSlug(slug);
                window.__taskColumnProbe?.setWarningStatus(warn);
                window.__taskColumnProbe?.setMusicControls(mus);
                window.__taskColumnProbe?.setSidebarWidthPx(420);
              },
              { slug: teamSlug, warn: warning, mus: music },
            );
            if (teamSlug !== null) {
              await expect(
                page
                  .getByTestId("epic-sidebar-task-header")
                  .getByText(teamSlug),
              ).toBeVisible();
            }
            await nextFrames(page, 3);

            const violations = await page.evaluate(
              async ({
                isRtl,
                hasTeam,
              }: {
                readonly isRtl: boolean;
                readonly hasTeam: boolean;
              }) => {
                const flushLayout = () =>
                  new Promise<void>((resolve) => {
                    window.setTimeout(resolve, 0);
                  });
                const isShown = (el: HTMLElement): boolean =>
                  getComputedStyle(el).display !== "none" &&
                  el.getBoundingClientRect().width > 0;
                const gapBetween = (startBox: DOMRect, endBox: DOMRect) =>
                  isRtl
                    ? startBox.left - endBox.right
                    : endBox.left - startBox.right;
                const availableTitleWidth = (
                  header: HTMLElement,
                  renameBox: DOMRect,
                  teamChip: DOMRect | null,
                ): number => {
                  const headerBox = header.getBoundingClientRect();
                  const chipBox =
                    header.firstElementChild?.getBoundingClientRect() ?? null;
                  const headerStyle = getComputedStyle(header);
                  const pad =
                    Number.parseFloat(headerStyle.paddingLeft) +
                    Number.parseFloat(headerStyle.paddingRight);
                  const gap = Number.parseFloat(headerStyle.columnGap) || 8;
                  const teamReserve =
                    teamChip === null ? 0 : teamChip.width + gap;
                  return (
                    headerBox.width -
                    pad -
                    (chipBox?.width ?? 0) -
                    gap -
                    teamReserve -
                    (renameBox.width + gap)
                  );
                };
                const checkExpandedGeometry = (
                  width: number,
                  header: HTMLElement,
                  rename: HTMLElement,
                  tools: HTMLElement,
                ): string | null => {
                  const toolsBox = tools.getBoundingClientRect();
                  const renameBox = rename.getBoundingClientRect();
                  const usageBox =
                    document
                      .querySelector<HTMLElement>(
                        '[data-testid="epic-usage-icon-button"]',
                      )
                      ?.getBoundingClientRect() ?? null;
                  const teamChip = hasTeam
                    ? (header.children.item(2)?.getBoundingClientRect() ?? null)
                    : null;

                  if (gapBetween(renameBox, toolsBox) < -0.5) {
                    return `w=${width}: rename overlaps tools`;
                  }
                  if (
                    teamChip !== null &&
                    gapBetween(teamChip, toolsBox) < -0.5
                  ) {
                    return `w=${width}: team chip overlaps tools`;
                  }
                  if (
                    usageBox !== null &&
                    gapBetween(renameBox, usageBox) < -0.5
                  ) {
                    return `w=${width}: rename overlaps Usage icon`;
                  }
                  const availableTitle = availableTitleWidth(
                    header,
                    renameBox,
                    teamChip,
                  );
                  if (availableTitle < 58) {
                    return `w=${width}: available title width ${availableTitle.toFixed(1)}px < 58px`;
                  }
                  return null;
                };

                const widths: number[] = [];
                for (let w = 420; w >= 200; w -= 8) widths.push(w);
                for (let w = 208; w <= 420; w += 8) widths.push(w);

                const issues: string[] = [];
                for (const width of widths) {
                  window.__taskColumnProbe?.setSidebarWidthPx(width);
                  await flushLayout();

                  const icons = document.querySelector<HTMLElement>(
                    '[data-testid="task-column-header-icons"]',
                  );
                  const more = document.querySelector<HTMLElement>(
                    '[data-testid="task-panel-more"]',
                  );
                  const tools = document.querySelector<HTMLElement>(
                    '[data-testid="task-column-header-tools"]',
                  );
                  const header = document.querySelector<HTMLElement>(
                    '[data-testid="epic-sidebar-task-header"]',
                  );
                  const rename = document.querySelector<HTMLElement>(
                    '[data-testid="epic-sidebar-task-header-rename"]',
                  );
                  if (
                    icons === null ||
                    more === null ||
                    tools === null ||
                    header === null ||
                    rename === null
                  ) {
                    issues.push(`w=${width}: missing header element`);
                    break;
                  }
                  const iconsVisible = isShown(icons);
                  const moreVisible = isShown(more);
                  if (iconsVisible === moreVisible) {
                    issues.push(
                      `w=${width}: iconsVisible=${String(iconsVisible)} moreVisible=${String(moreVisible)}`,
                    );
                    break;
                  }
                  if (!iconsVisible) continue;

                  const geomIssue = checkExpandedGeometry(
                    width,
                    header,
                    rename,
                    tools,
                  );
                  if (geomIssue !== null) {
                    issues.push(geomIssue);
                    break;
                  }
                }
                return issues;
              },
              { isRtl: dir === "rtl", hasTeam: teamSlug !== null },
            );
            expect(
              violations,
              `dir=${dir} team=${String(teamSlug)} warning=${String(warning)} music=${String(music)}`,
            ).toEqual([]);
          }
        }

        if (teamSlug === "platform-engineering") {
          // Worst case at 312px: music + platform-engineering + rename + warning dot
          // must be folded into More with no overlap.
          await page.evaluate(() => {
            window.__taskColumnProbe?.setTeamSlug("platform-engineering");
            window.__taskColumnProbe?.setWarningStatus(true);
            window.__taskColumnProbe?.setMusicControls(true);
            window.__taskColumnProbe?.setSidebarWidthPx(312);
          });
          await expect(page.getByTestId("task-panel-more")).toBeVisible();
          await expect(
            page.getByTestId("task-column-header-icons"),
          ).toBeHidden();
          const [renameBox, toolsBox] = await Promise.all([
            page.getByTestId("epic-sidebar-task-header-rename").boundingBox(),
            page.getByTestId("task-column-header-tools").boundingBox(),
          ]);
          if (renameBox === null || toolsBox === null) {
            throw new Error("no layout at 312px");
          }
          if (dir === "rtl") {
            expect(toolsBox.x + toolsBox.width).toBeLessThanOrEqual(
              renameBox.x + 0.5,
            );
          } else {
            expect(toolsBox.x).toBeGreaterThanOrEqual(
              renameBox.x + renameBox.width - 0.5,
            );
          }
        }
      });
    }
  }

  test("status popover does not reopen when warning returns while renaming the task", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(true);
    });

    const dot = page.getByTestId("task-column-status-dot");
    await expect(dot).toBeVisible();
    await dot.click();
    await expect(page.getByTestId("task-column-status-popover")).toBeVisible();

    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(false);
    });
    await expect(dot).toHaveCount(0);
    await expect(page.getByTestId("task-column-status-popover")).toHaveCount(0);

    await page.getByTestId("epic-sidebar-task-header-rename").click();
    const input = page.getByTestId("epic-sidebar-task-header-title-input");
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await input.fill("Draft title");

    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(true);
    });
    await expect(dot).toBeVisible();
    await nextFrames(page, 4);

    await expect(page.getByTestId("task-column-status-popover")).toHaveCount(0);
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Draft title");
  });

  test("folding closes open header overlays; unfolding closes the folded More menu", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(true);
      window.__taskColumnProbe?.setMusicControls(true);
    });

    const more = page.getByTestId("task-panel-more");
    const dot = page.getByTestId("task-column-status-dot");
    const music = page.getByTestId("soundtrack-menu-button");

    // Open status popover, fold across threshold -> popover closes.
    await dot.click();
    await expect(page.getByTestId("task-column-status-popover")).toBeVisible();
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(220);
    });
    await expect(more).toBeVisible();
    await expect(page.getByTestId("task-column-status-popover")).toHaveCount(0);

    // Unfold, open Music menu, fold again -> Music menu closes.
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(420);
    });
    await expect(music).toBeVisible();
    await music.click();
    await expect(page.getByTestId("soundtrack-menu-items")).toBeVisible();
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(220);
    });
    await expect(more).toBeVisible();
    await expect(page.getByTestId("soundtrack-menu-items")).toHaveCount(0);

    // Open folded More menu, unfold -> menu closes.
    await more.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(420);
    });
    await expect(dot).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("Music menu does not reopen by itself when soundtrack lock returns while renaming the task", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setMusicControls(true);
    });

    const music = page.getByTestId("soundtrack-menu-button");
    await expect(music).toBeVisible();
    await music.click();
    await expect(page.getByTestId("soundtrack-menu-items")).toBeVisible();

    await page.evaluate(() => {
      window.__taskColumnProbe?.setMusicWaitingForLock(true);
    });
    await expect(music).toHaveCount(0);
    await expect(page.getByTestId("soundtrack-menu-items")).toHaveCount(0);

    await page.getByTestId("epic-sidebar-task-header-rename").click();
    const input = page.getByTestId("epic-sidebar-task-header-title-input");
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await input.fill("Draft title");

    await page.evaluate(() => {
      window.__taskColumnProbe?.setMusicWaitingForLock(false);
    });
    await expect(music).toBeVisible();
    await nextFrames(page, 4);

    await expect(page.getByTestId("soundtrack-menu-items")).toHaveCount(0);
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Draft title");
  });

  test("folding the column after the Music button disappears does not steal focus from the rename input", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setMusicControls(true);
    });

    const music = page.getByTestId("soundtrack-menu-button");
    await expect(music).toBeVisible();
    await music.click();
    await expect(page.getByTestId("soundtrack-menu-items")).toBeVisible();

    await page.evaluate(() => {
      window.__taskColumnProbe?.setMusicWaitingForLock(true);
    });
    await expect(music).toHaveCount(0);
    await expect(page.getByTestId("soundtrack-menu-items")).toHaveCount(0);

    await page.getByTestId("epic-sidebar-task-header-rename").click();
    const input = page.getByTestId("epic-sidebar-task-header-title-input");
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await input.fill("Draft title");

    await page.evaluate(() => {
      window.__taskColumnProbe?.setSidebarWidthPx(220);
    });
    await expect(page.getByTestId("task-panel-more")).toBeVisible();
    await nextFrames(page, 4);

    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Draft title");
  });

  test("choosing pending changes from the status dot via keyboard returns focus to the dot after Escape in the dialog", async ({
    page,
  }) => {
    await openColumn(page);
    await page.evaluate(() => {
      window.__taskColumnProbe?.setWarningStatus(true);
      window.__taskColumnProbe?.setPendingChange(true);
    });

    const dot = page.getByTestId("task-column-status-dot");
    await expect(dot).toBeVisible();
    await dot.focus();
    await page.keyboard.press("Enter");

    const pendingButton = page
      .getByTestId("task-column-status-popover")
      .getByTestId("epic-write-commands-labelled-button");
    await expect(pendingButton).toBeVisible();
    await pendingButton.focus();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("task-column-status-popover")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(dot).toBeFocused();
  });

  test("folded More menu at 260px opens by click and keyboard and omits Files, Comments and Sharing", async ({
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
    for (const name of ["Files", "Comments", "Sharing"]) {
      await expect(page.getByRole("menuitem", { name })).toHaveCount(0);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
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
