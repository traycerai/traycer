import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { MODES, openDrawer } from "./support/mobile-drawer.ts";

// With one section the task list draws no heading and the section's "+" is in
// the environment switcher's row; with two, headings and no "+" there. Where
// the "+" sits in the row, and how each case looks in the dark theme at the
// desktop's width and the phone's, is real layout.

test.use({ colorScheme: "dark" });

const DESKTOP = { width: 1280, height: 800 } as const;
const PHONE = { width: 390, height: 844 } as const;

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

/** The strip beside open tasks. `query` is the fixture's own params. */
async function openStrip(
  page: Page,
  query: string,
  tabs: number,
): Promise<void> {
  await page.goto(
    `${fixture("app-column-top")}?placement=left&account=1&history=1&${query}`,
  );
  await page.waitForFunction(() => window.__appColumnTopProbe !== undefined);
  await page.locator("main").waitFor();
  await page.evaluate((count) => {
    window.__appColumnTopProbe?.openTabs(count);
  }, tabs);
  await expect(sections(page).first()).toBeAttached();
  await nextFrames(page, 4);
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
}

/** The fold buttons of the headings the list draws. */
const headings = (page: Page): Locator =>
  page.getByRole("button", { name: /, \d+ open$/ });

const sections = (page: Page): Locator =>
  page.locator("[data-task-list-section]");

const rowNew = (page: Page): Locator =>
  page.getByTestId("task-list-switcher-row-new");

async function expectOneSection(page: Page): Promise<void> {
  await expect(sections(page)).toHaveCount(1);
  await expect(headings(page)).toHaveCount(0);
  await expect(rowNew(page)).toBeVisible();
  await expect(
    rowNew(page).getByRole("button", { name: "New task in Personal" }),
  ).toBeVisible();
}

async function expectTwoSections(page: Page): Promise<void> {
  await expect
    .poll(async () => headings(page).count())
    .toBeGreaterThanOrEqual(2);
  await expect(rowNew(page).getByRole("button")).toHaveCount(0);
}

/** Personal's three open tasks are rows of the list. */
async function expectRows(page: Page): Promise<void> {
  await expect(page.locator("[data-task-list-row]")).toHaveCount(3);
}

test.describe("desktop 1280", () => {
  test.use({ viewport: DESKTOP });

  test("one section: the + is directly after the switcher and the collapse toggle stays last", async ({
    page,
  }, testInfo) => {
    await openStrip(page, "", 0);
    await expectOneSection(page);

    const start = page.getByTestId("side-strip-list-controls-start");
    const switcher = start.locator("> :first-child");
    const plus = rowNew(page);
    const switcherBox = await boxOf(switcher);
    const plusBox = await boxOf(plus);
    expect(plusBox.x - (switcherBox.x + switcherBox.width)).toBeCloseTo(4, 0);
    expect(plusBox.y + plusBox.height / 2).toBeCloseTo(
      switcherBox.y + switcherBox.height / 2,
      0,
    );
    const toggle = page
      .getByTestId("side-strip-list-controls-end")
      .getByRole("button")
      .last();
    const toggleBox = await boxOf(toggle);
    expect(toggleBox.x).toBeGreaterThan(plusBox.x + plusBox.width);
    await testInfo.attach("pr2-one-section-1280-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("two sections: both headings and no + in the switcher's row", async ({
    page,
  }, testInfo) => {
    await openStrip(page, "", 3);
    await expectTwoSections(page);

    await testInfo.attach("pr2-two-sections-1280-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("one section with rows: no heading above them, the + in the switcher's row", async ({
    page,
  }, testInfo) => {
    await openStrip(page, "host=1&listing=1&ticked=personal", 3);
    await expectOneSection(page);
    await expectRows(page);

    await testInfo.attach("pr2-one-section-rows-1280-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("two sections with rows: Personal's rows under their heading, the team at 0", async ({
    page,
  }, testInfo) => {
    await openStrip(page, "host=1&listing=1&ticked=pair", 3);
    await expect(sections(page)).toHaveCount(2);
    await expect(
      page.getByRole("button", { name: "Personal, 3 open" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "acme, 0 open" }),
    ).toBeVisible();
    await expectRows(page);
    await expect(rowNew(page).getByRole("button")).toHaveCount(0);

    await testInfo.attach("pr2-two-sections-rows-1280-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("the title band's row: the + is at the right end of the row below the band, or directly after the switcher inside the band", async ({
    page,
  }, testInfo) => {
    await openStrip(page, "wco=mac", 0);
    await expectOneSection(page);

    const plusBox = await boxOf(rowNew(page));
    const switcherBox = await boxOf(
      page
        .getByTestId("side-strip-list-controls-start")
        .locator("> :first-child"),
    );
    const below = page.getByTestId("side-strip-list-controls-below-band");
    if ((await below.count()) > 0) {
      const belowBox = await boxOf(below);
      expect(plusBox.x + plusBox.width).toBeLessThanOrEqual(
        belowBox.x + belowBox.width + 0.5,
      );
      // The strip's own 8px inset is the row's; the + ends where the row ends.
      expect(
        belowBox.x + belowBox.width - (plusBox.x + plusBox.width),
      ).toBeLessThan(1);
      expect(plusBox.x).toBeGreaterThan(switcherBox.x + switcherBox.width);
    } else {
      expect(plusBox.x - (switcherBox.x + switcherBox.width)).toBeCloseTo(4, 0);
    }
    testInfo.annotations.push({
      type: "title band",
      description:
        (await below.count()) > 0
          ? "switcher below the band"
          : "switcher in the band",
    });
    await testInfo.attach("pr2-one-section-1280-mac-band-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("the title band's row at the floor keeps the switcher in the band and puts the + alone at the right end of the row below it", async ({
    page,
  }) => {
    await openStrip(page, "wco=mac", 0);
    await page.evaluate(() => {
      window.__appColumnTopProbe?.setStripWidth(314);
    });
    await nextFrames(page, 4);
    await expectOneSection(page);

    const switcher = page.getByTestId("task-list-environment-switcher");
    await expect(
      page
        .getByTestId("side-strip-title-row")
        .getByTestId("task-list-environment-switcher"),
    ).toBeVisible();
    await expect(switcher).toHaveAttribute("data-form", "icon");
    const below = page.getByTestId("side-strip-list-controls-below-band");
    await expect(below).toBeVisible();
    await expect(below.getByTestId("task-list-switcher-row-new")).toBeVisible();
    await expect(
      below.getByTestId("task-list-environment-switcher"),
    ).toHaveCount(0);
    const belowBox = await boxOf(below);
    const plusBox = await boxOf(rowNew(page));
    expect(
      belowBox.x + belowBox.width - (plusBox.x + plusBox.width),
    ).toBeLessThan(1);
  });

  test("lone computer's group while connecting: shows Connecting over its rows with no heading", async ({
    page,
  }, testInfo) => {
    await openStrip(page, "host=1&listing=1&ticked=computer-connecting", 0);
    await expect(sections(page)).toHaveCount(1);
    await expect(headings(page)).toHaveCount(0);
    await expect(page.getByTestId("task-list-section-host-word")).toHaveText(
      "Connecting",
    );

    await testInfo.attach("pr2-one-section-computer-connecting-1280-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });
});

test.describe("phone drawer 390", () => {
  test.use({ viewport: PHONE });

  test("one section: the + follows the switcher, before the bell and History", async ({
    page,
  }, testInfo) => {
    const mode = MODES[0];
    await openDrawer(page, mode, "tasks=none&ticked=personal");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expectOneSection(page);

    const top = page.getByTestId("mobile-task-list");
    const switcher = top
      .getByRole("button", { name: /^Environments: Personal/ })
      .first();
    const plusBox = await boxOf(rowNew(page));
    const switcherBox = await boxOf(switcher);
    const bellBox = await boxOf(
      page.getByTestId("mobile-notifications-button"),
    );
    const historyBox = await boxOf(page.getByTestId("history-button"));
    expect(plusBox.x).toBeGreaterThanOrEqual(
      switcherBox.x + switcherBox.width - 0.5,
    );
    expect(plusBox.x + plusBox.width).toBeLessThanOrEqual(bellBox.x + 0.5);
    expect(bellBox.x).toBeLessThan(historyBox.x);
    await testInfo.attach("pr2-one-section-390-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("two sections: both headings and no + in the switcher's row", async ({
    page,
  }, testInfo) => {
    await openDrawer(page, MODES[0], null);
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expectTwoSections(page);

    await testInfo.attach("pr2-two-sections-390-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("one section with rows: no heading above them, the + after the switcher", async ({
    page,
  }, testInfo) => {
    await openDrawer(page, MODES[0], "tasks=3&listing=1&ticked=personal");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expectOneSection(page);
    await expectRows(page);

    await testInfo.attach("pr2-one-section-rows-390-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("two sections with rows: Personal's rows under their heading, the team at 0", async ({
    page,
  }, testInfo) => {
    await openDrawer(page, MODES[0], "tasks=3&listing=1&ticked=pair");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(sections(page)).toHaveCount(2);
    await expect(
      page.getByRole("button", { name: "Personal, 3 open" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "acme, 0 open" }),
    ).toBeVisible();
    await expectRows(page);

    await testInfo.attach("pr2-two-sections-rows-390-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("lone computer's group while connecting: shows Connecting over its rows with no heading", async ({
    page,
  }, testInfo) => {
    await openDrawer(
      page,
      MODES[0],
      "tasks=none&listing=1&ticked=computer-connecting",
    );
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(sections(page)).toHaveCount(1);
    await expect(headings(page)).toHaveCount(0);
    await expect(page.getByTestId("task-list-section-host-word")).toHaveText(
      "Connecting",
    );

    await testInfo.attach("pr2-one-section-computer-connecting-390-dark", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });
});
