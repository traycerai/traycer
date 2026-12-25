import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// With Home on, the left task list draws Home's fixed row under its controls
// row. Over the list the row's icon stands in the section headings' icon
// column and its label where their names start; the collapsed rail draws a
// divider and Home's tile. Where each of them sits, and how they look in both
// themes, is real layout.

/** Three open tasks in two environments, grouped by environment: two headings. */
const GROUPED = "host=1&listing=mixed&group=environment";

const DESKTOP = { width: 1280, height: 800 } as const;
const THEMES = ["light", "dark"] as const;

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

/** The strip beside `tabs` open tasks, Home on or off. */
async function openStrip(
  page: Page,
  home: boolean,
  tabs: number,
  extra: string,
): Promise<void> {
  await page.goto(
    `${fixture("app-column-top")}?placement=left&account=1&history=1${home ? "&home=1" : ""}${extra === "" ? "" : `&${extra}`}`,
  );
  await page.waitForFunction(() => window.__appColumnTopProbe !== undefined);
  await page.locator("main").waitFor();
  await page.evaluate((count) => {
    window.__appColumnTopProbe?.openTabs(count);
  }, tabs);
  await nextFrames(page, 4);
}

/** Puts no task in front, so Home is the selected one. */
async function putNoTaskInFront(page: Page): Promise<void> {
  await page.evaluate(
    'import("/src/stores/tabs/store.ts").then((m) => { m.useTabsStore.setState({ activeItemId: null }); })',
  );
  await nextFrames(page, 4);
}

async function collapseStrip(page: Page): Promise<void> {
  await page.evaluate(
    'import("/src/stores/layout/side-tab-strip-store.ts").then((m) => { m.useSideTabStripStore.setState({ collapsed: true }); })',
  );
  await expect(page.getByTestId("side-tab-strip")).toHaveAttribute(
    "data-collapsed",
    "true",
  );
  await nextFrames(page, 4);
}

const headingButtons = (page: Page): Locator =>
  page.locator("[data-section-fold]");

const homeRow = (page: Page): Locator => page.getByTestId("tab-home");

async function background(locator: Locator): Promise<string> {
  return locator.evaluate((el) => getComputedStyle(el).backgroundColor);
}

test.describe("desktop 1280", () => {
  test.use({ viewport: DESKTOP });

  test("two sections: Home lines up with task titles, under the controls and above the first section", async ({
    page,
  }) => {
    await openStrip(page, true, 3, GROUPED);
    await expect(headingButtons(page)).not.toHaveCount(0);

    const home = homeRow(page);
    const controls = await boxOf(page.getByTestId("side-strip-list-controls"));
    const homeBox = await boxOf(home);
    const firstSection = await boxOf(
      page.locator("[data-task-list-section]").first(),
    );
    expect(homeBox.y).toBeGreaterThanOrEqual(controls.y + controls.height);
    expect(homeBox.y + homeBox.height).toBeLessThanOrEqual(
      firstSection.y + 0.5,
    );
    const homeIcon = await boxOf(home.locator("svg").first());
    const firstTaskTitle = await boxOf(
      page
        .locator("[data-task-list-row]")
        .first()
        .getByTestId("task-list-row-name"),
    );
    expect(Math.abs(homeIcon.x - firstTaskTitle.x)).toBeLessThanOrEqual(0.5);
  });

  test("two sections: Home's fill shows only while no task is in front", async ({
    page,
  }) => {
    await openStrip(page, true, 3, "");
    const home = homeRow(page);
    await expect(home).toHaveAttribute("aria-selected", "false");
    await page.mouse.move(DESKTOP.width - 10, DESKTOP.height - 10);
    const resting = await background(home);

    await putNoTaskInFront(page);
    await page.mouse.move(DESKTOP.width - 10, DESKTOP.height - 10);

    await expect(home).toHaveAttribute("aria-selected", "true");
    expect(await background(home)).not.toBe(resting);
  });

  test("the only section draws no line under its last task, and one once it is folded", async ({
    page,
  }) => {
    await openStrip(page, true, 3, "host=1&listing=1&group=environment");
    const section = page.locator("[data-task-list-section]");
    await expect(section).toHaveCount(1);
    await expect(page.locator("[data-task-list-row]")).toHaveCount(3);
    await expect(section).toHaveCSS("border-bottom-width", "0px");

    await headingButtons(page).click();
    await expect(page.locator("[data-task-list-row]")).toHaveCount(0);
    await expect(section).toHaveCSS("border-bottom-width", "1px");
  });

  test("collapsed rail: the divider, then Home's tile centred on the rail", async ({
    page,
  }) => {
    await openStrip(page, true, 3, "");
    await collapseStrip(page);

    const strip = await boxOf(page.getByTestId("side-tab-strip"));
    const divider = await boxOf(page.getByTestId("side-strip-rail-divider"));
    const tile = await boxOf(homeRow(page));
    expect(tile.y).toBeGreaterThanOrEqual(divider.y + divider.height - 0.5);
    expect(
      Math.abs(tile.x + tile.width / 2 - (strip.x + strip.width / 2)),
    ).toBeLessThanOrEqual(1);
  });

  for (const colorScheme of THEMES) {
    test.describe(`${colorScheme} screenshots`, () => {
      test.use({ colorScheme });

      async function shoot(
        page: Page,
        testInfo: TestInfo,
        name: string,
      ): Promise<void> {
        const path = testInfo.outputPath(`${name}.png`);
        await page.getByTestId("side-tab-strip").screenshot({ path });
        await testInfo.attach(name, { path, contentType: "image/png" });
      }

      const away = (page: Page) =>
        page.mouse.move(DESKTOP.width - 10, DESKTOP.height - 10);

      test("Home on: at rest, selected, hovered", async ({
        page,
      }, testInfo) => {
        await openStrip(page, true, 3, GROUPED);
        await expect(headingButtons(page)).not.toHaveCount(0);
        await away(page);
        await shoot(page, testInfo, `home-on-rest-${colorScheme}`);

        await putNoTaskInFront(page);
        await away(page);
        await shoot(page, testInfo, `home-on-selected-${colorScheme}`);

        await homeRow(page).hover();
        await nextFrames(page, 4);
        await shoot(page, testInfo, `home-on-hovered-${colorScheme}`);
      });

      test("Home off", async ({ page }, testInfo) => {
        await openStrip(page, false, 3, GROUPED);
        await expect(headingButtons(page)).not.toHaveCount(0);
        await expect(homeRow(page)).toHaveCount(0);
        await away(page);
        await shoot(page, testInfo, `home-off-${colorScheme}`);
      });

      test("rail: Home on", async ({ page }, testInfo) => {
        await openStrip(page, true, 3, "");
        await collapseStrip(page);
        await away(page);
        await shoot(page, testInfo, `rail-home-on-${colorScheme}`);
      });

      test("rail: Home and Tracy off", async ({ page }, testInfo) => {
        await openStrip(page, false, 3, "");
        await collapseStrip(page);
        await page.evaluate(
          'import("/src/stores/layout/layout-store.ts").then((m) => { m.useLayoutStore.getState().setRegionValues("tracyTab", { shown: "hidden" }); })',
        );
        await expect(homeRow(page)).toHaveCount(0);
        await expect(page.getByTestId("tab-tracy")).toHaveCount(0);
        await expect(page.getByTestId("side-strip-rail-divider")).toHaveCount(
          0,
        );
        await away(page);
        await shoot(page, testInfo, `rail-home-off-${colorScheme}`);
      });
    });
  }
});
