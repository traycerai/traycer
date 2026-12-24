import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { OPEN_HOVER_CARD } from "./support/hover-card.ts";

// Pictures of the desktop task list in the dark theme, at the strip's default
// width: grouped by Task / Factory, grouped by environment and by ownership, the view menu, a
// single environment flat and grouped, a new-task draft in each grouping, the
// title band's controls, and a task's hover card in each of the ways it names
// its environment and labels. Each is saved with the test's output path, and into
// TASK_LIST_SHOTS_DIR as <name>.png when that is set. The claims beside each
// picture are the ones the picture shows.

const SHOTS_DIR = process.env.TASK_LIST_SHOTS_DIR;

test.use({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
  colorScheme: "dark",
});

/** `?listing=mixed` lists four of the viewer's own tasks, a team's and a shared one. */
const MIXED_TASKS = 6;

interface Shot {
  /** The page's own query, after the left placement and the signed-in account. */
  readonly query: string;
  readonly tabs: number;
  /** Whether a new-task draft is opened as the front tab. */
  readonly draft: boolean;
  /** The headings the list draws, which is what the list waits for. */
  readonly headings: number;
  /**
   * The rows marked with the people icon, which the list waits for as the
   * listing arrives after the tabs and tells whose they are.
   */
  readonly peopleIcons: number;
}

const FLAT: Shot = {
  query: "listing=mixed",
  tabs: MIXED_TASKS,
  draft: false,
  headings: 1,
  peopleIcons: 2,
};
const BY_ENVIRONMENT: Shot = {
  ...FLAT,
  query: "listing=mixed&group=environment",
  headings: 3,
  peopleIcons: 0,
};
const BY_OWNERSHIP: Shot = {
  ...FLAT,
  query: "listing=mixed&group=ownership",
  headings: 2,
};
/**
 * `?listing=1` lists four tasks, all the viewer's own, all in Personal, and
 * `?team=0` leaves the team out, so the account has the one environment.
 */
const SINGLE_ENVIRONMENT: Shot = {
  query: "listing=1&team=0",
  tabs: 4,
  draft: false,
  headings: 1,
  peopleIcons: 0,
};
const SINGLE_ENVIRONMENT_GROUPED: Shot = {
  ...SINGLE_ENVIRONMENT,
  query: "listing=1&team=0&group=environment",
  headings: 1,
};

async function openList(page: Page, shot: Shot): Promise<void> {
  await page.goto(
    `${fixture("app-column-top")}?placement=left&account=1&viewer=1&history=1&host=1&${shot.query}`,
  );
  await page.waitForFunction(() => window.__appColumnTopProbe !== undefined);
  await page.locator("main").waitFor();
  await page.evaluate((count) => {
    window.__appColumnTopProbe?.openTabs(count);
  }, shot.tabs);
  if (shot.draft) {
    await page.evaluate(() => {
      window.__appColumnTopProbe?.openNewTaskDraft();
    });
  }
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(page.getByTestId("task-list-count")).toHaveText(
    String(shot.tabs),
  );
  await expect(page.getByTestId("task-list-row-people")).toHaveCount(
    shot.peopleIcons,
  );
  await expect(page.locator("[data-task-list-section-headed]")).toHaveCount(
    shot.headings,
  );
  await nextFrames(page, 4);
}

async function save(
  testInfo: TestInfo,
  name: string,
  png: Buffer,
): Promise<void> {
  await writeFile(testInfo.outputPath(`${name}.png`), png);
  await testInfo.attach(name, { body: png, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, `${name}.png`), png);
  }
}

/**
 * Saves the strip down to the end of its list, with `also` in frame when it
 * reaches past the strip (the view menu), and a margin around.
 */
async function shoot(
  page: Page,
  testInfo: TestInfo,
  name: string,
  also: Locator | null,
): Promise<void> {
  const margin = 16;
  const strip = await boxOf(page.getByTestId("side-tab-strip"));
  const list = await boxOf(page.getByTestId("header-tab-strip-scroll"));
  let right = strip.x + strip.width;
  let bottom = list.y + list.height;
  if (also !== null) {
    const extra = await boxOf(also);
    right = Math.max(right, extra.x + extra.width);
    bottom = Math.max(bottom, extra.y + extra.height);
  }
  const png = await page.screenshot({
    clip: {
      x: Math.max(0, strip.x - margin),
      y: 0,
      width: right + margin - Math.max(0, strip.x - margin),
      height: bottom + margin,
    },
  });
  await save(testInfo, name, png);
}

const viewOptions = (page: Page): Locator =>
  page.getByTestId("task-list-view-options");

test("Task / Factory is the default, with the people icon on the team's and shared rows", async ({
  page,
}, testInfo) => {
  await openList(page, FLAT);

  await expect(page.locator("[data-task-list-section]")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Tasks, 6" })).toBeVisible();
  await expect(page.getByTestId("task-list-row-people")).toHaveCount(2);
  await expect(viewOptions(page)).not.toHaveAttribute("data-grouped", /.*/);
  await shoot(page, testInfo, "task-factory-default", null);
});

test("grouped by environment: Personal, the team and Shared, no people icon", async ({
  page,
}, testInfo) => {
  await openList(page, BY_ENVIRONMENT);

  await expect(page.getByRole("button", { name: "Personal, 4" })).toBeVisible();
  await expect(page.getByRole("button", { name: "acme, 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Shared, 1" })).toBeVisible();
  await expect(page.getByTestId("task-list-row-people")).toHaveCount(0);
  await expect(viewOptions(page)).toHaveAttribute("data-grouped", "true");
  await shoot(page, testInfo, "grouped-environment", null);
});

test("grouped by ownership: Mine and By others, with the people icon on the others' rows", async ({
  page,
}, testInfo) => {
  await openList(page, BY_OWNERSHIP);

  await expect(page.getByRole("button", { name: "Mine, 4" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "By others, 2" }),
  ).toBeVisible();
  await expect(page.getByTestId("task-list-row-people")).toHaveCount(2);
  await shoot(page, testInfo, "grouped-ownership", null);
});

test("the view menu offers the groupings, then the sorts", async ({
  page,
}, testInfo) => {
  await openList(page, FLAT);

  await viewOptions(page).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitemradio")).toHaveText([
    "Task / Factory",
    "Ownership",
    "Environment",
    "None",
    "Tab order",
    "Last activity",
    "Name",
  ]);
  await expect(menu.getByRole("menuitem")).toHaveCount(0);
  await nextFrames(page, 4);
  await shoot(page, testInfo, "view-menu-open", menu);
});

test("a single environment of the person's own tasks draws the view icon, undotted, and the plus", async ({
  page,
}, testInfo) => {
  await openList(page, SINGLE_ENVIRONMENT);

  await expect(viewOptions(page)).toBeVisible();
  await expect(viewOptions(page)).not.toHaveAttribute("data-grouped", /.*/);
  await expect(page.getByTestId("task-list-new-task")).toBeVisible();
  await shoot(page, testInfo, "single-environment-own-tasks", null);
});

test("grouped by environment, a single environment draws one Personal heading and the view icon dotted", async ({
  page,
}, testInfo) => {
  await openList(page, SINGLE_ENVIRONMENT_GROUPED);

  await expect(page.locator("[data-task-list-section]")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Personal, 4" })).toBeVisible();
  await expect(viewOptions(page)).toHaveAttribute("data-grouped", "true");
  await shoot(page, testInfo, "single-environment-grouped", null);
});

test("a new-task draft is the last row of the flat list", async ({
  page,
}, testInfo) => {
  await openList(page, { ...FLAT, draft: true });

  const draft = await boxOf(page.getByTestId("tab-draft-fixture-new-task"));
  const lastTask = await boxOf(page.getByTestId("tab-epic-fixture-tab-5"));
  expect(draft.y).toBeGreaterThan(lastTask.y);
  await shoot(page, testInfo, "draft-flat", null);
});

test("a new-task draft is drawn apart below the headings when grouped by environment", async ({
  page,
}, testInfo) => {
  await openList(page, { ...BY_ENVIRONMENT, draft: true });

  const run = page.locator("[data-task-list-section='draft']");
  await expect(run.getByTestId("tab-draft-fixture-new-task")).toBeVisible();
  await expect(run.locator("[data-section-fold]")).toHaveCount(0);
  await shoot(page, testInfo, "draft-environment", null);
});

test("a new-task draft is among Mine when grouped by ownership", async ({
  page,
}, testInfo) => {
  await openList(page, { ...BY_OWNERSHIP, draft: true });

  await expect(
    page
      .locator("[data-task-list-section='mine']")
      .getByTestId("tab-draft-fixture-new-task"),
  ).toBeVisible();
  // The heading counts the tasks, as the Tasks line does, not the draft.
  await expect(page.getByRole("button", { name: "Mine, 4" })).toBeVisible();
  await shoot(page, testInfo, "draft-ownership", null);
});

test("under the macOS title band the top row has back, forward, the bell, History and the toggle, and no layers icon", async ({
  page,
}, testInfo) => {
  await openList(page, { ...FLAT, query: "listing=mixed&wco=mac" });

  const block = page.getByTestId("side-strip-top-block");
  for (const control of [
    block.getByTestId("history-nav-back"),
    block.getByTestId("history-nav-forward"),
    block.getByTestId("notifications-bell"),
    block.getByTestId("history-button"),
    block.getByRole("button", { name: "Hide the task list" }),
  ]) {
    await expect(control).toBeVisible();
  }
  await expect(page.getByTestId("task-list-environment-switcher")).toHaveCount(
    0,
  );
  const top = await boxOf(block);
  const png = await page.screenshot({
    clip: {
      x: 0,
      y: 0,
      width: top.x + top.width + 8,
      height: top.y + top.height + 8,
    },
  });
  await save(testInfo, "top-row-mac-band", png);
});

/** The card of the task in tab `index`, opened by the pointer after the strip's preview delay. */
async function hoverCardOf(page: Page, index: number): Promise<Locator> {
  const row = page.locator(
    `[data-task-list-row="fixture-tab-${String(index)}"]`,
  );
  const { x, y } = await centreOf(row);
  await page.mouse.move(x, y);
  const card = page.locator(OPEN_HOVER_CARD);
  await expect(card).toBeVisible();
  await nextFrames(page, 4);
  return card;
}

const LABELLED = "listing=mixed&labels=1";
/** The card's environment line and its labels, which a card draws only when it has them. */
const ENVIRONMENT_LINE = "task-hover-card-environment";
const LABEL_CHIPS = "task-hover-card-labels";

test("a team's task's card names its environment and draws its labels", async ({
  page,
}, testInfo) => {
  await openList(page, { ...FLAT, query: LABELLED });

  const card = await hoverCardOf(page, 2);

  await expect(card.getByTestId(ENVIRONMENT_LINE)).toHaveText("acme");
  // Seeded as Backend, Urgent, Q1: the card lists the person's own by name.
  await expect(card.getByTestId(LABEL_CHIPS).locator("> *")).toHaveText([
    "Backend",
    "Q1",
    "Urgent",
  ]);
  // The row's colour bar draws the same labels, in the same order.
  const chipColors = await card
    .getByTestId(LABEL_CHIPS)
    .locator("> * > :first-child")
    .evaluateAll((dots) =>
      dots.map((dot) => getComputedStyle(dot).backgroundColor),
    );
  const barColors = await page
    .locator('[data-task-list-row="fixture-tab-2"] [data-accent-piece]')
    .evaluateAll((pieces) =>
      pieces.map((piece) => getComputedStyle(piece).backgroundColor),
    );
  expect(chipColors).toHaveLength(3);
  expect(barColors).toEqual(chipColors);
  await shoot(page, testInfo, "hover-card-environment-and-labels", card);
});

test("grouped by environment the card keeps the labels and leaves its environment to the heading", async ({
  page,
}, testInfo) => {
  await openList(page, {
    ...BY_ENVIRONMENT,
    query: `${LABELLED}&group=environment`,
  });

  const card = await hoverCardOf(page, 2);

  await expect(card.getByTestId(ENVIRONMENT_LINE)).toHaveCount(0);
  await expect(card.getByTestId(LABEL_CHIPS)).toBeVisible();
  await shoot(page, testInfo, "hover-card-grouped-environment", card);
});

test("with one environment the card draws the labels and no environment", async ({
  page,
}, testInfo) => {
  await openList(page, {
    ...FLAT,
    query: `${LABELLED}&team=0`,
    tabs: 2,
    peopleIcons: 0,
  });

  const card = await hoverCardOf(page, 1);

  await expect(card.getByTestId(ENVIRONMENT_LINE)).toHaveCount(0);
  // Seeded as Roadmap, Q1: listed by name.
  await expect(card.getByTestId(LABEL_CHIPS).locator("> *")).toHaveText([
    "Q1",
    "Roadmap",
  ]);
  await shoot(page, testInfo, "hover-card-one-environment", card);
});

test("a task with no labels draws the environment and no chips", async ({
  page,
}, testInfo) => {
  await openList(page, { ...FLAT, query: LABELLED });

  const card = await hoverCardOf(page, 3);

  await expect(card.getByTestId(ENVIRONMENT_LINE)).toHaveText("Personal");
  await expect(card.getByTestId(LABEL_CHIPS)).toHaveCount(0);
  await shoot(page, testInfo, "hover-card-no-labels", card);
});

test("a shared task's card names no environment", async ({
  page,
}, testInfo) => {
  await openList(page, { ...FLAT, query: LABELLED });

  const card = await hoverCardOf(page, 4);

  await expect(card.getByTestId(ENVIRONMENT_LINE)).toHaveCount(0);
  await shoot(page, testInfo, "hover-card-shared", card);
});
