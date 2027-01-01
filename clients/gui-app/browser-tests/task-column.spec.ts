import { expect, test, type Page } from "@playwright/test";

import {
  boxOf,
  fixture,
  nextFrames,
  settledLayer,
} from "./support/fixtures.ts";
import {
  TASK_COLUMN_USE,
  openColumn,
  panel,
  setCollapsed,
  shot,
} from "./support/task-column.ts";

test.use(TASK_COLUMN_USE);

for (const role of ["editor", "owner"]) {
  test(`Move here keeps the ${role} badge with the name and both actions inside the panel`, async ({
    page,
  }) => {
    await page.goto(`${fixture("task-column")}?moveHereLayout=${role}`);
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await page.evaluate(() =>
      window.__taskColumnProbe?.setActivePanel("sharing"),
    );
    const row = page.getByTestId("team-access-row");
    await expect(row.getByText("Move here", { exact: true })).toBeVisible();
    await expect(row.getByTestId("team-role-badge")).toHaveText(
      role === "editor" ? "Editor" : "Owner",
    );
    await page.evaluate(() => document.fonts.ready);

    for (const [width, font, dir] of [
      [520, 16, "ltr"],
      [200, 16, "ltr"],
      [200, 20, "ltr"],
      [200, 20, "rtl"],
    ] as const) {
      await page.evaluate(
        ({ width, font, dir }) => {
          document.documentElement.style.fontSize = `${String(font)}px`;
          document.documentElement.dir = dir;
          window.__taskColumnProbe?.setSidebarWidthPx(width);
        },
        { width, font, dir },
      );
      await nextFrames(page, 3);
      const panel = await boxOf(page.getByTestId("epic-sidebar-column"));
      const avatar = await boxOf(row.locator('[data-slot="avatar"]'));
      const name = await boxOf(row.locator("p").first());
      const badge = await boxOf(row.getByTestId("team-role-badge"));
      const move = await boxOf(row.getByTestId("team-move-button"));
      const remove = await boxOf(row.getByTestId("team-revoke-button"));
      expect(panel.width).toBeCloseTo(width, 0);
      for (const box of [avatar, name, badge, move, remove]) {
        expect(box.x).toBeGreaterThanOrEqual(panel.x);
        expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
      }
      expect(name.width).toBeGreaterThan(24);
      expect(name.y + name.height).toBeGreaterThan(badge.y);
      expect(name.y).toBeLessThan(badge.y + badge.height);
      const center = (box: { y: number; height: number }) =>
        box.y + box.height / 2;
      expect(center(avatar)).toBeCloseTo(center(badge), 0);
      expect(center(move)).toBeCloseTo(center(remove), 0);
      if (width === 200) {
        expect(move.y).toBeGreaterThan(badge.y + badge.height);
      } else {
        expect(center(move)).toBeCloseTo(center(badge), 0);
      }
    }
  });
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

test("Bots: lists a bot with no worker under it, and its filter holds worker and archive visibility", async ({
  page,
}) => {
  await openColumn(page);
  // Bots is the panel a task opens on, and its icon is the one that is lit:
  // pressing a lit icon would collapse the column.
  await expect(panel(page)).toHaveAttribute("data-left-panel-id", "bots");
  await expect(page.getByText("Release helper")).toBeVisible();
  await expect(page.getByText("Release reviewer")).toHaveCount(0);

  await page.getByTestId("task-panel-bots-filter").first().click();
  await expect(page.getByRole("menuitemcheckbox")).toHaveText([
    "Show workers",
    "Show archived",
  ]);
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
