import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import {
  boxOf,
  fixture,
  nextFrames,
  settledLayer,
  waitForFiniteAnimations,
} from "./support/fixtures.ts";

const SETTINGS = { name: "Release helper settings" };
const BOT_ID = "bot-row-idle";

const WIDE = { name: "wide", width: 1280, height: 800, touch: false };
const PHONE = { name: "phone", width: 390, height: 844, touch: true };
type Size = typeof WIDE;

type CountRequest = {
  readonly want: string;
  readonly scopeKeys: ReadonlyArray<string>;
};

async function openTriggers(
  page: Page,
  size: Size,
  query: string,
): Promise<Locator> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&theme=dark&settings-triggers=${query}`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`)
    .click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const dialog = page.getByRole("dialog", SETTINGS);
  await dialog.getByRole("tab", { name: "Triggers" }).click();
  await expect(
    dialog.getByRole("button", { name: "Add by hand" }),
  ).toBeVisible();
  if (size.touch) {
    // Touch goes on only now: it hides the row menu the steps above press.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await expect
      .poll(() =>
        page.evaluate(() => window.matchMedia("(pointer: coarse)").matches),
      )
      .toBe(true);
  }
  await waitForFiniteAnimations(page);
  return dialog;
}

async function openNewForm(
  page: Page,
  size: Size,
  query: string,
): Promise<Locator> {
  const dialog = await openTriggers(page, size, query);
  await dialog.getByRole("button", { name: "Add by hand" }).click();
  await dialog.getByRole("button", { name: "Sentry", exact: true }).click();
  const form = dialog.getByRole("group", { name: "New Sentry trigger" });
  await expect(form).toBeVisible();
  await expect(form.getByText("Acme", { exact: true })).toBeVisible();
  return form;
}

async function setTheme(page: Page, theme: "dark" | "light"): Promise<void> {
  await page.evaluate(`(async () => {
    const { useSettingsStore } = await import("/src/stores/settings/settings-store.ts");
    useSettingsStore.getState().setTheme("${theme}");
  })()`);
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.documentElement.classList.contains("dark") ? "dark" : "light",
      ),
    )
    .toBe(theme);
}

/** The board's picture in both themes, on the page as it stands. */
async function shoot(
  page: Page,
  testInfo: TestInfo,
  board: string,
): Promise<void> {
  for (const theme of ["dark", "light"] as const) {
    await setTheme(page, theme);
    await nextFrames(page, 3);
    await page.screenshot({
      path: testInfo.outputPath(`${board}-${theme}.png`),
      animations: "disabled",
    });
  }
  await setTheme(page, "dark");
}

/** Nothing in `surface` sticks out of it, scrolls sideways or leaves the window. */
async function expectInside(surface: Locator): Promise<void> {
  const faults = await surface.evaluate((root) => {
    const outer = root.getBoundingClientRect();
    const found: string[] = [];
    if (outer.left < -0.5 || outer.right > window.innerWidth + 0.5)
      found.push(`surface ${outer.left}..${outer.right} leaves the window`);
    for (const node of [root, ...root.querySelectorAll("*")]) {
      const box = node.getBoundingClientRect();
      if (box.width <= 1) continue;
      const name = `${node.tagName}.${String(node.getAttribute("class"))}`;
      if (box.left < outer.left - 0.5 || box.right > outer.right + 0.5)
        found.push(`${name} ${box.left}..${box.right} past the surface`);
      const { overflowX, overflowY } = getComputedStyle(node);
      if (
        [overflowX, overflowY].some((v) => v === "auto" || v === "scroll") &&
        node.scrollWidth > node.clientWidth
      )
        found.push(`${name} scrolls sideways`);
    }
    return found;
  });
  expect(faults).toEqual([]);
}

/** Every one of `targets` is a finger's height. */
async function expectTouchHeights(targets: Locator): Promise<void> {
  const short = await targets.evaluateAll((nodes) =>
    nodes
      .filter((node) => node.getBoundingClientRect().height < 43.5)
      .map(
        (node) =>
          `${node.textContent || node.getAttribute("aria-label")}: ${node.getBoundingClientRect().height}`,
      ),
  );
  expect(await targets.count()).toBeGreaterThan(0);
  expect(short).toEqual([]);
}

/** A phone's Cancel and Save: one row, equally wide, both on screen. */
async function expectShareTheRow(form: Locator): Promise<void> {
  const cancel = form.getByRole("button", { name: "Cancel" });
  const save = form.getByRole("button", { name: "Save" });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  const [left, right] = await Promise.all([boxOf(cancel), boxOf(save)]);
  expect(Math.abs(left.width - right.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(1);
  await expectInside(form);
}

/** None of `texts` is cut short by its box. */
async function expectWhole(texts: Locator): Promise<void> {
  const cut = await texts.evaluateAll((nodes) =>
    nodes
      .filter((node) => node.scrollWidth > node.clientWidth)
      .map((node) => `${node.textContent}: ${node.clientWidth} wide`),
  );
  expect(await texts.count()).toBeGreaterThan(0);
  expect(cut).toEqual([]);
}

/** In each row the number stands clear of the label, and all end on one line. */
async function expectNumberColumn(
  rows: Locator,
  number: string,
): Promise<void> {
  const measured = await rows.evaluateAll(
    (nodes, selector) =>
      nodes.map((row) => {
        const value = row.querySelector(selector);
        const label = value?.previousElementSibling;
        if (value === null || label === null || label === undefined)
          return null;
        return {
          clear:
            label.getBoundingClientRect().right <=
            value.getBoundingClientRect().left,
          end: value.getBoundingClientRect().right,
        };
      }),
    number,
  );
  const numbered = measured.filter((row) => row !== null);
  expect(numbered.length).toBeGreaterThan(1);
  expect(numbered.filter((row) => !row.clear)).toEqual([]);
  const ends = numbered.map((row) => row.end);
  expect(Math.max(...ends) - Math.min(...ends)).toBeLessThanOrEqual(0.5);
}

const PLACE_NUMBER = '[data-slot="command-shortcut"]';
const LEVEL_NUMBER = ".tabular-nums";

function placeControl(form: Locator): Locator {
  return form.getByTestId("bot-trigger-scope-sentry");
}

function placeList(page: Page): Locator {
  return page.getByRole("dialog", { name: "Choose a project" });
}

async function openPlaces(page: Page, form: Locator): Promise<Locator> {
  await placeControl(form).click();
  return settledLayer(page, placeList(page));
}

async function expectAsWideAsItsControl(
  form: Locator,
  list: Locator,
): Promise<void> {
  const control = await boxOf(placeControl(form));
  const box = await boxOf(list);
  expect(Math.abs(box.width - control.width)).toBeLessThanOrEqual(1);
  await expectInside(list);
}

function event(form: Locator, name: string): Locator {
  return form.getByRole("checkbox", { name });
}

/** The closed control of a list under its event, by what it is called. */
function filter(form: Locator, name: "Level" | "Rule"): Locator {
  return form.getByRole("button", { name: new RegExp(`^${name}: `) });
}

/** The event rows, which are what a finger presses to tick one. */
function eventRows(form: Locator): Locator {
  return form.locator("label:has([role=checkbox])");
}

async function answerProjects(
  page: Page,
  outcome: "listed" | "failed" | null,
): Promise<void> {
  await page.evaluate((next) => {
    (
      window as Window & {
        __botRowProbe?: {
          answerProjects: (outcome: "listed" | "failed" | null) => void;
        };
      }
    ).__botRowProbe?.answerProjects(next);
  }, outcome);
}

async function chooseRuleFirst(
  page: Page,
  form: Locator,
  filterName: "Rule",
): Promise<Locator> {
  await event(form, "Alert triggered").click();
  await filter(form, filterName).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Refresh" })).toBeVisible();
  await waitForFiniteAnimations(page);
  return menu;
}

for (const size of [WIDE, PHONE]) {
  const prefix = size.touch ? "phone-trigger" : "trigger";
  test.describe(`trigger form, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("new form, its projects and its levels", async ({ page }, info) => {
      const form = await openNewForm(page, size, "normal");
      await expect(form.getByText("212 last week")).toBeVisible();
      await shoot(page, info, size.touch ? "phone-trigger" : "trigger-new");
      await expectInside(form);
      if (size.touch) {
        await expectTouchHeights(eventRows(form));
        await expectTouchHeights(placeControl(form));
        await expectTouchHeights(filter(form, "Level"));
        await expectTouchHeights(
          form.getByRole("button", { name: /^(Cancel|Save)$/ }),
        );
        await expectShareTheRow(form);
      }

      const list = await openPlaces(page, form);
      await expect(list.getByRole("option")).toHaveCount(5);
      await expect(list.getByText("23 last week")).toBeVisible();
      await shoot(page, info, `${prefix}-projects`);
      await expectAsWideAsItsControl(form, list);
      await expectNumberColumn(list.getByRole("option"), PLACE_NUMBER);
      if (size.touch) {
        await expectTouchHeights(list.getByRole("option"));
      }
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);

      await filter(form, "Level").click();
      const levels = await settledLayer(page, page.getByRole("menu"));
      await expect(levels.getByText("27")).toBeVisible();
      await shoot(page, info, `${prefix}-level`);
      await expectInside(levels);
      await expectNumberColumn(
        levels.getByRole("menuitemcheckbox"),
        LEVEL_NUMBER,
      );
      if (size.touch)
        await expectTouchHeights(levels.getByRole("menuitemcheckbox"));
      for (const level of ["Warning", "Info", "Debug"])
        await levels
          .getByRole("menuitemcheckbox", { name: new RegExp(`^${level}`) })
          .click();
      await page.keyboard.press("Escape");
      await expect(levels).toHaveCount(0);
      await expect(form.getByText("67 last week")).toBeVisible();
      await shoot(page, info, `${prefix}-ready`);
      await expectInside(form);
    });

    test("rules: the list, any rule and one rule", async ({ page }, info) => {
      const form = await openNewForm(page, size, "normal");
      await event(form, "Issue created").click();
      const menu = await chooseRuleFirst(page, form, "Rule");
      await shoot(page, info, `${prefix}-alert`);
      await expectInside(menu);
      // The link to fix a rule shares the name's line, or drops below it
      // where the menu is too narrow for both.
      const unsent = menu.getByRole("menuitem", { name: /^Payment failures/ });
      const [name, link] = await Promise.all([
        boxOf(unsent.getByText("Payment failures", { exact: true })),
        boxOf(unsent.getByText("Add Traycer in Sentry")),
      ]);
      if (size.touch)
        expect(link.y).toBeGreaterThanOrEqual(name.y + name.height);
      else expect(link.y).toBeLessThan(name.y + name.height);
      if (size.touch) {
        await expectTouchHeights(menu.getByRole("menuitemcheckbox"));
        await expectTouchHeights(menu.getByRole("menuitem"));
      }
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(filter(form, "Rule")).toHaveText("Any rule · 1 of 3");
      await shoot(page, info, `${prefix}-alert-any`);

      await filter(form, "Rule").click();
      await menu
        .getByRole("menuitemcheckbox", { name: "Checkout error spike" })
        .click();
      await page.keyboard.press("Escape");
      await expect(filter(form, "Rule")).toHaveText("Checkout error spike");
      await shoot(page, info, `${prefix}-alert-set`);
      await expectInside(form);
      if (size.touch) await expectTouchHeights(filter(form, "Rule"));
    });

    test("alerts of one name show their project", async ({ page }, info) => {
      const form = await openNewForm(page, size, "rules-same-name");
      const menu = await chooseRuleFirst(page, form, "Rule");
      const name = "Send a notification for high priority issues";
      const rows = menu.locator('[role^="menuitem"]');
      const twins = rows.filter({ hasText: name });
      await expect(twins).toHaveCount(2);
      await expect(twins.filter({ hasText: "backend" })).toHaveCount(1);
      const unsent = twins.filter({ hasText: "web-checkout-frontend" });
      await expect(unsent).toContainText("Add Traycer in Sentry");
      // A name no other alert has stands alone.
      await expect(rows.filter({ hasText: "Checkout error spike" })).toHaveText(
        "Checkout error spike",
      );
      await shoot(page, info, `${prefix}-alert-same-name`);
      await expectInside(menu);
      const note = unsent.getByText(
        "web-checkout-frontend · Not sent to Traycer",
        { exact: true },
      );
      const [line, link] = await Promise.all([
        boxOf(note),
        boxOf(unsent.getByText("Add Traycer in Sentry")),
      ]);
      expect(
        line.x + line.width <= link.x || line.y + line.height <= link.y,
      ).toBe(true);
      await expectWhole(menu.getByText("backend", { exact: true }));
      await expectWhole(note);
      // A phone's menu is too narrow for a rule name this long.
      if (!size.touch) await expectWhole(menu.getByText(name, { exact: true }));
      if (size.touch) await expectTouchHeights(twins);
    });

    test("no rule sends to Traycer", async ({ page }, info) => {
      const form = await openNewForm(page, size, "rules-unsent");
      await event(form, "Issue created").click();
      await event(form, "Alert triggered").click();
      await expect(
        form.getByRole("button", { name: "Add Traycer in Sentry" }),
      ).toBeVisible();
      await shoot(page, info, `${prefix}-alert-none`);
      await expectInside(form);
      if (size.touch)
        await expectTouchHeights(
          form.getByRole("button", { name: "Add Traycer in Sentry" }),
        );
    });

    for (const [scene, board, line] of [
      ["rules-loading", "alert-loading", "Loading rules"],
      ["rules-failed", "alert-failed", "Couldn't load rules"],
    ] as const) {
      test(line, async ({ page }, info) => {
        const form = await openNewForm(page, size, scene);
        await event(form, "Issue created").click();
        const menu = await chooseRuleFirst(page, form, "Rule");
        await menu.getByRole("menuitem", { name: "Refresh" }).click();
        await expect(menu.getByText(line)).toBeVisible();
        await shoot(page, info, `${prefix}-${board}`);
        await expectInside(menu);
      });
    }

    for (const [scene, board, line] of [
      ["projects-loading", "loading", "Loading projects"],
      ["projects-failed", "load-failed", "Couldn't load projects"],
    ] as const) {
      test(line, async ({ page }, info) => {
        const form = await openNewForm(page, size, scene);
        const list = await openPlaces(page, form);
        await expect(list.getByText(line)).toBeVisible();
        await shoot(page, info, `${prefix}-${board}`);
        await expectAsWideAsItsControl(form, list);
        if (size.touch && scene === "projects-failed")
          await expectTouchHeights(
            list.getByRole("button", { name: "Try again" }),
          );
      });
    }

    test("projects still being counted", async ({ page }, info) => {
      const form = await openNewForm(page, size, "counting");
      const list = await openPlaces(page, form);
      const row = (name: RegExp): Locator => list.getByRole("option", { name });
      await expect(row(/^All projects/)).toContainText("212 last week");
      await expect(row(/^api/)).toContainText("96 last week");
      await expect(row(/^payments/)).toHaveText("payments");
      await shoot(page, info, `${prefix}-projects-counting`);
      await expectAsWideAsItsControl(form, list);
      await expectNumberColumn(list.getByRole("option"), PLACE_NUMBER);
    });

    test("a save that fails", async ({ page }, info) => {
      const form = await openNewForm(page, size, "save-failed");
      await form.getByRole("button", { name: "Save" }).click();
      await expect(form.getByText("Couldn't save")).toBeVisible();
      await shoot(page, info, `${prefix}-save-failed`);
      await expectInside(form);
      if (size.touch) {
        await expectShareTheRow(form);
        const line = await boxOf(form.getByRole("alert"));
        const save = await boxOf(form.getByRole("button", { name: "Save" }));
        expect(line.y + line.height).toBeLessThanOrEqual(save.y);
      }
    });

    test("a stored trigger to edit", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "stored");
      const edit = dialog.getByRole("button", {
        name: /^Edit Sentry, All projects/,
      });
      await expect(edit).toBeVisible();
      await shoot(page, info, `${prefix}-list`);
      await edit.click();
      const form = dialog.getByRole("group", { name: "Edit Sentry trigger" });
      await expect(form.getByText("212 last week")).toBeVisible();
      await shoot(page, info, `${prefix}-edit`);
      await expectInside(form);
      if (size.touch)
        await expectTouchHeights(
          form.getByRole("button", { name: /^(Remove|Cancel|Save)$/ }),
        );
      const list = await openPlaces(page, form);
      await shoot(page, info, `${prefix}-edit-projects`);
      await expect(list.getByRole("option", { name: /^api/ })).toBeVisible();
    });

    test("names of 120 characters stay in their boxes", async ({ page }) => {
      const form = await openNewForm(
        page,
        size,
        "normal&settings-triggers-long",
      );
      const list = await openPlaces(page, form);
      await expectAsWideAsItsControl(form, list);
      await expectNumberColumn(list.getByRole("option"), PLACE_NUMBER);
      await list.getByRole("option", { name: /^payments-recon/ }).click();
      await expect(placeControl(form)).toContainText("payments-recon");
      await expectInside(form);

      const menu = await chooseRuleFirst(page, form, "Rule");
      await expectInside(menu);
      await menu
        .getByRole("menuitemcheckbox", { name: /^payments-recon/ })
        .click();
      await page.keyboard.press("Escape");
      await expect(filter(form, "Rule")).toContainText("payments-recon");
      await expectInside(form);
    });
  });
}

test.describe("trigger form, a list of 60 projects", () => {
  test.use({ viewport: { width: WIDE.width, height: WIDE.height } });

  /** A search that matches nothing reads every page and asks for no number. */
  async function readEveryPage(list: Locator): Promise<void> {
    const search = list.getByRole("combobox");
    await search.fill("no such project");
    await expect(list.getByText("No matches")).toBeVisible();
    await search.fill("");
    await expect(list.getByRole("option")).toHaveCount(61);
  }

  test("opens on the chosen project near the end, with its number", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "many-projects");
    let list = await openPlaces(page, form);
    await readEveryPage(list);
    await list.getByRole("option", { name: /^service-57/ }).click();
    await expect(list).toHaveCount(0);

    list = await openPlaces(page, form);
    const chosen = list.getByRole("option", { name: /^service-57/ });
    await expect(chosen).toBeInViewport({ ratio: 1 });
    await expect(chosen).toContainText("57 last week");
  });

  test("asks for numbers only for the rows a scroll rests on", async ({
    page,
  }) => {
    await page.clock.install();
    const form = await openNewForm(page, WIDE, "many-projects");
    const list = await openPlaces(page, form);
    await readEveryPage(list);
    await expect(list.getByText("9 last week")).toBeVisible();
    const requests = (): Promise<ReadonlyArray<CountRequest>> =>
      page.evaluate(
        () =>
          (
            window as Window & {
              __botRowProbe?: {
                countRequests: () => ReadonlyArray<CountRequest>;
              };
            }
          ).__botRowProbe?.countRequests() ?? [],
      );
    const before = (await requests()).length;
    // The page's clock stands still but for the steps below, each shorter than
    // the rest a scroll needs.
    await page.clock.pauseAt(Date.now() + 60_000);
    const pane = list.getByRole("listbox");
    for (const share of [0.2, 0.4, 0.6]) {
      await pane.evaluate(
        (node, at) =>
          new Promise<void>((resolve) => {
            node.addEventListener("scroll", () => resolve(), { once: true });
            node.scrollTop = node.scrollHeight * at;
          }),
        share,
      );
      await page.clock.runFor(60);
    }
    await page.clock.runFor(1_000);

    // One request for each place, for the ten rows from where it stopped.
    await expect.poll(async () => (await requests()).length).toBe(before + 10);
    const sent = (await requests()).slice(before);
    expect(sent.map(({ scopeKeys }) => scopeKeys.length)).toEqual(
      Array.from({ length: 10 }, () => 1),
    );
    const asked = sent.map(({ scopeKeys }) =>
      Number(scopeKeys[0].split(":")[1]),
    );
    // Row 36 of 61 is where the scroll stopped.
    expect(Math.min(...asked)).toBeGreaterThanOrEqual(36);
    expect(Math.max(...asked)).toBeLessThanOrEqual(47);
  });
});

test.describe("trigger form, by keyboard", () => {
  test.use({ viewport: { width: WIDE.width, height: WIDE.height } });

  test("Tab goes from the place to Save in the order drawn", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "normal");
    await event(form, "Alert triggered").click();
    await expect(filter(form, "Rule")).toHaveText("Any rule · 1 of 3");
    await placeControl(form).focus();
    const stops = [
      placeControl(form),
      event(form, "Issue created"),
      filter(form, "Level"),
      event(form, "Issue regressed"),
      event(form, "Issue resolved"),
      event(form, "Issue assigned"),
      event(form, "Alert triggered"),
      filter(form, "Rule"),
      form.getByRole("button", { name: "Cancel" }),
      form.getByRole("button", { name: "Save" }),
    ];
    for (const stop of stops) {
      await expect(stop).toBeFocused();
      await page.keyboard.press("Tab");
    }
  });

  test("a list of projects that is read late keeps the keyboard", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "projects-held");
    await placeControl(form).focus();
    await page.keyboard.press("Enter");
    const list = placeList(page);
    await expect(list.getByText("Loading projects")).toBeVisible();
    await answerProjects(page, "failed");
    const again = list.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();

    // A retry that fails too: the arrows still move, and Tab finds the button.
    await answerProjects(page, null);
    await again.focus();
    await page.keyboard.press("Enter");
    await expect(again).toHaveCount(0);
    await expect(list.getByRole("listbox")).toBeFocused();
    await answerProjects(page, "failed");
    await expect(again).toBeVisible();
    await expect(list.getByRole("listbox")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(again).toBeFocused();

    // One that succeeds: the search field takes what is typed.
    await answerProjects(page, "listed");
    await page.keyboard.press("Enter");
    await expect(list.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(placeControl(form)).toBeFocused();
  });

  test("the search field takes the keyboard when the projects arrive", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "projects-held");
    await placeControl(form).focus();
    await page.keyboard.press("Enter");
    const list = placeList(page);
    await expect(list.getByText("Loading projects")).toBeVisible();

    await answerProjects(page, "listed");
    await expect(list.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("web");
    await expect(list.getByRole("combobox")).toHaveValue("web");
  });

  test("Escape in an open list closes the list and not the window", async ({
    page,
  }) => {
    const form = await openNewForm(page, WIDE, "normal");
    const dialog = page.getByRole("dialog", SETTINGS);
    for (const [control, list] of [
      [placeControl(form), placeList(page)],
      [filter(form, "Level"), page.getByRole("menu")],
    ]) {
      await control.focus();
      await page.keyboard.press("Enter");
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
      await expect(control).toBeFocused();
      await expect(dialog).toBeVisible();
    }
  });
});

function services(form: Locator): Locator {
  return form.getByTestId("bot-trigger-scope-pagerduty");
}

async function openPagerDuty(
  page: Page,
  size: Size,
  scene: string,
): Promise<Locator> {
  const dialog = await openTriggers(page, size, scene);
  await dialog.getByRole("button", { name: /^Edit / }).click();
  const form = dialog.getByRole("group", { name: "Edit PagerDuty trigger" });
  await expect(form.getByText(/^acme/)).toBeVisible();
  return form;
}

/** The last field is there to press, with Save in view under it. */
async function expectAboveFoot(form: Locator, name: string): Promise<void> {
  const field = form.getByRole("checkbox", { name });
  const save = form.getByRole("button", { name: "Save" });
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  const [above, below] = await Promise.all([
    field.boundingBox(),
    save.boundingBox(),
  ]);
  expect((above?.y ?? 0) + (above?.height ?? 0)).toBeLessThan(below?.y ?? 0);
}

test("a low window keeps Save in view, and a field moved to above it", async ({
  page,
}) => {
  await page.setViewportSize({ width: WIDE.width, height: 460 });
  const form = await openPagerDuty(page, WIDE, "pagerduty-stored");
  await expect(form.getByRole("button", { name: "Save" })).toBeInViewport({
    ratio: 1,
  });
  await form.getByRole("checkbox", { name: "Incident triggered" }).focus();
  for (let press = 0; press < 12; press += 1) await page.keyboard.press("Tab");
  await expect(
    form.getByRole("checkbox", { name: "No priority" }),
  ).toBeFocused();
  await expectAboveFoot(form, "No priority");
});

/** Cancel and Save are whole inside the window, with nothing scrolled to them. */
async function expectFootUnscrolled(form: Locator): Promise<void> {
  const dialog = form.page().getByRole("dialog", SETTINGS);
  const scrolled = await dialog.evaluate((root) =>
    [root, ...root.querySelectorAll("*")].some((node) => node.scrollTop > 0),
  );
  expect(scrolled).toBe(false);
  const outer = await boxOf(dialog);
  for (const name of ["Cancel", "Save"]) {
    const button = form.getByRole("button", { name });
    await expect(button).toBeInViewport({ ratio: 1 });
    const box = await boxOf(button);
    expect(box.y + box.height).toBeLessThan(outer.y + outer.height);
  }
}

const SMALL = { name: "small", width: 1024, height: 640, touch: false };

for (const size of [WIDE, SMALL, PHONE])
  test.describe(`Cancel and Save without scrolling, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("under every event of GitHub", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "github-events");
      await dialog.getByRole("button", { name: "Add by hand" }).click();
      await dialog.getByRole("button", { name: "GitHub" }).click();
      const form = dialog.getByRole("group", { name: /^New GitHub / });
      // Only a saved trigger can still list the retired check-suite event.
      await expect(form.getByRole("checkbox")).toHaveCount(10);
      await shoot(page, info, `foot-github-${size.name}`);
      await expectFootUnscrolled(form);
    });

    test("under a long count, a hidden filter and a failed save", async ({
      page,
    }, info) => {
      const form = await openPagerDuty(page, size, "pagerduty-longest");
      const week = form.getByText(
        "Last 7 days: 2,000 or more incidents, 1,000 or more high",
      );
      await expect(week).toBeVisible();
      const lines = await week.evaluate(
        (node) =>
          node.getBoundingClientRect().height /
          Number.parseFloat(getComputedStyle(node).lineHeight),
      );
      // The window holds the longest count on one line, a phone doesn't.
      expect(lines > 1.5).toBe(size.touch);
      await expect(form.getByText("A priority filter is on")).toBeVisible();
      await event(form, "Incident reopened").click();
      await form.getByRole("button", { name: "Save" }).click();
      await expect(form.getByText("Couldn't save")).toBeVisible();
      await shoot(page, info, `foot-pagerduty-${size.name}`);
      await expectFootUnscrolled(form);
      // The foot stands in view by itself, so the fields have to clear it too.
      await expect(form.getByText("A priority filter is on")).toBeInViewport({
        ratio: 1,
      });
    });
  });

for (const size of [WIDE, PHONE]) {
  const prefix = size.touch ? "phone-pagerduty" : "pagerduty";
  test.describe(`PagerDuty trigger form, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("the form, its services and its filters", async ({ page }, info) => {
      const form = await openPagerDuty(page, size, "pagerduty-stored");
      const week = form.getByText("Last 7 days: 31 incidents, 4 high");
      await expect(week).toBeVisible();
      await expect(form.getByRole("checkbox", { name: "P5" })).toBeChecked();
      await shoot(page, info, `${prefix}-form`);
      await expectInside(form);
      await expectWhole(week);
      await expectAboveFoot(form, "No priority");
      if (size.touch) {
        await expectTouchHeights(eventRows(form));
        await expectTouchHeights(services(form));
        await expectShareTheRow(form);
      }

      await services(form).click();
      const list = page.getByRole("dialog", { name: "Choose a service" });
      await expect(list.getByRole("option")).toHaveCount(5);
      for (const name of ["checkout-api", "payments"])
        await list.getByRole("option", { name }).click();
      await expect(
        form.getByText("Last 7 days: 9 incidents, 3 high"),
      ).toBeVisible();
      await shoot(page, info, `${prefix}-services`);
      await expectInside(list);
      const [control, box] = await Promise.all([
        boxOf(services(form)),
        boxOf(list),
      ]);
      expect(Math.abs(box.width - control.width)).toBeLessThanOrEqual(1);
      if (size.touch) await expectTouchHeights(list.getByRole("option"));

      await list.getByRole("combobox").fill("billing");
      await expect(list.getByText("No services match “billing”")).toBeVisible();
      await shoot(page, info, `${prefix}-search-none`);
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
      await expect(services(form)).toBeFocused();
      await expect(services(form)).toHaveText("checkout-api, payments");
    });

    test("Add makes the trigger at once", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "pagerduty");
      await dialog.getByRole("button", { name: "Add by hand" }).click();
      const pagerDuty = dialog.getByRole("button", { name: /^PagerDuty/u });
      await expect(pagerDuty).toBeVisible();
      await shoot(page, info, `${prefix}-add`);
      if (size.touch) await expectTouchHeights(pagerDuty);
      await pagerDuty.click();
      const picker = dialog.getByRole("listbox");
      await expect(dialog.getByText("Which service?")).toBeVisible();
      await expect(picker.getByRole("option").last()).toHaveText(
        "All services",
      );
      const checkout = picker.getByRole("option", { name: "checkout-api" });
      await shoot(page, info, `${prefix}-which-service`);
      if (size.touch) await expectTouchHeights(picker.getByRole("option"));
      await checkout.click();
      const row = dialog
        .getByRole("list", { name: "Event triggers" })
        .getByRole("listitem");
      await expect(row).toContainText("checkout-api");
      await expect(row.getByText("High and low urgency")).toBeVisible();
      if (!size.touch)
        await expect(
          dialog.getByRole("button", { name: "Add by hand" }),
        ).toBeFocused();
      await shoot(page, info, `${prefix}-added`);
      await expectInside(row);
    });

    test("the list stays while Add is saved", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "pagerduty-adding");
      await dialog.getByRole("button", { name: "Add by hand" }).click();
      await dialog.getByRole("button", { name: /^PagerDuty/u }).click();
      const checkout = dialog.getByRole("option", { name: "checkout-api" });
      await shoot(page, info, `${prefix}-which-service-pending`);
      await checkout.click();
      await expect(dialog.getByTestId("bot-trigger-adding")).toBeVisible();
      await expect(dialog.getByRole("option").first()).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(dialog.getByRole("option").last()).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await shoot(page, info, `${prefix}-adding`);
      await expectInside(dialog.getByRole("listbox"));
    });

    for (const [scene, line] of [
      ["high", "High urgency"],
      ["priorities", "High and low urgency · P1 and P2"],
    ])
      test(`a row says its filters: ${scene}`, async ({ page }, info) => {
        const dialog = await openTriggers(page, size, `pagerduty-${scene}`);
        const text = dialog.getByText(line, { exact: true });
        await expect(text).toBeVisible();
        await shoot(page, info, `${prefix}-row-${scene}`);
        await expectWhole(text);
      });

    test("a row says where answers go and when an incident last came", async ({
      page,
    }, info) => {
      const dialog = await openTriggers(page, size, "pagerduty-incident");
      const row = dialog
        .getByRole("list", { name: "Event triggers" })
        .getByRole("listitem");
      const last = row.getByRole("button", { name: /^Last incident /u });
      await expect(last).toBeVisible();
      await expect(
        row.getByText("Answers: a note on the incident"),
      ).toBeVisible();
      await expect(row.getByText(/By hand/u)).toHaveCount(0);
      await expect(
        row.getByRole("button", { name: "Try an incident" }),
      ).toHaveCount(0);
      await shoot(page, info, `${prefix}-row-incident`);
      await expectInside(row);
      await last.click();
      await expect(
        page.getByRole("dialog", {
          name: size.touch
            ? "Incident triage"
            : "What Incident triage received",
          exact: true,
        }),
      ).toBeVisible();
    });

    test("a row offers an incident to try before the first", async ({
      page,
    }, info) => {
      if (size.touch) await page.setViewportSize({ width: 320, height: 640 });
      const dialog = await openTriggers(page, size, "pagerduty-high");
      const row = dialog
        .getByRole("list", { name: "Event triggers" })
        .getByRole("listitem");
      const offer = row.getByRole("button", { name: "Try an incident" });
      const line = row.getByText(
        /^No incidents yet · PagerDuty test arrived .*1?[13]:58/u,
      );
      await expect(offer).toBeVisible();
      await expect(line).toBeVisible();
      await shoot(page, info, `${prefix}-row-none-yet`);
      const [button, words, toggle, bin, card] = await Promise.all([
        boxOf(offer),
        boxOf(line),
        boxOf(row.getByRole("switch")),
        boxOf(row.getByRole("button", { name: /^Remove /u })),
        boxOf(row),
      ]);
      expect(button.x + button.width).toBeLessThanOrEqual(toggle.x);
      if (size.touch) {
        expect(button.y).toBeGreaterThanOrEqual(words.y + words.height);
        const free = card.x + card.width - (bin.x + bin.width);
        expect(button.x - card.x).toBeGreaterThanOrEqual(free);
      } else expect(button.x).toBeGreaterThanOrEqual(words.x + words.width);
      await expectInside(row);
      await expectWhole(offer);
      if (size.touch) await expectTouchHeights(offer);
      await offer.click();
      await expect(dialog).toHaveCount(0);
    });

    for (const { name, scene, board } of [
      { name: "Notes worker", scene: "", board: "worker" },
      {
        name: "Payments and billing alerts, first look",
        scene: "&settings-listening=long",
        board: "worker-long",
      },
    ])
      test(`a row says which worker gets its events: ${board}`, async ({
        page,
      }, info) => {
        if (size.touch) await page.setViewportSize({ width: 320, height: 640 });
        const dialog = await openTriggers(
          page,
          size,
          `pagerduty-worker${scene}`,
        );
        const row = dialog
          .getByRole("list", { name: "Event triggers" })
          .getByRole("listitem");
        const worker = row.getByRole("button", { name, exact: true });
        const last = row.getByRole("button", { name: /^Last incident /u });
        await expect(last).toBeVisible();
        await expect(row.getByText(name, { exact: true })).toHaveCount(1);
        await shoot(page, info, `${prefix}-row-${board}`);
        const [answers, goesTo, incident] = await Promise.all([
          boxOf(row.getByText("Answers: a note on the incident")),
          boxOf(worker),
          boxOf(last),
        ]);
        expect(goesTo.y).toBeGreaterThanOrEqual(answers.y + answers.height);
        expect(incident.y).toBeGreaterThanOrEqual(goesTo.y + goesTo.height);
        await expectInside(row);
        await expectWhole(worker);
        if (size.touch) await expectTouchHeights(worker);
        await worker.click();
        await expect(dialog).toHaveCount(0);
      });

    test("a paused row says Paused", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "pagerduty-paused");
      await expect(dialog.getByText("Paused", { exact: true })).toBeVisible();
      await expect(dialog.getByText(/Last incident/u)).toHaveCount(0);
      await shoot(page, info, `${prefix}-row-paused`);
    });

    for (const [scene, line] of [
      ["unread", "A priority filter is on"],
      ["gone", "A chosen service is no longer in PagerDuty"],
      ["differ", "Urgency and priority now apply to every event"],
      ["loading", "Loading services"],
      ["load-failed", "Couldn't load services from PagerDuty"],
    ])
      test(`the form says it: ${scene}`, async ({ page }, info) => {
        const form = await openPagerDuty(page, size, `pagerduty-${scene}`);
        await expect(form.getByText(line)).toBeVisible();
        await expect(form.getByText(/^Last 7 days: /)).toBeVisible();
        await expect(
          form.getByRole("button", { name: "Try again" }),
        ).toHaveCount(scene === "load-failed" ? 1 : 0);
        await shoot(page, info, `${prefix}-${scene}`);
        await expectInside(form);
        if (size.touch) await expectShareTheRow(form);
      });

    test("asks for a service once the last one is unticked", async ({
      page,
    }, info) => {
      const form = await openPagerDuty(page, size, "pagerduty-stored");
      await event(form, "Incident reopened").click();
      const save = form.getByRole("button", { name: "Save" });
      await expect(save).toBeEnabled();
      await services(form).click();
      const list = page.getByRole("dialog", { name: "Choose a service" });
      const option = list.getByRole("option", { name: "checkout-api" });
      await option.click();
      await expect(services(form)).toHaveText("checkout-api");

      await option.click();

      await expect(services(form)).toHaveText("Choose services");
      await expect(
        list.getByRole("option", { name: "All services" }),
      ).toHaveAttribute("aria-checked", "false");
      await shoot(page, info, `${prefix}-services-none`);
      await page.keyboard.press("Escape");
      await expect(save).toBeDisabled();
      await expect(form.getByText(/^Last 7 days: /)).toHaveCount(0);
      await shoot(page, info, `${prefix}-none-chosen`);
      await expectInside(form);
    });

    test("64 services are the most", async ({ page }, info) => {
      const form = await openPagerDuty(page, size, "pagerduty-full");
      await services(form).click();
      const list = page.getByRole("dialog", { name: "Choose a service" });
      await expect(list.getByRole("option")).toHaveCount(71);
      await expect(list.getByText("64 services at most")).toBeInViewport({
        ratio: 1,
      });
      await expect(
        list.getByRole("option", { name: "service-65" }),
      ).toBeDisabled();
      await shoot(page, info, `${prefix}-full`);
      await expectInside(list);
    });

    for (const [scene, shown] of [
      ["saving", "[data-testid=bot-triggers-save-spinner]"],
      ["save-failed", "text=Couldn't save"],
    ])
      test(`a save: ${scene}`, async ({ page }, info) => {
        const form = await openPagerDuty(page, size, `pagerduty-${scene}`);
        await expect(form.getByText("Last 7 days: 3 incidents")).toBeVisible();
        await event(form, "Incident reopened").click();
        await form.getByRole("button", { name: "Save" }).click();
        await expect(form.locator(shown)).toBeVisible();
        await shoot(page, info, `${prefix}-${scene}`);
        await expectInside(form);
      });
  });
}
