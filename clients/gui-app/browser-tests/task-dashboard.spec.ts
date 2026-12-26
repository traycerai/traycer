import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import {
  contrasts,
  expectOneRow,
  sidewaysOverflow,
} from "./support/task-dashboard.ts";

/**
 * The task dashboard's claims that need a real browser: layout, pointer,
 * keyboard order, focus and colour, over `task-dashboard.html`.
 */

const NOW = new Date("2026-12-21T12:00:00Z");
const MIN_CONTRAST = 4.5;

const DIALOG = { width: 900, height: 960 };
const TILE = { width: 1200, height: 900 };
const PHONE = { width: 390, height: 844 };
test.use({ locale: "en-US", timezoneId: "UTC", viewport: DIALOG });

async function load(page: Page, query: string): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.goto(`${fixture("task-dashboard")}?${query}`);
}

/** The dashboard in its dialog, opened and at rest. */
async function openDialog(page: Page, query: string): Promise<Locator> {
  await load(page, query);
  await page.getByRole("button", { name: "Open dashboard" }).click();
  const dialog = page.getByTestId("task-dashboard-dialog");
  await expect(dialog.getByTestId("dashboard-tab")).toBeVisible();
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation.effect?.getTiming().iterations === Infinity,
      ),
  );
  return dialog;
}

/** Overview with every figure in. */
async function overviewLoaded(page: Page): Promise<void> {
  await expect(page.getByTestId("dashboard-summary-value")).toHaveText([
    "14 delivered",
    "$328.76*",
  ]);
  await expect(page.getByTestId("dashboard-summary-sandboxes")).toBeVisible();
  await expect(page.getByTestId("dashboard-agents")).toBeVisible();
  await expect(page.getByTestId("factory-recent-work-table")).toBeVisible();
  await expect(page.getByTestId("dashboard-chart-canvas")).toHaveCount(2);
  await expect(
    page.locator('[data-testid="dashboard-chart-canvas"] svg text').first(),
  ).toBeVisible();
  await nextFrames(page, 3);
}

function tabNamed(page: Page, name: string): Locator {
  return page.getByRole("tab", { name, exact: true });
}

async function expectSoundLayout(
  page: Page,
  surface: Locator,
  controls: readonly Locator[],
): Promise<void> {
  await overviewLoaded(page);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator("html.dark")).toHaveCount(
      scheme === "dark" ? 1 : 0,
    );
    await nextFrames(page, 3);
    await expectOneRow(surface, controls);
    expect(await sidewaysOverflow(surface)).toBe(0);
    const underline = (name: string): Promise<string> =>
      tabNamed(page, name).evaluate(
        (tab) => getComputedStyle(tab, "::before").opacity,
      );
    await expect.poll(() => underline("Overview")).toBe("1");
    expect(await underline("Work")).toBe("0");
    const axis = await contrasts(
      surface.locator('[data-testid="dashboard-chart-canvas"] svg text'),
    );
    const pills = await contrasts(
      surface
        .getByTestId("dashboard-summary-defects")
        .or(surface.getByTestId("dashboard-needs-you")),
    );
    expect(axis.length).toBeGreaterThan(10);
    expect(pills).toHaveLength(2);
    expect(
      [...axis, ...pills].filter((entry) => entry.ratio < MIN_CONTRAST),
      scheme,
    ).toEqual([]);
  }
}

function rowControls(page: Page, period: string): readonly Locator[] {
  return [
    tabNamed(page, "Overview"),
    tabNamed(page, "Work"),
    tabNamed(page, "Usage"),
    page.getByRole("button", { name: `Period: ${period}` }),
    page.getByTestId("dashboard-menu"),
  ];
}

function wideControls(page: Page): readonly Locator[] {
  return [
    ...rowControls(page, "Last 7 days"),
    page.getByTestId("dashboard-new-tab"),
    page.getByTestId("factory-dashboard-ask-bot"),
  ];
}

/** A dialog's row has one control more than a tile's. */
function dialogControls(page: Page): readonly Locator[] {
  return [
    ...wideControls(page),
    page.getByRole("button", { name: "Open in panel" }),
  ];
}

/** The task dialog's agent row, whose name is a link to its chat. */
function agentName(page: Page): Locator {
  return page.getByTestId("dashboard-agent-agent-boot").first();
}

const decoration = (element: Locator): Promise<string> =>
  element.evaluate((node) => getComputedStyle(node).textDecorationLine);

/** Both cards mark `day` and read its values; neither grows or floats a box. */
async function expectDayPicked(page: Page, day: string): Promise<void> {
  await expect(page.getByTestId("dashboard-chart-picked")).toHaveCount(2);
  await expect(
    page.getByTestId("dashboard-chart-picked-values").locator("li:first-child"),
  ).toHaveText([new RegExp(`^${day}:`), new RegExp(`^${day}:`)]);
  const marks = page.getByTestId("dashboard-chart-picked");
  const bars = page.getByTestId("dashboard-chart-days");
  const offsets: number[] = [];
  for (const index of [0, 1]) {
    const mark = await boxOf(marks.nth(index));
    const plot = await boxOf(bars.nth(index));
    offsets.push((mark.x + mark.width / 2 - plot.x) / plot.width);
  }
  // The same bar of seven in both, whatever each axis takes of its width.
  expect(Math.abs(offsets[0] - offsets[1])).toBeLessThan(0.05);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
}

async function cardHeights(page: Page): Promise<readonly number[]> {
  const cards = page.getByTestId("dashboard-tab").locator("section.border");
  await expect(cards).toHaveCount(2);
  return cards.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().height),
  );
}

test.describe("with a mouse", () => {
  test("the dialog holds one sound row of tabs and controls in both themes", async ({
    page,
  }) => {
    const dialog = await openDialog(page, "");
    await expectSoundLayout(page, dialog, dialogControls(page));
  });

  test("a wide tile holds one sound row of tabs and controls in both themes", async ({
    page,
  }) => {
    await page.setViewportSize(TILE);
    await load(page, "surface=tile");
    await expectSoundLayout(
      page,
      page.getByTestId("task-dashboard-tile"),
      wideControls(page),
    );
  });

  test("twelve long tabs fold, keep the open one and show a cut title whole", async ({
    page,
  }) => {
    const dialog = await openDialog(page, "tabs=long&open=long3");
    const open = tabNamed(page, "What the customers asked for, part 4");
    await expect(open).toHaveAttribute("aria-selected", "true");
    const more = page.getByTestId("dashboard-more-tabs");
    await expect(more).toHaveText(/^\d+ more$/);
    const shown = await dialog.getByRole("tab").count();
    await expect(more).toHaveText(`${String(12 - shown)} more`);
    await expectOneRow(dialog, [
      ...(await dialog.getByRole("tab").all()),
      more,
      page.getByTestId("dashboard-period"),
      page.getByTestId("factory-dashboard-ask-bot"),
      page.getByRole("button", { name: "Open in panel" }),
      page.getByTestId("dashboard-menu"),
    ]);

    const tooltip = page.getByRole("tooltip");
    await open.hover();
    await expect(tooltip).toHaveText("What the customers asked for, part 4");
    await page.mouse.move(450, 700, { steps: 10 });
    await expect(tooltip).toHaveCount(0);
    await more.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(open).toBeFocused();
    await expect(tooltip).toHaveText("What the customers asked for, part 4");
  });

  test("the open tab clears N more at the dialog's narrowest wide row", async ({
    page,
  }) => {
    // The dialog is 92% of this and pads 16px a side, leaving its row 512px.
    await page.setViewportSize({ width: 592, height: 844 });
    const dialog = await openDialog(page, "tabs=many&open=customers");
    const row = page.getByTestId("dashboard-tab-row").locator("xpath=..");
    const width = await row.evaluate((node) => node.clientWidth);
    expect(width).toBeGreaterThanOrEqual(512);
    expect(width).toBeLessThan(515);
    const openInPanel = page.getByRole("button", { name: "Open in panel" });
    await expect(openInPanel).toBeVisible();

    const open = tabNamed(page, "Customers");
    await expect(open).toHaveAttribute("aria-selected", "true");
    await expectOneRow(dialog, [
      open,
      page.getByTestId("dashboard-more-tabs"),
      page.getByTestId("dashboard-new-tab"),
      page.getByTestId("dashboard-period"),
      openInPanel,
    ]);
  });

  test("nothing covers New tab when long titles fold", async ({ page }) => {
    // Twelve tabs are the most there can be, so a narrow tile of six shows "+".
    await page.setViewportSize({ width: 560, height: 800 });
    await load(page, "surface=tile&tabs=many&open=testRuns");
    await expect(page.getByTestId("dashboard-more-tabs")).toBeVisible();
    const add = page.getByTestId("dashboard-new-tab");
    const hit = await centreOf(add);
    expect(
      await add.evaluate(
        (node, point) =>
          node.contains(document.elementFromPoint(point.x, point.y)),
        hit,
      ),
    ).toBe(true);
    await expectOneRow(page.getByTestId("task-dashboard-tile"), [
      page.getByTestId("dashboard-more-tabs"),
      add,
      page.getByTestId("dashboard-period"),
    ]);
  });

  test("a task with only its own tabs opens on the first of them", async ({
    page,
  }) => {
    const dialog = await openDialog(page, "tabs=own");
    await expect(dialog.getByRole("tab")).toHaveText([
      "Releases",
      "Test runs",
      "Cost",
    ]);
    await expect(tabNamed(page, "Releases")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      dialog.getByRole("heading", { name: "Waiting to go out" }),
    ).toBeVisible();
    await expect(tabNamed(page, "Overview")).toHaveCount(0);
  });

  test("an agent removing the focused tab leaves the first one open and focused", async ({
    page,
  }) => {
    await openDialog(page, "open=work");
    await tabNamed(page, "Work").focus();
    await page.evaluate(() => window.__taskDashboard?.agentRemovesTab("work"));
    await expect(tabNamed(page, "Work")).toHaveCount(0);
    await expect(tabNamed(page, "Overview")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(tabNamed(page, "Overview")).toBeFocused();
  });

  test("removing a tab from the menu leaves focus on the tab now open", async ({
    page,
  }) => {
    await openDialog(page, "open=work");
    await page.getByTestId("dashboard-menu").focus();
    await page.keyboard.press("Enter");
    const remove = page.getByTestId("dashboard-remove-tab");
    await remove.click();
    await expect(remove).toHaveText("Click again to remove");
    await remove.click();
    await expect(tabNamed(page, "Work")).toHaveCount(0);
    await expect(tabNamed(page, "Overview")).toBeFocused();
  });

  test("Tab reaches every control in reading order", async ({ page }) => {
    const dialog = await openDialog(page, "");
    await overviewLoaded(page);
    await tabNamed(page, "Overview").focus();
    const chartMenu = (name: string): Locator =>
      dialog.getByRole("button", { name: `Menu of ${name}` });
    const agent = (id: string): readonly Locator[] => [
      page.getByTestId(`dashboard-agent-agent-${id}`).first(),
      page.getByTestId(`dashboard-agent-cost-agent-${id}`).first(),
    ];
    const order = [
      page.getByTestId("dashboard-new-tab"),
      page.getByTestId("dashboard-period"),
      page.getByTestId("factory-dashboard-ask-bot"),
      page.getByRole("button", { name: "Open in panel" }),
      page.getByTestId("dashboard-menu"),
      chartMenu("Work"),
      page.getByTestId("dashboard-open-work"),
      page.getByTestId("dashboard-summary-revised"),
      page.getByTestId("dashboard-summary-defects"),
      page.getByTestId("dashboard-chart-days").first(),
      chartMenu("Usage"),
      page.getByTestId("dashboard-open-usage"),
      page.getByTestId("dashboard-chart-days").nth(1),
      dialog.getByRole("button", { name: "$4.20" }),
      chartMenu("By agent"),
      page.getByTestId("dashboard-agent-agent-canvas").first(),
      page.getByTestId("dashboard-needs-you"),
      page.getByTestId("dashboard-agent-cost-agent-canvas").first(),
      ...agent("settings"),
      ...agent("boot"),
      ...agent("reviews"),
      ...agent("notes"),
      chartMenu("Recent work"),
      page.getByTestId("factory-recent-work-more"),
      page.getByTestId("factory-work-item-toggle").first(),
    ];
    for (const next of order) {
      // The panel between the row and its contents may take a stop of its own.
      await page.keyboard.press("Tab");
      const onPanel = await page.evaluate(
        () => document.activeElement?.getAttribute("role") === "tabpanel",
      );
      if (onPanel) await page.keyboard.press("Tab");
      await expect(next).toBeFocused();
    }
  });

  test("arrows go round the drawn tabs and Tab reaches the folded ones", async ({
    page,
  }) => {
    const dialog = await openDialog(page, "tabs=long");
    const drawn = await dialog.getByRole("tab").allTextContents();
    const last = drawn[drawn.length - 1];
    const selected = page.getByRole("tab", { selected: true });
    await tabNamed(page, "Overview").focus();
    for (const [key, name] of [
      ["ArrowRight", "Work"],
      ["ArrowLeft", "Overview"],
      ["ArrowLeft", last],
      ["ArrowRight", "Overview"],
      ["End", last],
      ["Home", "Overview"],
      ["End", last],
    ]) {
      await page.keyboard.press(key);
      await expect(selected).toHaveText(name);
      await expect(selected).toBeFocused();
    }
    const more = page.getByTestId("dashboard-more-tabs");
    await page.keyboard.press("Tab");
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    const folded = page.getByRole("menuitem");
    await expect(folded).toHaveCount(12 - drawn.length);
    await expect(folded.first()).toBeFocused();
    // The menu moves its focus a task after the key.
    await page.keyboard.press("End");
    await expect(folded.last()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(selected).toHaveText("What the customers asked for, part 9");
  });

  for (const key of ["Enter", "Escape"]) {
    test(`${key} after a rename returns focus to the open tab`, async ({
      page,
    }) => {
      await openDialog(page, "open=work");
      await page.getByTestId("dashboard-menu").click();
      await page.getByRole("menuitem", { name: "Rename tab" }).click();
      const field = page.getByTestId("dashboard-tab-name");
      await expect(field).toBeFocused();
      await page.keyboard.type("Today");
      await page.keyboard.press(key);
      await expect(field).toHaveCount(0);
      const open = tabNamed(page, key === "Enter" ? "Today" : "Work");
      await expect(open).toBeFocused();
    });
  }

  test("a half-typed name stays as the row folds into one menu and back", async ({
    page,
  }) => {
    await openDialog(page, "tabs=long&open=long3");
    await page.getByTestId("dashboard-menu").click();
    await page.getByRole("menuitem", { name: "Rename tab" }).click();
    const field = page.getByTestId("dashboard-tab-name");
    await expect(field).toBeFocused();
    await page.keyboard.type("To");
    await page.setViewportSize(PHONE);
    await expect(page.getByRole("tab")).toHaveCount(0);
    await expect(field).toBeFocused();
    await page.keyboard.type("da");
    await page.setViewportSize(DIALOG);
    await expect(page.getByRole("tab").first()).toBeVisible();
    await expect(field).toBeFocused();
    await page.keyboard.type("y");
    await expect(field).toHaveValue("Today");
  });

  test("a focused tab keeps the focus as a narrow row folds", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 440, height: 844 });
    await openDialog(page, "open=work");
    await tabNamed(page, "Work").focus();
    await page.setViewportSize({ width: 270, height: 844 });
    await expect(page.getByTestId("dashboard-tab-menu")).toBeFocused();
  });

  test("a person who left a narrow tile is not called back to it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 801, height: 844 });
    await load(page, "surface=two&tabs=many&open=work");
    const tile = page.getByTestId("dashboard-view-tab");
    await tile.getByTestId("dashboard-tab-menu").click();
    await page.getByRole("menuitem", { name: "New tab" }).click();
    await expect(
      tile.getByRole("textbox", { name: "What the new tab should show" }),
    ).toBeFocused();
    // The pixel between the two tiles, which takes no focus.
    const box = await boxOf(tile);
    await page.mouse.click(box.x + box.width, box.height / 2);
    const focused = () => page.evaluate(() => document.activeElement?.tagName);
    expect(await focused()).toBe("BODY");

    await page.evaluate(() => {
      window.__taskDashboard?.task.personEdits([
        { op: "renameTab", tabId: "work", title: "Results" },
      ]);
      return window.__taskDashboard?.refresh();
    });
    await expect(tile.getByTestId("dashboard-tab-menu")).toHaveText("Results");
    await nextFrames(page, 3);

    expect(await focused()).toBe("BODY");
  });

  test("Escape closes the menu alone, and closing the dialog returns focus", async ({
    page,
  }) => {
    const dialog = await openDialog(page, "");
    await page.getByTestId("dashboard-menu").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("dashboard-menu")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Open dashboard" }),
    ).toBeFocused();
  });

  test("Rename leaves focus in the field while the mouse moves away", async ({
    page,
  }) => {
    await openDialog(page, "");
    await page.getByTestId("dashboard-menu").click();
    const rename = page.getByRole("menuitem", { name: "Rename tab" });
    const from = await centreOf(rename);
    await rename.click();
    await page.mouse.move(from.x - 200, from.y + 120, { steps: 8 });
    await expect(page.getByRole("menu")).toHaveCount(0);
    const field = page.getByTestId("dashboard-tab-name");
    await expect(field).toBeFocused();
    await page.keyboard.type("Today");
    await expect(field).toHaveValue("Today");
  });

  test("hovering or arrowing picks the same day in both cards", async ({
    page,
  }) => {
    await openDialog(page, "");
    await overviewLoaded(page);
    const heights = await cardHeights(page);
    const first = page.getByTestId("dashboard-chart-days").first();
    const labels = page
      .getByTestId("dashboard-chart-canvas")
      .first()
      .locator("svg text");
    const bar = await centreOf(labels.getByText("18", { exact: true }));
    const plot = await boxOf(first);
    await page.mouse.move(bar.x, plot.y + plot.height / 2);
    await expectDayPicked(page, "Dec 18");
    expect(await cardHeights(page)).toEqual(heights);
    await page.mouse.move(0, 0);
    await expect(page.getByTestId("dashboard-chart-picked")).toHaveCount(0);
    await first.focus();
    await page.keyboard.press("ArrowLeft");
    await expectDayPicked(page, "Dec 21");
    await page.keyboard.press("ArrowLeft");
    await expectDayPicked(page, "Dec 20");
    expect(await cardHeights(page)).toEqual(heights);
  });

  test("dragging a tab reorders it and a small movement is a click", async ({
    page,
  }) => {
    await openDialog(page, "");
    const ids = (): Promise<readonly string[] | undefined> =>
      page.evaluate(() => window.__taskDashboard?.tabIds());
    const work = await centreOf(tabNamed(page, "Work"));
    await page.mouse.move(work.x, work.y);
    await page.mouse.down();
    await page.mouse.move(work.x + 3, work.y);
    await page.mouse.up();
    await expect(tabNamed(page, "Work")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await ids()).toEqual(["overview", "work", "usage"]);

    const usage = await centreOf(tabNamed(page, "Usage"));
    await page.mouse.move(work.x, work.y);
    await page.mouse.down();
    await page.mouse.move(usage.x + 10, usage.y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(ids).toEqual(["overview", "usage", "work"]);
  });

  test("Overview's cards are as tall while loading as with their figures", async ({
    page,
  }) => {
    await openDialog(page, "answers=loading");
    await expect(
      page.getByRole("status", { name: "Loading" }).first(),
    ).toBeVisible();
    const loading = await cardHeights(page);
    await openDialog(page, "");
    await overviewLoaded(page);
    expect(await cardHeights(page)).toEqual(loading);
  });

  test("agent names underline on hover and focus, work titles always", async ({
    page,
  }) => {
    await openDialog(page, "");
    await overviewLoaded(page);
    const name = agentName(page);
    const title = page.getByTestId("factory-work-item-toggle").first();
    await page.mouse.move(0, 0);
    expect(await decoration(name)).toBe("none");
    expect(await decoration(title)).toBe("underline");
    expect(
      await page.evaluate(() => matchMedia("(hover: hover)").matches),
    ).toBe(true);
    await name.hover();
    await expect.poll(() => decoration(name)).toBe("underline");
    await page.mouse.move(0, 0);
    await expect.poll(() => decoration(name)).toBe("none");
    await page
      .getByTestId("dashboard-agent-cost-agent-settings")
      .first()
      .focus();
    await page.keyboard.press("Tab");
    await expect(name).toBeFocused();
    expect(await decoration(name)).toBe("underline");
  });

  test("Overview's totals equal Work's and Usage's at 7 and 30 days", async ({
    page,
  }) => {
    const dialog = await openDialog(page, "");
    const summary = page.getByTestId("dashboard-summary-value");
    const panel = dialog.getByRole("tabpanel");
    for (const period of ["Last 7 days", "Last 30 days"]) {
      await tabNamed(page, "Overview").click();
      await page.getByTestId("dashboard-period").click();
      await page.getByRole("menuitemradio", { name: period }).click();
      await expect(summary).toHaveText([/^\d+ delivered$/, /^\$[\d,.]+\*$/]);
      const [delivered, cost] = await summary.allTextContents();
      if (period === "Last 30 days") expect(delivered).not.toBe("14 delivered");
      await tabNamed(page, "Work").click();
      await expect(
        panel
          .getByTestId("factory-widget-headlineDeliveries")
          .getByTestId("factory-stat-value"),
      ).toHaveText(delivered.replace(" delivered", ""));
      await tabNamed(page, "Usage").click();
      await expect(
        panel.getByText(cost, { exact: true }).first(),
      ).toBeVisible();
    }
  });

  test("the downloaded image is a PNG without status words, buttons or arrows", async ({
    page,
  }) => {
    // With no save picker the browser downloads, which a test can receive.
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, "showSaveFilePicker");
    });
    await openDialog(page, "");
    await overviewLoaded(page);
    await expect(page.getByTestId("dashboard-needs-you")).toBeVisible();
    // The picture is drawn from a copy parked off screen; keep what it says.
    await page.evaluate(() => {
      new MutationObserver((records) => {
        for (const node of records.flatMap((each) => [...each.addedNodes])) {
          if (!(node instanceof HTMLElement) || !node.hasAttribute("inert"))
            continue;
          document.body.dataset.captured = node.textContent;
          document.body.dataset.capturedArrows = String(
            node.querySelectorAll("svg.lucide").length,
          );
        }
      }).observe(document.body, { childList: true });
    });
    await page.getByTestId("dashboard-menu").click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Download image" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("traycer-dashboard-overview.png");
    const body = page.locator("body");
    for (const kept of ["Sandbox improvements", "14 delivered", "$328.76*"])
      await expect(body).toHaveAttribute(
        "data-captured",
        new RegExp(kept.replace(/[$*]/g, "\\$&")),
      );
    await expect(body).not.toHaveAttribute(
      "data-captured",
      /Needs you|Working|Open Work|Open Usage|Show all|Change dashboard/,
    );
    await expect(body).toHaveAttribute("data-captured-arrows", "0");
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("the dialog holds one sound row of tabs and controls in both themes", async ({
    page,
  }) => {
    const dialog = await openDialog(page, "");
    await expectSoundLayout(page, dialog, rowControls(page, "Last 7 days"));
  });

  test("twelve long tabs become one menu that holds them all", async ({
    page,
  }) => {
    const dialog = await openDialog(page, "tabs=long&open=long3");
    const trigger = page.getByTestId("dashboard-tab-menu");
    await expect(trigger).toHaveText("What the customers asked for, part 4");
    await expectOneRow(dialog, [
      trigger,
      page.getByTestId("dashboard-period"),
      page.getByTestId("dashboard-menu"),
    ]);
    expect(await sidewaysOverflow(dialog)).toBe(0);
    await expect(dialog.getByRole("tab")).toHaveCount(0);
    await trigger.tap();
    await expect(page.getByRole("menuitemradio")).toHaveText([
      "Overview",
      "Work",
      "Usage",
      ...Array.from(
        { length: 9 },
        (_, index) => `What the customers asked for, part ${String(index + 1)}`,
      ),
    ]);
  });

  for (const key of ["Enter", "Escape"]) {
    test(`${key} after a rename returns focus to the one tab menu`, async ({
      page,
    }) => {
      await openDialog(page, "tabs=long&open=long3");
      await page.getByTestId("dashboard-menu").tap();
      await page.getByRole("menuitem", { name: "Rename tab" }).tap();
      const field = page.getByTestId("dashboard-tab-name");
      await expect(field).toBeFocused();
      await page.keyboard.type("Today");
      await page.keyboard.press(key);
      await expect(field).toHaveCount(0);
      await expect(page.getByTestId("dashboard-tab-menu")).toBeFocused();
    });
  }

  test("an agent removing the open tab leaves focus on the one tab menu", async ({
    page,
  }) => {
    await openDialog(page, "tabs=long&open=long3");
    const menu = page.getByTestId("dashboard-tab-menu");
    await menu.focus();
    await page.evaluate(() => window.__taskDashboard?.agentRemovesTab("long3"));
    await expect(menu).toHaveText("Overview");
    await expect(menu).toBeFocused();
  });

  test("removing a tab from the menu leaves focus on the one tab menu", async ({
    page,
  }) => {
    await openDialog(page, "tabs=long&open=long3");
    await page.getByTestId("dashboard-menu").tap();
    const remove = page.getByTestId("dashboard-remove-tab");
    await remove.tap();
    await expect(remove).toHaveText("Click again to remove");
    // A second tap this soon is a double tap, which the menu takes as one.
    await remove.press("Enter");
    const menu = page.getByTestId("dashboard-tab-menu");
    await expect(menu).toHaveText("Overview");
    await expect(menu).toBeFocused();
  });

  test("tapping a bar picks the same day in both cards", async ({ page }) => {
    await openDialog(page, "");
    await overviewLoaded(page);
    const heights = await cardHeights(page);
    const first = page.getByTestId("dashboard-chart-days").first();
    await first.scrollIntoViewIfNeeded();
    const labels = page
      .getByTestId("dashboard-chart-canvas")
      .first()
      .locator("svg text");
    const bar = await centreOf(labels.getByText("18", { exact: true }));
    const plot = await boxOf(first);
    await page.touchscreen.tap(bar.x, plot.y + plot.height / 2);
    await expectDayPicked(page, "Dec 18");
    expect(await cardHeights(page)).toEqual(heights);
  });

  test("agent names are always underlined", async ({ page }) => {
    await openDialog(page, "");
    await overviewLoaded(page);
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    expect(await decoration(agentName(page))).toBe("underline");
    expect(
      await decoration(page.getByTestId("factory-work-item-toggle").first()),
    ).toBe("underline");
  });
});
