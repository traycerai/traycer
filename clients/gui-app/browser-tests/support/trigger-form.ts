import {
  expect,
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
} from "./fixtures.ts";

export const SETTINGS = { name: "Release helper settings" };

const BOT_ID = "bot-row-idle";

export const WIDE = { name: "wide", width: 1280, height: 800, touch: false };

export const PHONE = { name: "phone", width: 390, height: 844, touch: true };

export type Size = typeof WIDE;

export type CountRequest = {
  readonly want: string;
  readonly scopeKeys: ReadonlyArray<string>;
};

export async function openTriggers(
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

export async function openNewForm(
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
export async function shoot(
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
export async function expectInside(surface: Locator): Promise<void> {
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
export async function expectTouchHeights(targets: Locator): Promise<void> {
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
export async function expectShareTheRow(form: Locator): Promise<void> {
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
export async function expectWhole(texts: Locator): Promise<void> {
  const cut = await texts.evaluateAll((nodes) =>
    nodes
      .filter((node) => node.scrollWidth > node.clientWidth)
      .map((node) => `${node.textContent}: ${node.clientWidth} wide`),
  );
  expect(await texts.count()).toBeGreaterThan(0);
  expect(cut).toEqual([]);
}

/** In each row the number stands clear of the label, and all end on one line. */
export async function expectNumberColumn(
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

export const PLACE_NUMBER = '[data-slot="command-shortcut"]';

export const LEVEL_NUMBER = ".tabular-nums";

export function placeControl(form: Locator): Locator {
  return form.getByTestId("bot-trigger-scope-sentry");
}

export function placeList(page: Page): Locator {
  return page.getByRole("dialog", { name: "Choose a project" });
}

export async function openPlaces(page: Page, form: Locator): Promise<Locator> {
  await placeControl(form).click();
  return settledLayer(page, placeList(page));
}

export async function expectAsWideAsItsControl(
  form: Locator,
  list: Locator,
): Promise<void> {
  const control = await boxOf(placeControl(form));
  const box = await boxOf(list);
  expect(Math.abs(box.width - control.width)).toBeLessThanOrEqual(1);
  await expectInside(list);
}

export function event(form: Locator, name: string): Locator {
  return form.getByRole("checkbox", { name });
}

/** The closed control of a list under its event, by what it is called. */
export function filter(form: Locator, name: "Level" | "Rule"): Locator {
  return form.getByRole("button", { name: new RegExp(`^${name}: `) });
}

/** The event rows, which are what a finger presses to tick one. */
export function eventRows(form: Locator): Locator {
  return form.locator("label:has([role=checkbox])");
}

export async function answerProjects(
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

export async function chooseRuleFirst(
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

export function services(form: Locator): Locator {
  return form.getByTestId("bot-trigger-scope-pagerduty");
}

export async function openPagerDuty(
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
export async function expectAboveFoot(
  form: Locator,
  name: string,
): Promise<void> {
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
