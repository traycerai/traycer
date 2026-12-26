import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The grouped browser list (`BrowsersPanelBody` and the task switcher's
// `SwitcherBrowsersList`) in real Chrome, over a seeded three-device catalog.
// What jsdom cannot decide is here: whether long device names, titles and URLs
// overflow a narrow column, whether the count and close controls stay on the
// row, and what real Tab / Enter / Space / arrow / Escape do to focus.
// The grouping, collapse memory, search expansion and offline rules are in
// `epic-browser-sidebar.test.tsx`, `use-browser-list-model.test.tsx` and
// `switcher-browsers-list.test.tsx`.

test.use({ viewport: { width: 900, height: 700 } });

const LOCAL = "fx-local";
const WORK = "fx-work";

async function openList(
  page: Page,
  options: { readonly width: number; readonly mobile: boolean },
): Promise<void> {
  await openListWith(page, options, "");
}

async function openListWith(
  page: Page,
  options: { readonly width: number; readonly mobile: boolean },
  extra: string,
): Promise<void> {
  const surface = options.mobile ? "&surface=mobile" : "";
  await page.goto(
    `${fixture("browser-grouped-list")}?width=${String(options.width)}${surface}${extra}`,
  );
  await page.waitForFunction(
    "window.__browserGroupedListProbe?.ready === true",
  );
  await expect(page.getByTestId(`browser-device-group-${WORK}`)).toBeVisible();
  await nextFrames(page, 4);
}

const panel = (page: Page): Locator => page.locator("[data-fixture-panel]");
const group = (page: Page, hostId: string): Locator =>
  page.getByTestId(`browser-device-group-${hostId}`);
const header = (page: Page, hostId: string): Locator =>
  group(page, hostId)
    .getByRole("button", { expanded: true })
    .or(group(page, hostId).getByRole("button", { expanded: false }))
    .first();

/** A menu fades in; a picture taken mid-fade shows half-painted text. */
async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document.getAnimations().map((animation) => animation.finished),
    ),
  );
  await nextFrames(page, 2);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

async function hasHorizontalOverflow(locator: Locator): Promise<boolean> {
  return locator.evaluate(
    (element) => element.scrollWidth > element.clientWidth,
  );
}

for (const width of [280, 720]) {
  test(`at ${String(width)}px a long device name truncates and the count stays inside its header`, async ({
    page,
  }) => {
    await openList(page, { width, mobile: false });
    const workHeader = header(page, WORK);
    const headerBox = await boxOf(workHeader);
    const countBox = await boxOf(group(page, WORK).getByLabel("2 tabs"));
    const panelBox = await boxOf(panel(page));

    expect(headerBox.x + headerBox.width).toBeLessThanOrEqual(
      panelBox.x + panelBox.width + 0.5,
    );
    expect(countBox.x + countBox.width).toBeLessThanOrEqual(
      headerBox.x + headerBox.width + 0.5,
    );
    expect(await hasHorizontalOverflow(panel(page))).toBe(false);
    if (width === 280) {
      const name = workHeader.locator("span.truncate").first();
      expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
        true,
      );
    }
  });

  test(`at ${String(width)}px a long title and URL truncate on the row and keep close inside the column`, async ({
    page,
  }) => {
    await openList(page, { width, mobile: false });
    const row = page.getByTestId("epic-browser-sidebar-row-work-long");
    const close = row.getByRole("button", { name: /^Close/ });
    const rowBox = await boxOf(row);
    const panelBox = await boxOf(panel(page));

    expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(
      panelBox.x + panelBox.width + 0.5,
    );
    await row.hover();
    const closeBox = await boxOf(close);
    expect(closeBox.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(
      rowBox.x + rowBox.width + 0.5,
    );
    expect(await hasHorizontalOverflow(panel(page))).toBe(false);
  });
}

test("a group header toggles from the keyboard and keeps focus", async ({
  page,
}) => {
  await openList(page, { width: 360, mobile: false });
  const workHeader = header(page, WORK);
  const rows = group(page, WORK).locator(
    '[data-testid^="epic-browser-sidebar-row-"]',
  );
  await workHeader.focus();
  await expect(workHeader).toBeFocused();
  await expect(rows.first()).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(workHeader).toHaveAttribute("aria-expanded", "false");
  await expect(rows.first()).toBeHidden();
  await expect(workHeader).toBeFocused();

  await page.keyboard.press("Space");
  await expect(workHeader).toHaveAttribute("aria-expanded", "true");
  await expect(rows.first()).toBeVisible();

  await page.keyboard.press("ArrowLeft");
  await expect(workHeader).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowRight");
  await expect(workHeader).toHaveAttribute("aria-expanded", "true");
  await expect(workHeader).toBeFocused();
});

test("a collapsed group takes its rows out of the tab order", async ({
  page,
}) => {
  await openList(page, { width: 360, mobile: false });
  const workHeader = header(page, WORK);
  await workHeader.focus();
  await page.keyboard.press("Enter");
  await expect(workHeader).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("Tab");

  const focusedInsideWork = await page.evaluate(
    (id) =>
      document.activeElement !== null &&
      document
        .querySelector(`[data-testid="browser-device-group-${id}"]`)
        ?.contains(document.activeElement) === true &&
      document.activeElement.tagName === "BUTTON" &&
      document.activeElement.getAttribute("aria-expanded") === null,
    WORK,
  );
  expect(focusedInsideWork).toBe(false);
});

test("the device picker opens from the keyboard, lists every device and returns focus on Escape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 390 });
  await openList(page, { width: 360, mobile: false });
  const add = page.getByTestId("epic-browsers-panel-add");
  await add.focus();

  await page.keyboard.press("Enter");

  const picker = page.getByTestId("browser-create-device-picker");
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("option")).toHaveCount(3);
  await expect(
    picker.getByRole("option").filter({ hasText: "This Mac" }),
  ).toBeVisible();
  await settleAnimations(page);
  const pickerBox = await boxOf(picker);
  for (const expectedName of [
    "This Mac",
    "Lab",
    "Production build runner in the east datacenter",
  ]) {
    const option = picker.getByRole("option").filter({ hasText: expectedName });
    const name = option.locator('[data-slot="host-choice-name"]');
    await expect(name).toHaveText(expectedName);
    await expect(
      page.getByRole("option", { name: expectedName }),
    ).toBeVisible();
    const nameBox = await boxOf(name);
    const optionBox = await boxOf(option);
    const style = await name.evaluate((element) => {
      if (!(element instanceof HTMLElement)) {
        throw new Error("the browser name has no HTML element");
      }
      const computed = window.getComputedStyle(element);
      return {
        whiteSpace: computed.whiteSpace,
        overflowX: computed.overflowX,
        textOverflow: computed.textOverflow,
      };
    });
    expect(style.whiteSpace).toBe("nowrap");
    expect(style.overflowX).toBe("hidden");
    expect(style.textOverflow).toBe("ellipsis");
    expect(nameBox.x).toBeGreaterThanOrEqual(optionBox.x);
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(
      optionBox.x + optionBox.width,
    );
    expect(nameBox.y).toBeGreaterThanOrEqual(optionBox.y);
    expect(nameBox.y + nameBox.height).toBeLessThanOrEqual(
      optionBox.y + optionBox.height,
    );
    expect(optionBox.height).toBeLessThan(44);
    if (expectedName.startsWith("Production")) {
      expect(await hasHorizontalOverflow(name)).toBe(true);
    } else {
      expect(await hasHorizontalOverflow(name)).toBe(false);
    }
  }
  expect(pickerBox.x).toBeGreaterThanOrEqual(0);
  expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(360);

  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(add).toBeFocused();
});

test("the offline filter opens from the keyboard and returns focus on Escape", async ({
  page,
}) => {
  await openList(page, { width: 360, mobile: false });
  const filter = page.getByTestId("epic-browsers-panel-filter");
  await filter.focus();

  await page.keyboard.press("Enter");

  const menu = page.getByTestId("epic-browsers-panel-filter-menu");
  await expect(
    menu.getByRole("menuitemcheckbox", { name: "Show offline hosts" }),
  ).toBeVisible();
  await settleAnimations(page);
  // Each label sits on one line: a single-line item is one row high.
  const checkbox = menu.getByRole("menuitemcheckbox", {
    name: "Show offline hosts",
  });
  const submenu = menu.getByRole("menuitem", { name: "Open links on" });
  expect((await boxOf(checkbox)).height).toBeLessThan(40);
  expect((await boxOf(submenu)).height).toBeLessThan(40);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(filter).toBeFocused();
});

test("search from the header field narrows to a matching device and reveals it", async ({
  page,
}) => {
  await openList(page, { width: 360, mobile: false });
  await page.getByTestId("epic-browsers-panel-search").click();
  const input = page
    .getByRole("searchbox", { name: "Search browsers" })
    .or(page.getByLabel("Search browsers"))
    .first();
  await expect(input).toBeFocused();

  await page.keyboard.type("router");

  await expect(group(page, "fx-lab")).toBeVisible();
  await expect(group(page, WORK)).toHaveCount(0);
  await expect(group(page, LOCAL)).toHaveCount(0);
});

test("the task switcher shows the same groups at phone width with touch-sized headers and no overflow", async ({
  page,
}) => {
  await openList(page, { width: 360, mobile: true });

  await expect(group(page, LOCAL)).toBeVisible();
  await expect(group(page, WORK)).toBeVisible();
  expect((await boxOf(header(page, WORK))).height).toBeGreaterThanOrEqual(44);
  expect(await hasHorizontalOverflow(panel(page))).toBe(false);

  await header(page, WORK).focus();
  await page.keyboard.press("Enter");
  await expect(header(page, WORK)).toHaveAttribute("aria-expanded", "false");
});

// A phone has no room beside the filter menu, so "Open links on" takes its
// place: what is on screen, and where the focus goes, are real-browser claims.
test.describe("Open links on, on a touch phone", () => {
  test.use({
    viewport: { width: 412, height: 846 },
    hasTouch: true,
    isMobile: true,
  });

  const filterButton = (page: Page): Locator =>
    page.getByTestId("switcher-browsers-filter");
  const filterMenu = (page: Page): Locator =>
    page.getByTestId("epic-browsers-panel-filter-menu");

  test("the computers show in the filter menu itself, on screen, with a way back", async ({
    page,
  }) => {
    await openList(page, { width: 360, mobile: true });
    const menu = filterMenu(page);
    const openLinksOn = menu.getByRole("menuitem", { name: "Open links on" });
    const showOffline = menu.getByRole("menuitemcheckbox", {
      name: "Show offline hosts",
    });
    const computers = menu.getByRole("listbox");

    await filterButton(page).tap();
    await openLinksOn.tap();
    await expect(computers.getByRole("option")).toHaveCount(3);
    await expect(page.getByRole("menu")).toHaveCount(1);
    await settleAnimations(page);
    const box = await boxOf(menu);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(412);

    await menu.getByRole("menuitem", { name: "Back" }).tap();
    await expect(showOffline).toBeVisible();
    await expect(computers).toHaveCount(0);

    await openLinksOn.tap();
    await computers.getByRole("option").filter({ hasText: "This Mac" }).tap();
    await expect(menu).toBeHidden();
    await filterButton(page).tap();
    await expect(showOffline).toBeVisible();
    await expect(computers).toHaveCount(0);
  });

  test("from a keyboard the focus follows the menu onto the computers and back", async ({
    page,
  }) => {
    await openList(page, { width: 360, mobile: true });
    // On touch a focused search field would raise the keyboard.
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const menu = filterMenu(page);

    await filterButton(page).focus();
    await page.keyboard.press("Enter");
    await expect(
      menu.getByRole("menuitemcheckbox", { name: "Show offline hosts" }),
    ).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(
      menu.getByRole("menuitem", { name: "Open links on" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu.getByRole("listbox")).toBeFocused();

    await menu.getByRole("menuitem", { name: "Back" }).focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeFocused();
  });
});

// Rendered evidence for review: a screenshot of each configuration, attached
// to the test report. The claims above are geometric; these are for eyes.
for (const shot of [
  { name: "narrow-280", width: 280, mobile: false },
  { name: "wide-720", width: 720, mobile: false },
  { name: "mobile-360", width: 360, mobile: true },
]) {
  test(`renders ${shot.name}`, async ({ page }, testInfo) => {
    await openList(page, { width: shot.width, mobile: shot.mobile });
    const path = testInfo.outputPath(`${shot.name}.png`);
    await panel(page).screenshot({ path });
    await testInfo.attach(shot.name, { path, contentType: "image/png" });
    expect(await hasHorizontalOverflow(panel(page))).toBe(false);
  });
}

test("renders the open device picker", async ({ page }, testInfo) => {
  await openList(page, { width: 360, mobile: false });
  await page.getByTestId("epic-browsers-panel-add").click();
  await expect(page.getByTestId("browser-create-device-picker")).toBeVisible();
  await settleAnimations(page);
  const path = testInfo.outputPath("device-picker.png");
  await page.screenshot({ path });
  await testInfo.attach("device-picker", { path, contentType: "image/png" });
});

test("renders the open filter menu", async ({ page }, testInfo) => {
  await openList(page, { width: 360, mobile: false });
  await page.getByTestId("epic-browsers-panel-filter").click();
  await expect(
    page.getByTestId("epic-browsers-panel-filter-menu"),
  ).toBeVisible();
  await settleAnimations(page);
  const path = testInfo.outputPath("filter-menu.png");
  await page.screenshot({ path });
  await testInfo.attach("filter-menu", { path, contentType: "image/png" });
});

test("a confirmed-offline device is labelled Offline inside its header once offline devices are shown", async ({
  page,
}, testInfo) => {
  await openListWith(page, { width: 280, mobile: false }, "&offline=1");
  const lab = group(page, "fx-lab");
  await expect(lab).toBeVisible();
  const labHeader = header(page, "fx-lab");
  const label = labHeader.getByText("Offline");
  await expect(label).toBeVisible();
  const headerBox = await boxOf(labHeader);
  const labelBox = await boxOf(label);
  expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(
    headerBox.x + headerBox.width + 0.5,
  );
  expect(await hasHorizontalOverflow(panel(page))).toBe(false);
  const path = testInfo.outputPath("offline-280.png");
  await panel(page).screenshot({ path });
  await testInfo.attach("offline-280", { path, contentType: "image/png" });
});
