import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, nextFrames, type Box } from "./support/fixtures.ts";
import {
  openSkillsSettings,
  PERSONAL_ENVIRONMENT,
  TEAM_ENVIRONMENT,
} from "./support/skills-settings.ts";

// SETTINGS > SKILLS WHERE A WINDOW IS NOT WIDE, IN REAL CHROME: the line over
// each table, which stands still as one types, a cell with several places, a
// long repository name, an opened
// skill's head and the heads of a stacked table. All of it is layout, which
// jsdom does not do, so the fixture is the real Settings modal, and the phone's
// Settings page (`settings-modal-only`), on its real Skills page in a team. The
// app's own text size is set, on which the widths depend.

/** A Settings window in which the page is 647px wide, as the designs have it. */
const WINDOW = { width: 1144, height: 800 };
/** A phone, whose page is under the tables' 36rem breakpoint. */
const PHONE = { width: 400, height: 800 };

const REPOSITORY = "acme-platform-engineering/agent-skills-collection";
const FACTORY = {
  kind: "factory",
  taskId: "task-release",
  name: "Quarterly release automation pipeline",
  taskKind: "factory",
};
const BOT = {
  kind: "bot",
  taskId: "task-release",
  chatId: "chat-release",
  name: "Release notes and compliance documentation coordinator",
};
const ONE_WORD = "Releasenotesandcompliancedocumentationcoordinator";
const LONG_NAME = "incident-triage-and-escalation-runbook";
const NOW = Date.now();
const MINUTE = 60_000;

/** A skill of the team in use where `places` say, with `fields` for what a case is about. */
function skill(
  name: string,
  places: readonly object[],
  fields: Readonly<Record<string, unknown>>,
): object {
  return {
    skillId: name,
    owner: { kind: "team", name: "Acme", environmentId: null },
    mode: "supervised",
    reviewer: true,
    shared: `${name}-v1`,
    inUse: {
      version: `${name}-v1`,
      name,
      description: `What ${name} does.`,
      places,
      changedAt: NOW - 90 * MINUTE,
      mayTurn: true,
    },
    waiting: [],
    ...fields,
  };
}

/** A repository a skill was imported from, and edited here since. */
function importedFrom(label: string, name: string): object {
  return {
    label,
    customized: true,
    refKind: "branch",
    ref: "main",
    commitSha: "4f2a9c1000000000000000000000000000000000",
    settled: `${name}-v1`,
  };
}

/** A change waiting on a skill, `minutesAgo` old. */
function waiting(
  name: string,
  minutesAgo: number,
  by: object,
  places: readonly object[],
): object {
  return {
    version: `${name}-next`,
    environment: { kind: "team", name: "Acme" },
    gone: false,
    name,
    places,
    by,
    reason: "Tightened the steps.",
    at: NOW - minutesAgo * MINUTE,
  };
}

const SKILLS = [
  skill(
    "triage",
    [FACTORY, BOT, { ...FACTORY, taskId: "t2", name: "Support" }],
    {
      source: importedFrom(REPOSITORY, "triage"),
    },
  ),
  skill("format-rules", [BOT], {}),
  skill("unbroken-rules", [{ ...FACTORY, name: ONE_WORD }], {}),
  skill(LONG_NAME, [{ kind: "environment" }], {
    source: importedFrom("acme/kit", LONG_NAME),
  }),
  skill("zeta-gate", [{ kind: "environment" }], {
    source: importedFrom(REPOSITORY, "zeta-gate"),
    waiting: [
      waiting(
        "zeta-gate",
        10,
        { person: null, bot: null, source: REPOSITORY },
        [FACTORY, BOT],
      ),
    ],
  }),
  skill("alpha-notes", [{ kind: "environment" }], {
    waiting: [
      waiting("alpha-notes", 30, { person: null, bot: { name: "Scribe" } }, [
        { kind: "environment" },
      ]),
    ],
  }),
];

/** A change of a skill's text in History. */
function edit(name: string, minutesAgo: number): object {
  return {
    id: `${name}-edit`,
    at: NOW - minutesAgo * MINUTE,
    by: { person: "Dana", avatarUrl: null, bot: null },
    lines: [
      {
        about: "skill",
        skillId: name,
        name,
        owner: { kind: "team", name: "Acme", environmentId: null },
        happened: {
          kind: "changed",
          before: `${name}-v0`,
          version: `${name}-v1`,
          what: "text",
          places: null,
          restored: false,
        },
      },
    ],
  };
}

async function openSkills(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
  query: string,
): Promise<void> {
  await page.setViewportSize(viewport);
  await openSkillsSettings(page, {
    query,
    environments: [PERSONAL_ENVIRONMENT, TEAM_ENVIRONMENT],
    pick: { kind: "team", environmentId: "env-acme" },
    answers: {
      list: { skills: SKILLS, reviewer: true, newSkillsMode: "supervised" },
      "repository/list": { repositories: [] },
      deleted: { skills: [] },
      log: {
        readAt: NOW,
        seenUpTo: NOW,
        entries: [edit("format-rules", 5), edit("zeta-gate", 9)],
      },
      seen: { seenUpTo: NOW },
      history: { versions: [] },
    },
  });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "15px";
  });
  await expect(page.getByRole("table", { name: "Skills" })).toBeVisible();
}

function openInWindow(page: Page): Promise<void> {
  return openSkills(page, WINDOW, "");
}

function openOnPhone(page: Page): Promise<void> {
  return openSkills(page, PHONE, "&phone=1&path=/settings/skills");
}

function middleOf(box: Box): number {
  return box.y + box.height / 2;
}

/** Each of these has its middle at the first one's height. */
async function expectOneLine(controls: readonly Locator[]): Promise<void> {
  const [first, ...rest] = await Promise.all(controls.map(boxOf));
  for (const box of rest)
    expect(Math.abs(middleOf(box) - middleOf(first))).toBeLessThanOrEqual(4);
}

/** Each of these starts under the bottom of `above`. */
async function expectAllBelow(
  above: Locator,
  controls: readonly Locator[],
): Promise<void> {
  const top = await boxOf(above);
  for (const box of await Promise.all(controls.map(boxOf)))
    expect(box.y).toBeGreaterThanOrEqual(top.y + top.height - 1);
}

/** How far the element's content runs past its own box, sideways. */
function overflowOf(locator: Locator): Promise<number> {
  return locator.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
}

/** The controls of the line over the table of `searchLabel`. */
function toolsOf(page: Page, searchLabel: string, count: string): Locator[] {
  return [
    page.getByRole("searchbox", { name: searchLabel }),
    page.getByRole("button", { name: "Filter", exact: true }),
    page.getByRole("button", { name: /^Group by/ }),
    page.getByText(count, { exact: true }),
  ];
}

function sharedTools(page: Page): Locator[] {
  return [
    ...toolsOf(page, "Search skills", "6 skills"),
    page.getByRole("button", { name: /^Sort by/ }),
  ];
}

function needsApprovalTools(page: Page): Locator[] {
  return [
    ...toolsOf(page, "Search changes", "2 skills"),
    page.getByRole("button", { name: "Review all with an agent" }),
  ];
}

function rowOf(table: Locator, name: string): Locator {
  return table.getByRole("row").filter({
    has: table.page().getByRole("button", { name, exact: true }),
  });
}

/** A name as its row draws it, which a screen reader is told apart from it. */
function drawnIn(row: Locator, name: string): Locator {
  return row.locator("[aria-hidden]").getByText(name, { exact: true });
}

test("keeps the skill name readable above its controls when the row stacks", async ({
  page,
}) => {
  await openInWindow(page);
  const row = rowOf(page.getByRole("table", { name: "Skills" }), LONG_NAME);
  const name = row.getByRole("button", { name: LONG_NAME, exact: true });
  const controls = [
    row.getByRole("switch"),
    row.getByRole("button", { name: `Delete ${LONG_NAME}` }),
  ];
  await row.hover();
  const sizes = await Promise.all(controls.map(boxOf));
  // Below 768px the panel has the whole window. Exercise the same narrow
  // columns the 195px rail used to leave at 390px and 320px.
  for (const width of [390, 320, 195, 125]) {
    await page.setViewportSize({ width, height: 800 });
    await row.hover();
    await expect(name).toBeVisible();
    expect(await overflowOf(name)).toBeLessThanOrEqual(0);
    expect(await overflowOf(row)).toBeLessThanOrEqual(0);
    if (width < 320) await expectAllBelow(name, controls);
    for (const [index, control] of controls.entries()) {
      const box = await boxOf(control);
      expect(box.width).toBeGreaterThanOrEqual(sizes[index].width);
      expect(box.height).toBeGreaterThanOrEqual(sizes[index].height);
    }
  }
});

test("gives a pending update and its Edited here badge separate lines in a narrow window", async ({
  page,
}) => {
  await openSkills(page, { width: 125, height: 800 }, "");
  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const table = page.getByRole("table", { name: "Needs approval" });
  const row = rowOf(table, "zeta-gate");
  const name = row.getByRole("button", { name: "zeta-gate", exact: true });
  const badge = row.getByText("Edited here", { exact: true });
  await expect(name).toBeVisible();
  await expectAllBelow(name, [badge]);
  for (const part of [name, badge, row])
    expect(await overflowOf(part)).toBeLessThanOrEqual(0);
});

test("keeps the line over each table one line in a Settings window", async ({
  page,
}) => {
  await openInWindow(page);
  await expectOneLine(sharedTools(page));

  await page.getByRole("button", { name: /^Group by/ }).click();
  await page.getByRole("menuitemradio", { name: "Who gets it" }).click();
  await expect(
    page.getByRole("button", { name: "Group by Who gets it" }),
  ).toBeVisible();
  await expectOneLine(sharedTools(page));

  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  await expectOneLine(needsApprovalTools(page));
});

test("gives the search over each table a line of its own on a phone", async ({
  page,
}) => {
  await openOnPhone(page);
  const [search, ...others] = sharedTools(page);
  await expectAllBelow(search, others);

  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const [changes, ...rest] = needsApprovalTools(page);
  await expectAllBelow(changes, rest);
});

/** Where each of these starts and ends, from the left of the window. */
async function edgesOf(
  controls: readonly Locator[],
): Promise<readonly (readonly [number, number])[]> {
  const boxes = await Promise.all(controls.map(boxOf));
  return boxes.map(({ x, width }) => [x, x + width] as const);
}

/**
 * Types `word` into `search` a letter at a time, down to `noMatch`: every
 * control of the line keeps both its edges, and the count its right one.
 */
async function typeWithNothingMoving(line: {
  readonly search: Locator;
  readonly controls: readonly Locator[];
  readonly count: Locator;
  readonly word: string;
  readonly noMatch: string;
}): Promise<void> {
  const { search, controls, count, word, noMatch } = line;
  const page = search.page();
  const all = [search, ...controls];
  await expect(count).toBeVisible();
  const edges = await edgesOf(all);
  const [[, countEnd]] = await edgesOf([count]);
  for (const letter of word) {
    await search.press(letter);
    await nextFrames(page, 2);
    // One that went is said at once, not waited for as a box to measure.
    for (const control of all) await expect(control).toBeVisible();
    expect(await edgesOf(all)).toEqual(edges);
    const [[, end]] = await edgesOf([count]);
    expect(end).toBeCloseTo(countEnd, 0);
  }
  await expect(page.getByText(noMatch, { exact: true })).toBeVisible();
}

test("moves nothing on the line over a table as one types a search, down to no match", async ({
  page,
}) => {
  await openInWindow(page);
  const filter = page.getByRole("button", { name: "Filter", exact: true });
  const groupBy = page.getByRole("button", { name: /^Group by/ });
  const searchOf = (name: string) => page.getByRole("searchbox", { name });

  await typeWithNothingMoving({
    search: searchOf("Search skills"),
    controls: [filter, groupBy, page.getByRole("button", { name: /^Sort by/ })],
    count: page.getByText(/^(6 skills|\d of 6)$/),
    word: "rulesq",
    noMatch: "No skills match.",
  });

  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const reviewAll = page.getByRole("button", {
    name: "Review all with an agent",
  });
  await typeWithNothingMoving({
    search: searchOf("Search changes"),
    controls: [filter, groupBy, reviewAll],
    count: page.getByText(/^(2 skills|\d of 2)$/),
    word: "zetaq",
    noMatch: "Nothing matches.",
  });
  await expect(reviewAll).toHaveAttribute("aria-disabled", "true");

  await page.getByRole("tab", { name: "History" }).click();
  const history = searchOf("Search history");
  const entries = page.getByText(/^(2 entries|\d of 2)$/);
  await expectOneLine([history, filter, groupBy, entries]);
  await typeWithNothingMoving({
    search: history,
    controls: [filter, groupBy],
    count: entries,
    word: "zetaq",
    noMatch: "Nothing matches.",
  });

  await page.getByRole("tab", { name: "Installed" }).click();
  const computer = page
    .getByRole("tabpanel")
    .getByRole("button", { name: /Mac Studio/ });
  const installed = searchOf("Search installed skills");
  const found = page.getByText(/^(3 skills|\d of 3)$/);
  await expectOneLine([computer, installed, filter, groupBy, found]);
  await typeWithNothingMoving({
    search: installed,
    controls: [computer, filter, groupBy],
    count: found,
    word: "deployq",
    noMatch: "No skills match.",
  });
});

/** The first name is cut with an ellipsis where it has no room, beside the whole of `more`. */
async function expectFirstAndMore(row: Locator, more: string): Promise<void> {
  const name = drawnIn(row, FACTORY.name);
  const rest = row.getByText(more, { exact: true });
  await expect(rest).toBeVisible();
  await expectOneLine([name, rest]);
  expect(await overflowOf(name)).toBeGreaterThan(0);
  await expect(name).toHaveCSS("text-overflow", "ellipsis");
  expect(await overflowOf(rest)).toBeLessThanOrEqual(0);
  const [restBox, rowBox] = await Promise.all([boxOf(rest), boxOf(row)]);
  expect(restBox.x + restBox.width).toBeLessThanOrEqual(
    rowBox.x + rowBox.width,
  );
}

test("names the first of several places and how many more on one line, and lets one place take two", async ({
  page,
}) => {
  await openInWindow(page);
  const table = page.getByRole("table", { name: "Skills" });

  await expectFirstAndMore(rowOf(table, "triage"), "+2");

  for (const [skillName, place] of [
    ["format-rules", BOT.name],
    ["unbroken-rules", ONE_WORD],
  ] as const) {
    const name = drawnIn(rowOf(table, skillName), place);
    expect(await overflowOf(name)).toBeLessThanOrEqual(0);
    const { height, lineHeight } = await name.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
    }));
    expect(Math.round(height / lineHeight)).toBe(2);
  }

  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  await expectFirstAndMore(
    rowOf(page.getByRole("table", { name: "Needs approval" }), "zeta-gate"),
    "+1",
  );
});

/** Whether the start and the end of the words drawn by `drawn` are inside the box that cuts them. */
function shownEnds(
  drawn: Locator,
): Promise<{ readonly start: boolean; readonly end: boolean }> {
  return drawn.evaluate((element) => {
    let box: Element = element;
    while (
      getComputedStyle(box).overflowX === "visible" &&
      box.parentElement !== null
    )
      box = box.parentElement;
    const clip = box.getBoundingClientRect();
    const words = element.firstChild;
    if (words === null) throw new Error("no text");
    const length = words.textContent?.length ?? 0;
    const shown = (from: number, to: number) => {
      const range = document.createRange();
      range.setStart(words, from);
      range.setEnd(words, to);
      const rect = range.getBoundingClientRect();
      return rect.left >= clip.left - 1 && rect.right <= clip.right + 1;
    };
    // "acme" and "collection", at the two ends of the name.
    return { start: shown(0, 4), end: shown(length - 10, length) };
  });
}

test("cuts a long repository name at its start, in Shared's Source and in From", async ({
  page,
}) => {
  await openInWindow(page);
  const source = rowOf(
    page.getByRole("table", { name: "Skills" }),
    "triage",
  ).getByText(REPOSITORY, { exact: true });
  expect(await shownEnds(source)).toEqual({ start: false, end: true });

  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const from = drawnIn(
    rowOf(page.getByRole("table", { name: "Needs approval" }), "zeta-gate"),
    REPOSITORY,
  );
  expect(await shownEnds(from)).toEqual({ start: false, end: true });
});

/** The opened skill of `LONG_NAME`: its name, Close and all that stands under them. */
async function openedHead(page: Page) {
  await page.getByRole("button", { name: LONG_NAME, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LONG_NAME });
  await expect(dialog).toBeVisible();
  // Its boxes move until it has grown to its size.
  await dialog.evaluate((element) =>
    Promise.all(element.getAnimations().map((run) => run.finished)),
  );
  return {
    name: dialog.getByRole("heading", { name: LONG_NAME }),
    close: dialog.getByRole("button", { name: "Close" }),
    rest: [
      dialog.getByRole("button", { name: /^Who gets it/ }),
      dialog.getByText("Imported from acme/kit", { exact: true }),
      dialog.getByText("Edited here", { exact: true }),
      dialog.getByRole("combobox", { name: "Mode" }),
      dialog.getByRole("switch", { name: LONG_NAME }),
      dialog.getByRole("button", { name: `Delete ${LONG_NAME}` }),
    ],
  };
}

test("heads an opened skill with its name and Close, and all else on one line under them", async ({
  page,
}) => {
  await openInWindow(page);
  const { name, close, rest } = await openedHead(page);

  await expectOneLine([name, close]);
  await expectAllBelow(close, rest);
  await expectOneLine(rest);
});

test("keeps an opened skill's name and Close on one line on a phone, with all else under them", async ({
  page,
}) => {
  await openOnPhone(page);
  const { name, close, rest } = await openedHead(page);

  await expectOneLine([name, close]);
  await expectAllBelow(close, rest);
});

/** The heads of the table named `label`, and its rows under them. */
function headsOf(page: Page, label: string) {
  const table = page.getByRole("table", { name: label });
  const rows = table.getByRole("row");
  return { table, heads: rows.first(), firstRow: rows.nth(1) };
}

/** The head a screen reader hears, drawn or not. */
function headNamed(heads: Locator, name: string): Locator {
  return heads.getByRole("columnheader", { name, exact: true });
}

test("heads Needs approval on a phone with Skill and When, which sort, and keeps the other names for a screen reader", async ({
  page,
}) => {
  await openOnPhone(page);
  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const { table, heads, firstRow } = headsOf(page, "Needs approval");
  const skillHead = heads.getByRole("button", { name: "Skill", exact: true });
  const when = heads.getByRole("button", { name: "When", exact: true });

  await expect(heads.getByRole("button")).toHaveText(["Skill", "When"]);
  for (const name of ["What", "From", "Who gets it"]) {
    await expect(headNamed(heads, name)).toHaveCount(1);
    await expect(heads.getByText(name, { exact: true })).toBeHidden();
  }
  await expectOneLine([skillHead, when]);
  const [tableBox, skillBox, whenBox] = await Promise.all(
    [table, skillHead, when].map(boxOf),
  );
  expect(skillBox.x - tableBox.x).toBeLessThan(tableBox.width / 4);
  expect(
    tableBox.x + tableBox.width - (whenBox.x + whenBox.width),
  ).toBeLessThanOrEqual(20);

  const names = (name: string) =>
    firstRow.getByRole("button", { name, exact: true });
  await expect(names("zeta-gate")).toBeVisible();
  await skillHead.click();
  await expect(names("alpha-notes")).toBeVisible();
  await when.click();
  await expect(names("zeta-gate")).toBeVisible();

  await skillHead.focus();
  await page.keyboard.press("Tab");
  await expect(when).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(firstRow.locator(":focus")).toHaveCount(1);
});

test("heads Shared on a phone with Skill alone, and keeps the other names for a screen reader", async ({
  page,
}) => {
  await openOnPhone(page);
  const { heads, firstRow } = headsOf(page, "Skills");

  await expect(heads.getByRole("button")).toHaveText(["Skill"]);
  for (const name of ["Who gets it", "Source", "Mode"]) {
    await expect(headNamed(heads, name)).toHaveCount(1);
    await expect(heads.getByText(name, { exact: true })).toBeHidden();
  }
  await heads.getByRole("button", { name: "Skill", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(firstRow.locator(":focus")).toHaveCount(1);
});
