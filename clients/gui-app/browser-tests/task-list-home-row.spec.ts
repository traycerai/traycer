import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import {
  MODES,
  holdFinger,
  openDrawer,
  tabsState,
  type Mode,
} from "./support/mobile-drawer.ts";

// With Home on, the left task list draws Home's fixed row under its controls
// row, and the phone's drawer draws it under its top row. Over the list the
// row's icon stands in the section headings' icon column and its label where
// their names start; the collapsed rail draws a divider and Home's tile. Where
// each of them sits, and how they look in both themes, is real layout.

const DESKTOP = { width: 1280, height: 800 } as const;
const PHONE = { width: 390, height: 844 } as const;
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

/** Asserts Home's icon and label line up with the first heading's icon and name. */
async function expectAlignedWithHeading(
  home: Locator,
  heading: Locator,
): Promise<void> {
  const homeIcon = await boxOf(home.locator("svg").first());
  const homeLabel = await boxOf(home.getByText("Home", { exact: true }));
  const headingIcon = await boxOf(
    heading.locator("[aria-hidden] > svg").first(),
  );
  const headingName = await boxOf(heading.locator("p").first());
  expect(Math.abs(homeIcon.x - headingIcon.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(homeLabel.x - headingName.x)).toBeLessThanOrEqual(0.5);
}

test.describe("desktop 1280", () => {
  test.use({ viewport: DESKTOP });

  test("two sections: Home lines up with the headings, under the controls and above the first section", async ({
    page,
  }) => {
    await openStrip(page, true, 3, "");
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
    await expectAlignedWithHeading(home, headingButtons(page).first());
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

  test("one section: Home draws above the first task row with no overlap with the controls", async ({
    page,
  }) => {
    await openStrip(page, true, 3, "host=1&listing=1&ticked=personal");
    await expect(page.locator("[data-task-list-row]")).toHaveCount(3);
    await expect(headingButtons(page)).toHaveCount(0);

    const controls = await boxOf(page.getByTestId("side-strip-list-controls"));
    const homeBox = await boxOf(homeRow(page));
    const firstRow = await boxOf(page.locator("[data-task-list-row]").first());
    expect(homeBox.y).toBeGreaterThanOrEqual(controls.y + controls.height);
    expect(homeBox.y + homeBox.height).toBeLessThanOrEqual(firstRow.y + 0.5);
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
        await openStrip(page, true, 3, "");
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
        await openStrip(page, false, 3, "");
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

      test("rail: Home off", async ({ page }, testInfo) => {
        await openStrip(page, false, 3, "");
        await collapseStrip(page);
        await expect(homeRow(page)).toHaveCount(0);
        await expect(page.getByTestId("side-strip-rail-divider")).toHaveCount(
          0,
        );
        await away(page);
        await shoot(page, testInfo, `rail-home-off-${colorScheme}`);
      });
    });
  }
});

/** Waits until the drawer is gone: hidden in the browser, parked off screen in the app. */
async function expectDrawerDismissed(page: Page, mode: Mode): Promise<void> {
  const drawer = page.getByTestId("mobile-task-list");
  if (!mode.app) {
    await expect(drawer).toBeHidden();
    return;
  }
  await expect
    .poll(async () => {
      const box = await drawer.boundingBox();
      return box === null || box.x + box.width <= 1;
    })
    .toBe(true);
}

/** Asserts the drawer is still open: visible in the browser, at the left edge in the app. */
async function expectDrawerOpen(page: Page, mode: Mode): Promise<void> {
  const drawer = page.getByTestId("mobile-task-list");
  await expect(drawer).toBeVisible();
  if (mode.app) {
    const box = await boxOf(drawer);
    expect(Math.abs(box.x)).toBeLessThanOrEqual(1);
  }
}

test.describe("phone drawer 390", () => {
  test.use({ viewport: PHONE, hasTouch: true });

  for (const mode of MODES) {
    test.describe(`${mode.name} touch`, () => {
      test("a finger held on Home opens its menu, keeps the drawer and opens no Home", async ({
        page,
      }) => {
        await openDrawer(page, mode, "home=1&tasks=3&listing=1&ticked=pair");
        const before = await tabsState(page);
        expect(before.active).not.toBeNull();
        const box = await boxOf(homeRow(page));
        const finger = await holdFinger(
          page,
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          900,
        );
        await expect(page.getByRole("menu").first()).toBeVisible();
        // Chrome follows a held touch's lift with the click of its own.
        await finger.lift();
        await nextFrames(page, 10);

        await expect(page.getByRole("menu").first()).toBeVisible();
        await expectDrawerOpen(page, mode);
        expect((await tabsState(page)).active).toBe(before.active);
      });
    });

    for (const key of ["Enter", "Space"] as const) {
      test(`${mode.name}: ${key} on Home closes the drawer while Home is already in front`, async ({
        page,
      }) => {
        await openDrawer(page, mode, "home=1&tasks=3&listing=1&ticked=pair");
        // Putting Home in front changes the surface, which closes the drawer
        // by itself: reopen it, as the fixture does at load.
        await putNoTaskInFront(page);
        await page.evaluate(
          'import("/src/stores/layout/mobile-nav-store.ts").then((m) => { m.useMobileNavStore.getState().setOpen(true); })',
        );
        await expect(page.getByTestId("mobile-task-list")).toBeVisible();
        await expect
          .poll(async () => {
            const box = await page
              .getByTestId("mobile-task-list")
              .boundingBox();
            return box !== null && Math.abs(box.x) < 1;
          })
          .toBe(true);
        await nextFrames(page, 4);
        await expect(homeRow(page)).toHaveAttribute("aria-selected", "true");
        await expectDrawerOpen(page, mode);

        await homeRow(page).focus();
        await page.keyboard.press(key);

        await expectDrawerDismissed(page, mode);
      });
    }

    test(`${mode.name}: Home sits under the top row, lined up with the headings, and a tap closes the drawer`, async ({
      page,
    }) => {
      await openDrawer(page, mode, "home=1&tasks=3&listing=1&ticked=pair");
      await expect(headingButtons(page)).not.toHaveCount(0);

      const home = homeRow(page);
      await expect(home).toHaveCount(1);
      const bell = await boxOf(page.getByTestId("mobile-notifications-button"));
      const homeBox = await boxOf(home);
      const firstSection = await boxOf(
        page.locator("[data-task-list-section]").first(),
      );
      expect(homeBox.y).toBeGreaterThanOrEqual(bell.y + bell.height - 0.5);
      expect(homeBox.y + homeBox.height).toBeLessThanOrEqual(
        firstSection.y + 0.5,
      );
      await expectAlignedWithHeading(home, headingButtons(page).first());

      const before = await tabsState(page);
      expect(before.active).not.toBeNull();
      const point = await boxOf(home);
      await page.touchscreen.tap(
        point.x + point.width / 2,
        point.y + point.height / 2,
      );

      await expectDrawerDismissed(page, mode);
      expect((await tabsState(page)).active).toBeNull();
    });

    test(`${mode.name}: with Home off the drawer has no Home row`, async ({
      page,
    }) => {
      await openDrawer(page, mode, "tasks=3&listing=1&ticked=pair");

      await expect(homeRow(page)).toHaveCount(0);
    });
  }

  for (const colorScheme of THEMES) {
    test.describe(`${colorScheme} screenshots`, () => {
      test.use({ colorScheme });

      for (const home of [true, false]) {
        test(`drawer Home ${home ? "on" : "off"}`, async ({
          page,
        }, testInfo) => {
          await openDrawer(
            page,
            MODES[0],
            `${home ? "home=1&" : ""}tasks=3&listing=1&ticked=pair`,
          );
          await expect(headingButtons(page)).not.toHaveCount(0);
          await page.screenshot({
            path: testInfo.outputPath(
              `drawer-home-${home ? "on" : "off"}-${colorScheme}.png`,
            ),
          });
        });
      }
    });
  }
});
