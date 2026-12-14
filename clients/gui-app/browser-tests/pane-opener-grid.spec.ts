import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

/**
 * The pane opener's categorized grid, laid out and driven by real Chrome.
 *
 * Keyboard and focus contract held by this file (the jsdom twin is
 * `pane-opener.test.tsx`):
 * - An active pane focuses its search input on a fine pointer.
 * - Back: Enter and Escape on the focused Back button return to the root, never
 *   reach the list's selected row, and hand focus to the search input.
 * - Clicking a category keeps the search input focused on a fine pointer, so
 *   typing filters at once.
 * - Root arrows: Right/Left walk reading order and wrap; Up/Down stay in the
 *   column across headings and wrap, skipping a missing cell.
 * - One column (narrower than 20⅓rem): Up/Down move linearly.
 * - `aria-activedescendant` names the DOM id of the selected option, on the
 *   root, in ranked results and after clearing a search.
 * - A split that mounts late and inactive never takes focus from the pane being
 *   typed in.
 * - A selected cell stays scrolled into view when a resize changes the column
 *   count.
 * - The global palette is untouched.
 *
 * Set PANE_OPENER_SHOTS_DIR to also write review screenshots of the root in
 * both themes.
 */

interface ProbeTile {
  readonly type: string;
  readonly id: string;
  readonly name: string;
}

declare global {
  interface Window {
    __paneOpenerGridProbe?: {
      readonly ready: true;
      readonly epicId: string;
      readonly paneId: string;
      readonly tiles: () => ReadonlyArray<ProbeTile>;
      readonly modalRequest: () => {
        readonly epicId: string;
        readonly paneId: string | null;
        readonly parentId: string | null;
        readonly hostId: string | null;
      } | null;
      readonly reset: () => void;
      readonly mountSecondInactivePane: () => void;
    };
  }
}

type Chrome = "split" | "phone" | "lone";

function openerUrl(chrome: Chrome, theme: "dark" | "light"): string {
  return `${fixture("pane-opener-grid")}?chrome=${chrome}&theme=${theme}`;
}

function option(page: Page, name: string | RegExp): Locator {
  return page.getByTestId("pane-opener").getByRole("option", { name });
}

function searchField(page: Page): Locator {
  return page
    .getByTestId("pane-opener")
    .first()
    .getByRole("combobox", { name: "Open into pane" });
}

async function openPage(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(option(page, "Workers")).toBeVisible();
}

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("element has no layout box");
  return box;
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const column = document.querySelector("[data-pane-opener-column]");
    return {
      page: document.documentElement.scrollWidth - window.innerWidth,
      column: column === null ? 0 : column.scrollWidth - column.clientWidth,
    };
  });
  expect(overflow.page).toBeLessThanOrEqual(0);
  expect(overflow.column).toBeLessThanOrEqual(0);
}

async function selectedValue(page: Page): Promise<string | null> {
  return page
    .getByTestId("pane-opener")
    .first()
    .locator('[role="option"][data-selected="true"]')
    .getAttribute("data-value");
}

async function expectSelected(page: Page, name: string): Promise<void> {
  await expect(
    option(page, name).and(page.locator('[data-selected="true"]')),
  ).toBeVisible();
}

/** The input's active descendant is exactly the selected option's DOM id. */
async function expectDescendantIsSelectedOption(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const selected = await page
        .getByTestId("pane-opener")
        .first()
        .locator('[role="option"][aria-selected="true"]')
        .first()
        .getAttribute("id");
      const descendant = await searchField(page).getAttribute(
        "aria-activedescendant",
      );
      return (
        selected !== null && selected.length > 0 && selected === descendant
      );
    })
    .toBe(true);
}

test.describe("wide pane", () => {
  test.use({ viewport: { width: 900, height: 620 } });

  test("lays Conversations out in two capped columns without overflow", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    const workers = await rect(option(page, "Workers"));
    const office = await rect(option(page, "Worker office"));
    const files = await rect(option(page, "Files"));
    expect(Math.abs(workers.y - office.y)).toBeLessThan(2);
    expect(office.x).toBeGreaterThan(workers.x + 2);
    expect(files.y).toBeGreaterThan(workers.y + 2);
    expect(Math.abs(files.x - workers.x)).toBeLessThan(2);

    const column = await rect(page.locator("[data-pane-opener-column]"));
    expect(column.width).toBeLessThanOrEqual(570);
    await expectNoHorizontalOverflow(page);
    await expect(
      page.locator('[data-opener-layout="grid"] [cmdk-group-heading]'),
    ).toHaveText(["Conversations", "Workspace", "Tools"]);
    await expect(option(page, "Deleted artifacts")).toBeVisible();
    await expectSelected(page, "Workers");
  });

  test("moves with the 2D arrow keys and keeps the selection across a resize", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await expect(searchField(page)).toBeFocused();

    await page.keyboard.press("ArrowRight");
    await expectSelected(page, "Worker office");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Diff");
    await page.keyboard.press("ArrowLeft");
    await expectSelected(page, "Files");
    await page.keyboard.press("ArrowUp");
    await expectSelected(page, "Workers");

    const before = await selectedValue(page);
    await page.setViewportSize({ width: 280, height: 620 });
    const office = await rect(option(page, "Worker office"));
    const workers = await rect(option(page, "Workers"));
    expect(office.y).toBeGreaterThan(workers.y + 2);
    expect(await selectedValue(page)).toBe(before);
    await page.setViewportSize({ width: 900, height: 620 });
    await nextFrames(page, 2);
    expect(await selectedValue(page)).toBe(before);
  });

  test("a hidden recovery cell leaves the right column to skip it", async ({
    page,
  }) => {
    await page.goto(`${fixture("pane-opener-grid")}?recovery=0`);
    await expect(option(page, "Workers")).toBeVisible();
    await expect(option(page, "Deleted artifacts")).toHaveCount(0);

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Diff");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Browser");
  });

  test("keeps the selected cell inside the list when a resize drops to one column", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.keyboard.press("End");
    await expectSelected(page, "Mobile simulators");
    const before = await selectedValue(page);

    await page.setViewportSize({ width: 280, height: 620 });
    await nextFrames(page, 3);

    expect(await selectedValue(page)).toBe(before);
    const cell = await rect(option(page, "Mobile simulators"));
    const list = await rect(page.locator("[data-pane-opener-list]"));
    expect(cell.y).toBeGreaterThanOrEqual(list.y - 1);
    expect(cell.y + cell.height).toBeLessThanOrEqual(list.y + list.height + 1);
  });

  test("Enter on the focused Back button returns to the root and does not start a new agent", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    await page.keyboard.press("Enter");
    const back = page.getByRole("button", { name: "Back" });
    await expect(back).toBeVisible();
    await expect(
      option(page, "New agent (messages)").and(
        page.locator('[data-selected="true"]'),
      ),
    ).toBeVisible();
    await back.focus();
    await page.keyboard.press("Enter");

    await expect(back).toHaveCount(0);
    await expect(searchField(page)).toHaveAttribute(
      "placeholder",
      "Open into pane…",
    );
    await expect(searchField(page)).toBeFocused();
    expect(
      await page.evaluate(() => window.__paneOpenerGridProbe?.modalRequest()),
    ).toBeNull();
  });

  test("Escape on the focused Back button returns focus to the search input", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await option(page, "Workers").click();
    const back = page.getByRole("button", { name: "Back" });
    await back.focus();

    await page.keyboard.press("Escape");

    await expect(back).toHaveCount(0);
    await expect(searchField(page)).toBeFocused();
  });

  test("clicking a category leaves the search input focused so typing filters at once", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    await option(page, "Workers").click();
    await expect(searchField(page)).toHaveAttribute("placeholder", "Workers");
    await expect(searchField(page)).toBeFocused();
    await page.keyboard.type("idle");

    await expect(option(page, /Idle worker/)).toBeVisible();
    await expect(option(page, /Running worker/)).toHaveCount(0);
  });

  test("keeps aria-activedescendant on the selected option on the root, in results and after clearing", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await expectDescendantIsSelectedOption(page);

    await page.keyboard.type("term");
    await expect(
      page
        .getByTestId("pane-opener")
        .getByRole("option", { name: "Terminals", exact: true }),
    ).toBeVisible();
    await expectDescendantIsSelectedOption(page);

    await searchField(page).fill("");
    await expect(page.locator('[data-opener-layout="grid"]')).toBeVisible();
    await expectDescendantIsSelectedOption(page);
  });

  test("a second pane that mounts inactive never takes focus from the first", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.keyboard.type("fil");
    await expect(searchField(page)).toBeFocused();

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.mountSecondInactivePane(),
    );
    await expect(page.getByTestId("pane-opener")).toHaveCount(2);
    await nextFrames(page, 3);

    await expect(searchField(page)).toBeFocused();
    await page.keyboard.type("e");
    await expect(searchField(page)).toHaveValue("file");
  });

  test("choosing a worker row, and Worker office, open into the pane", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await option(page, "Workers").click();
    await option(page, /Idle worker/).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
        ),
      )
      .toEqual(["worker-idle"]);

    await page.evaluate(() => window.__paneOpenerGridProbe?.reset());
    await option(page, "Worker office").click();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.name) ?? [],
        ),
      )
      .toEqual(["Worker office"]);
  });
});

test.describe("split pane", () => {
  test.use({ viewport: { width: 320, height: 620 } });

  test("keeps two columns at 320px beside the tab strip", async ({ page }) => {
    await openPage(page, openerUrl("split", "dark"));

    const workers = await rect(option(page, "Workers"));
    const office = await rect(option(page, "Worker office"));
    expect(Math.abs(workers.y - office.y)).toBeLessThan(2);
    expect(office.x).toBeGreaterThan(workers.x + 2);
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("narrow split pane", () => {
  test.use({ viewport: { width: 280, height: 620 } });

  test("falls to one column at 280px without overflow", async ({ page }) => {
    await openPage(page, openerUrl("split", "dark"));

    const workers = await rect(option(page, "Workers"));
    const office = await rect(option(page, "Worker office"));
    expect(office.y).toBeGreaterThan(workers.y + 2);
    expect(Math.abs(office.x - workers.x)).toBeLessThan(2);
    await expectNoHorizontalOverflow(page);

    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Worker office");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Files");
  });
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("sizes the search field, rows and Back button for touch", async ({
    page,
  }) => {
    await openPage(page, openerUrl("phone", "dark"));

    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const workers = await rect(option(page, "Workers"));
    const office = await rect(option(page, "Worker office"));
    expect(Math.abs(workers.y - office.y)).toBeLessThan(2);
    expect(office.x).toBeGreaterThan(workers.x + 2);
    await expectNoHorizontalOverflow(page);

    const field = page.locator(
      '[data-slot="command"][data-variant="opener"] [data-slot="input-group"]',
    );
    expect((await rect(field)).height).toBe(44);
    await expect(searchField(page)).toHaveCSS("font-size", "16px");
    for (const box of await option(page, /.*/).all()) {
      expect((await rect(box)).height).toBeGreaterThanOrEqual(43.5);
    }

    await option(page, "Workers").tap();
    const back = page.getByRole("button", { name: "Back" });
    const backBox = await rect(back);
    expect(backBox.height).toBe(40);
    const twoRem = await page.evaluate(
      () =>
        2 *
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    expect(Math.abs(backBox.width - twoRem)).toBeLessThan(0.5);
    await expect(searchField(page)).not.toBeFocused();
  });
});

const shotsDir = process.env.PANE_OPENER_SHOTS_DIR;

if (shotsDir !== undefined && shotsDir.length > 0) {
  const directory: string = shotsDir;
  const SHOT_SIZES = [
    { width: 900, height: 620, chrome: "lone" as const, touch: false },
    { width: 320, height: 620, chrome: "split" as const, touch: false },
    { width: 280, height: 620, chrome: "split" as const, touch: false },
    { width: 390, height: 844, chrome: "phone" as const, touch: true },
  ];

  for (const theme of ["dark", "light"] as const) {
    for (const size of SHOT_SIZES) {
      test.describe(`screenshot ${String(size.width)} ${theme}`, () => {
        test.use({
          viewport: { width: size.width, height: size.height },
          isMobile: size.touch,
          hasTouch: size.touch,
          deviceScaleFactor: 1,
        });

        test("root", async ({ page }) => {
          await openPage(page, openerUrl(size.chrome, theme));
          await nextFrames(page, 2);
          mkdirSync(directory, { recursive: true });
          await page.screenshot({
            path: join(
              directory,
              `pane-opener-${String(size.width)}-${theme}-root.png`,
            ),
          });
        });
      });
    }
  }
}
