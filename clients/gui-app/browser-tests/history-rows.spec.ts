import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// History's rows and date headings (`src/__tests__/browser/history-page.tsx`
// with `rows=1`): what shares a line at each width of the list, what the
// sticky headings cover, what moves on hover, focus and a change of status,
// and the size of a row's controls. jsdom can decide none of these: it has no
// layout and evaluates no container query.

const WINDOW = { width: 1280, height: 700 };
/**
 * `frame=` widths either side of where the row changes, 700 px of list. The
 * narrow one leaves a list of about 692 px.
 */
const WIDE = 1180;
const NARROW = 715;

/** The task with a branch, a pull request and three labels; pinned. */
const FIRST = "Sandbox integration strategy";
/** The task whose status `status=` sets. */
const STATUS_TASK = "Voice input delay on first press";

test.use({ viewport: WINDOW, deviceScaleFactor: 1 });

const list = (page: Page): Locator => page.locator("[data-history-scroll]");
/** What the row's widths are asked of: the list without the scroller's padding. */
const listWidth = async (page: Page): Promise<number> =>
  (await boxOf(page.getByTestId("epics-list-rows").locator(".."))).width;
const row = (page: Page, title: string): Locator =>
  page.getByTestId("epics-list-row").filter({
    has: page.getByRole("link", { name: `Open task ${title}`, exact: true }),
  });
const titleOf = (scope: Locator, title: string): Locator =>
  scope.getByText(title, { exact: true });
const repoOf = (scope: Locator): Locator =>
  scope.getByText("traycer", { exact: true });

async function open(page: Page, width: number, query: string): Promise<void> {
  await page.goto(
    `${fixture("history-page")}?rows=1&frame=${String(width)}${query}`,
  );
  await expect(row(page, FIRST)).toBeVisible();
  // The labels and the worktree's pull request arrive after the rows.
  await expect(row(page, FIRST).getByText("Infra")).toBeVisible();
  await expect(
    row(page, FIRST).getByRole("link", {
      name: /PR #412/,
      includeHidden: true,
    }),
  ).toBeAttached();
  await nextFrames(page, 2);
}

/** A length in the app's rem, as pixels. */
const rem = (page: Page, value: number): Promise<number> =>
  page.evaluate(
    (count) =>
      count * parseFloat(getComputedStyle(document.documentElement).fontSize),
    value,
  );

const middle = async (locator: Locator): Promise<number> => {
  const box = await boxOf(locator);
  return box.y + box.height / 2;
};

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

/** The rows whose content is wider than the row, by title. */
function overflowingRows(page: Page): Promise<string[]> {
  return page.getByTestId("epics-list-row").evaluateAll((rows) =>
    rows.flatMap((element) => {
      const right = element.getBoundingClientRect().right;
      const past = Array.from(element.querySelectorAll("*")).some(
        (child) =>
          child.getClientRects().length > 0 &&
          !child.classList.contains("sr-only") &&
          child.closest("[data-history-row-actions]") === null &&
          child.closest(".truncate") === null &&
          child.getBoundingClientRect().right > right + 0.5,
      );
      return past || element.scrollWidth > element.clientWidth
        ? [element.textContent]
        : [];
    }),
  );
}

test("on a wide list a row is one line and nothing overflows it", async ({
  page,
}) => {
  await open(page, WIDE, "");
  expect(await listWidth(page)).toBeGreaterThanOrEqual(700);
  const first = row(page, FIRST);
  const title = await middle(titleOf(first, FIRST));

  for (const part of [
    repoOf(first),
    first.getByText("Infra"),
    first.locator("time"),
  ]) {
    await expect(part).toBeVisible();
    expect(Math.abs((await middle(part)) - title)).toBeLessThanOrEqual(1.5);
  }
  expect((await boxOf(first)).height).toBe(await rem(page, 2.5));
  expect(await overflowingRows(page)).toEqual([]);
});

test("on a narrow list the match takes a second line and only More shows on hover", async ({
  page,
}) => {
  await open(page, NARROW, "&historyQuery=desktop-train");
  const width = await listWidth(page);
  expect(width).toBeLessThan(700);
  expect(width).toBeGreaterThan(await rem(page, 44));
  const first = row(page, FIRST);
  const match = first.getByTestId("epics-list-row-match");

  await expect(match).toHaveText("Branch release/desktop-train");
  await expect(repoOf(first)).toBeHidden();
  expect((await boxOf(first)).height).toBeGreaterThanOrEqual(
    await rem(page, 3.5),
  );
  const title = titleOf(first, FIRST);
  const label = first.getByRole("button", { name: /^Labels: / });
  const titleBox = await boxOf(title);
  const matchBox = await boxOf(match);
  for (const part of [
    first.locator("svg.lucide-layers"),
    label,
    first.locator("time"),
  ]) {
    expect(
      Math.abs((await middle(part)) - (await middle(title))),
    ).toBeLessThanOrEqual(1.5);
  }
  // Under the title, starting where it starts.
  expect(matchBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
  expect(Math.abs(matchBox.x - titleBox.x)).toBeLessThanOrEqual(0.5);

  await first.hover();
  const actions = first.getByRole("toolbar");
  const more = actions.getByRole("button", {
    name: `More actions for ${FIRST}`,
  });
  await expect(more).toBeVisible();
  await expect(actions.locator("a:visible, button:visible")).toHaveCount(1);
  for (const control of [label, more]) {
    expect(overlaps(await boxOf(match), await boxOf(control))).toBe(false);
  }
  expect(await overflowingRows(page)).toEqual([]);
});

test("while selecting on a narrow list the match still starts under the title", async ({
  page,
}) => {
  await open(page, NARROW, "&historyQuery=desktop-train");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Select tasks" }).click();
  const first = page.getByTestId("epics-list-row").filter({
    has: page.getByRole("checkbox", { name: `Select ${FIRST}`, exact: true }),
  });

  const title = await boxOf(titleOf(first, FIRST));
  const match = await boxOf(first.getByTestId("epics-list-row-match"));
  expect(Math.abs(match.x - title.x)).toBeLessThanOrEqual(0.5);
});

/**
 * Scrolls a row under its group's heading, then asks what is hit and painted
 * where the row's checkbox or icon and its label are.
 */
async function expectHeadingCovers(
  page: Page,
  target: Locator,
  probes: ReadonlyArray<Locator>,
): Promise<void> {
  const heading = page.getByTestId("history-group-week");
  const top = (await boxOf(list(page))).y;
  const from = await middle(target);
  await list(page).evaluate(
    (element, by) => {
      element.scrollTop += by;
    },
    from - (top + (await boxOf(heading)).height / 2),
  );
  await nextFrames(page, 2);
  const box = await boxOf(heading);
  expect(Math.abs(box.y - top)).toBeLessThanOrEqual(0.5);

  const y = box.y + box.height / 2;
  for (const probe of probes) {
    const under = await boxOf(probe);
    // The probe is under the heading, so what follows asks about an overlap.
    expect(under.y).toBeLessThan(box.y + box.height);
    expect(under.y + under.height).toBeGreaterThan(box.y);
    const x = under.x + under.width / 2;
    expect(
      await heading.evaluate(
        (element, point) =>
          element.contains(document.elementFromPoint(point.x, point.y)),
        { x, y },
      ),
      `what is hit at ${String(x)}`,
    ).toBe(true);
  }
  // The same pixels with the row there and with it gone: nothing of the row,
  // box, dot or label, shows through the heading.
  const covered = await heading.screenshot();
  await target.evaluate((element) => {
    element.style.visibility = "hidden";
  });
  expect((await heading.screenshot()).equals(covered)).toBe(true);
}

test("a heading sticks at the top and paints over the row under it", async ({
  page,
}) => {
  await open(page, WIDE, "");
  const target = row(page, "Billing export retry fix");

  await expectHeadingCovers(page, target, [
    target.locator("svg.lucide-layers"),
    target.getByRole("button", { name: /^Labels: / }),
  ]);
});

test("a heading paints over a row's checkbox while selecting", async ({
  page,
}) => {
  await open(page, WIDE, "");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Select tasks" }).click();
  // While selecting, a row is a checkbox and has no link.
  const target = page.getByTestId("epics-list-row").filter({
    has: page.getByRole("checkbox", {
      name: "Select Billing export retry fix",
      exact: true,
    }),
  });

  await expectHeadingCovers(page, target, [
    target.locator("span[aria-hidden]").first(),
    target.getByText("Infra"),
  ]);
});

test("hover and keyboard focus show the actions where the repository was, without moving the title", async ({
  page,
}) => {
  await open(page, WIDE, "");
  const first = row(page, FIRST);
  const actions = first.getByRole("button", { name: `Delete ${FIRST}` });
  const atRest = await boxOf(titleOf(first, FIRST));
  await expect(repoOf(first)).toBeVisible();

  const expectShown = async (): Promise<void> => {
    await expect(actions).toBeVisible();
    await expect(repoOf(first)).toBeHidden();
    const shown = await boxOf(titleOf(first, FIRST));
    expect([shown.x, shown.width]).toEqual([atRest.x, atRest.width]);
  };

  await first.hover();
  await expectShown();
  await page.mouse.move(0, 0);
  await expect(repoOf(first)).toBeVisible();

  // Into the list by key, from the search box.
  await page.getByRole("searchbox").focus();
  await page.keyboard.press("ArrowDown");
  await expect(first.getByRole("link", { name: /^Open task / })).toBeFocused();
  await expectShown();
});

test("pinning from the keyboard keeps its place, under the fold too", async ({
  page,
}) => {
  await open(page, WIDE, "");
  // Two are pinned already and three are shown, so the second goes under.
  for (const title of [
    "Billing export retry fix",
    "Release train for the desktop app",
  ]) {
    const task = row(page, title);
    await task.getByRole("link", { name: /^Open task / }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      task.getByRole("button", { name: `Pin ${title} to top` }),
    ).toBeFocused();
    await page.keyboard.press("Enter");

    const unpin = task.getByRole("button", { name: `Unpin ${title} from top` });
    // Enabled again once the pin is saved.
    await expect(unpin).toBeEnabled();
    await expect(unpin).toBeFocused();
    await expect(task).toBeInViewport();
  }
});

test("a task going idle, working and needing you moves neither its icon nor its title", async ({
  page,
}) => {
  const places: unknown[] = [];
  for (const status of ["idle", "working", "needs-you"]) {
    await open(page, WIDE, `&status=${status}`);
    const task = row(page, STATUS_TASK);
    if (status === "working") {
      await expect(
        task.getByRole("status", { name: "Task activity in progress" }),
      ).toBeVisible();
    }
    if (status === "needs-you") {
      await expect(task.getByText("Needs you")).toBeVisible();
    }
    places.push({
      icon: await boxOf(task.locator("svg.lucide-layers")),
      title: (await boxOf(titleOf(task, STATUS_TASK))).x,
      row: (await boxOf(task)).height,
    });
  }

  expect(places[1]).toEqual(places[0]);
  expect(places[2]).toEqual(places[0]);
});

test("arrowing to a row hidden under a heading scrolls it clear", async ({
  page,
}) => {
  await open(page, WIDE, "");
  const hidden = row(page, "Billing export retry fix");
  const next = row(page, "Release train for the desktop app");
  const heading = page.getByTestId("history-group-week");
  await next.getByRole("link", { name: /^Open task / }).focus();
  const top = (await boxOf(list(page))).y;
  const from = (await boxOf(hidden)).y;
  await list(page).evaluate((element, by) => {
    element.scrollTop += by;
  }, from - top);
  await nextFrames(page, 2);
  const under = await boxOf(heading);
  expect((await boxOf(hidden)).y).toBeLessThan(under.y + under.height);

  await page.keyboard.press("ArrowUp");

  await expect(hidden.getByRole("link", { name: /^Open task / })).toBeFocused();
  await nextFrames(page, 2);
  const stuck = await boxOf(heading);
  expect((await boxOf(hidden)).y).toBeGreaterThanOrEqual(
    stuck.y + stuck.height - 0.5,
  );
});

test("every control in a row is at least 24 px each way", async ({ page }) => {
  await open(page, WIDE, "");
  const first = row(page, FIRST);
  await first.hover();
  const controls = first.locator("a:visible, button:visible");
  await expect(
    first.getByRole("button", { name: `More actions for ${FIRST}` }),
  ).toBeVisible();

  const small = await controls.evaluateAll((elements) =>
    elements.flatMap((element) => {
      const { width, height } = element.getBoundingClientRect();
      return width >= 24 && height >= 24
        ? []
        : [
            `${element.getAttribute("aria-label") ?? element.textContent}: ${String(width)} x ${String(height)}`,
          ];
    }),
  );

  // The row's link, the pull request, Pin, Labels, Delete, More and the label.
  expect(await controls.count()).toBeGreaterThanOrEqual(7);
  expect(small).toEqual([]);
});
