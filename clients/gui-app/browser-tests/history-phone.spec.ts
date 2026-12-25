import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

/**
 * History on a phone, under a finger. The fixture is the real panel below a
 * header that holds its "⋯"; only the computer's answers are made up.
 */

/** A task the list shows with and without `?filters=on`. */
const TITLE = "VAPT Remediation for SOC2";
/** The longest title, on a row with the most marks. */
const LONG_TITLE =
  "Linux Development Workstation Configuration for the Whole Team";
const TOUCH_TARGET_PX = 44;
const INSET_PX = 34;
const CHIPS = "mobile-history-filter-chips";
/** What `?filters=on` turns on, in the order the chip row names them. */
const FILTERS_ON = [
  "Release",
  "Security",
  "bench-linux-01",
  "traycer-internal",
];

test.use({ hasTouch: true, isMobile: true });

async function openHistory(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("history-phone")}?${query}`);
  await expect(page.getByTestId("epics-list-row").first()).toBeVisible();
}

/** Resolves once nothing is still sliding or fading in, and it is painted. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
  await nextFrames(page, 2);
}

/** Opens the task's tray. */
function swipeOpen(page: Page): Promise<void> {
  return swipeRowOpen(page, TITLE);
}

/** Swipes a row left, as far as it takes to leave its tray open. */
async function swipeRowOpen(page: Page, title: string): Promise<void> {
  const row = page.getByTestId("epics-list-row").filter({ hasText: title });
  await row.scrollIntoViewIfNeeded();
  const box = await boxOf(row);
  const touch = await page.context().newCDPSession(page);
  const y = box.y + box.height / 2;
  let x = box.x + box.width - 20;
  const send = (type: "touchStart" | "touchMove" | "touchEnd") =>
    touch.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y }],
    });
  await send("touchStart");
  for (let step = 0; step < 8; step += 1) {
    x -= 18;
    await send("touchMove");
  }
  // A finger slows before it lifts. An abrupt end is a flick, and Chrome drops
  // the tap that follows one.
  for (let step = 0; step < 3; step += 1) {
    await page.waitForTimeout(40);
    x -= 1;
    await send("touchMove");
  }
  await send("touchEnd");
  await expect(row).toHaveAttribute("data-tray-open", "true");
  await settled(page);
}

/** Holds the task's row until it starts selecting, by its title. */
function holdToSelect(page: Page): Promise<void> {
  return holdRow(page, TITLE, 80);
}

/** Holds a row until it starts selecting, `atX` from its left edge. */
async function holdRow(page: Page, title: string, atX: number): Promise<void> {
  const row = page.getByTestId("epics-list-row").filter({ hasText: title });
  await row.scrollIntoViewIfNeeded();
  const box = await boxOf(row);
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + atX, y: box.y + box.height / 2 }],
  });
  await expect(page.getByText("1 selected")).toBeVisible();
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await settled(page);
}

async function openFilters(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Filters/ }).tap();
  await expect(page.getByRole("dialog", { name: "Filters" })).toBeVisible();
  await settled(page);
}

async function openMore(page: Page): Promise<void> {
  await swipeOpen(page);
  await page.getByRole("button", { name: `More actions for ${TITLE}` }).tap();
  await expect(page.getByRole("menu")).toBeVisible();
  await settled(page);
}

async function openMoveTo(page: Page): Promise<void> {
  await openMore(page);
  await page.getByRole("menuitem", { name: "Move to…" }).tap();
  await expect(page.getByRole("menuitem", { name: "Platform" })).toBeVisible();
  await settled(page);
}

async function openSort(page: Page): Promise<void> {
  await openFilters(page);
  await page.getByRole("button", { name: /^Sort/ }).tap();
  await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
  await settled(page);
}

async function openAllComputers(page: Page): Promise<void> {
  await openFilters(page);
  await page
    .getByRole("region", { name: "Computers" })
    .getByRole("button", { name: "Browse all" })
    .tap();
  await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
  await settled(page);
}

async function openDelete(page: Page): Promise<void> {
  await swipeOpen(page);
  await page.getByRole("button", { name: `Delete ${TITLE}` }).tap();
  await expect(
    page.getByRole("alertdialog", { name: `Delete "${TITLE}"?` }),
  ).toBeVisible();
  await settled(page);
}

/** Every task's delete, with one total and one group of worktrees open. */
async function openDeleteAll(page: Page): Promise<void> {
  await holdToSelect(page);
  await page.getByRole("button", { name: "Select all" }).tap();
  await page.getByRole("button", { name: "Delete", exact: true }).tap();
  const sheet = page.getByRole("alertdialog");
  await sheet.getByRole("button", { name: /are pinned/ }).tap();
  await sheet
    .getByRole("button", { name: /with no uncommitted changes/ })
    .tap();
  await expect(sheet.getByText("SOC II Audit", { exact: true })).toBeVisible();
  await settled(page);
}

/**
 * Every control on screen that a finger cannot hit over 44 × 44 px, found by
 * walking out from its centre until something else is hit. A label around it
 * counts as part of it. One cut off by the edge of a scroller is left out:
 * scrolling brings it in whole.
 */
function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate((target) => {
    const controls =
      "button,a[href],input,[role=menuitem],[role=menuitemradio],[role=option],[role=checkbox]";
    const cutOff = (element: Element): boolean => {
      const box = element.getBoundingClientRect();
      if (
        box.left < -0.5 ||
        box.top < -0.5 ||
        box.right > innerWidth + 0.5 ||
        box.bottom > innerHeight + 0.5
      )
        return true;
      for (
        let parent = element.parentElement;
        parent !== null;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent);
        if (style.overflowX === "visible" && style.overflowY === "visible")
          continue;
        const clip = parent.getBoundingClientRect();
        if (
          box.left < clip.left - 0.5 ||
          box.top < clip.top - 0.5 ||
          box.right > clip.right + 0.5 ||
          box.bottom > clip.bottom + 0.5
        )
          return true;
      }
      return false;
    };
    return [...document.querySelectorAll(controls)].flatMap((element) => {
      if (element.closest("[inert]") !== null) return [];
      if (element.matches(":disabled")) return [];
      const box = element.getBoundingClientRect();
      // The row's "⋯" is one pixel wide until it has focus.
      if (box.width < 2 || box.height < 2 || cutOff(element)) return [];
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const pressed = element.closest("label") ?? element;
      const hits = (atX: number, atY: number): boolean => {
        const hit = document.elementFromPoint(atX, atY);
        return hit !== null && pressed.contains(hit);
      };
      // Under a sheet or a menu, so not on screen to the finger.
      if (!hits(x, y)) return [];
      const reach = (stepX: number, stepY: number): number => {
        let far = 0;
        while (
          far < target &&
          hits(x + stepX * (far + 0.5), y + stepY * (far + 0.5))
        )
          far += 0.5;
        return far;
      };
      const width = reach(-1, 0) + reach(1, 0);
      const height = reach(0, -1) + reach(0, 1);
      if (width >= target - 0.5 && height >= target - 0.5) return [];
      const name = element.getAttribute("aria-label") ?? element.textContent;
      return [`"${name}" ${String(width)}×${String(height)}`];
    });
  }, TOUCH_TARGET_PX);
}

/** What scrolls sideways, the chip row aside. */
function sidewaysScrollers(page: Page): Promise<string[]> {
  return page.evaluate((chips) => {
    const page_ = document.documentElement;
    const found = page_.scrollWidth > innerWidth ? ["the page"] : [];
    for (const element of document.querySelectorAll("body *")) {
      const { overflowX } = getComputedStyle(element);
      if (overflowX !== "auto" && overflowX !== "scroll") continue;
      if (element.getAttribute("data-testid") === chips) continue;
      if (element.scrollWidth > element.clientWidth)
        found.push(element.outerHTML.slice(0, 120));
    }
    return found;
  }, CHIPS);
}

interface Surface {
  readonly name: string;
  readonly query: string;
  readonly show: (page: Page) => Promise<void>;
}

const SURFACES: ReadonlyArray<Surface> = [
  { name: "the list", query: "filters=on", show: settled },
  { name: "the list with every mark", query: "marks=on", show: settled },
  {
    name: "a search",
    query: "filters=on",
    show: async (page) => {
      await page.getByRole("searchbox").fill("soc");
      await expect(
        page.getByRole("button", { name: "Clear search" }),
      ).toBeVisible();
      await expect(page.getByText("matches in messages")).toBeVisible();
      await settled(page);
    },
  },
  { name: "an open tray", query: "filters=on", show: swipeOpen },
  { name: "a row's menu", query: "filters=on", show: openMore },
  { name: "the menu's Move to…", query: "filters=on", show: openMoveTo },
  {
    name: "the header's menu",
    query: "filters=on",
    show: async (page) => {
      await page.getByRole("button", { name: "History actions" }).tap();
      await expect(page.getByRole("menu")).toBeVisible();
      await settled(page);
    },
  },
  { name: "selecting", query: "filters=on", show: holdToSelect },
  { name: "the Filters sheet", query: "filters=on", show: openFilters },
  { name: "the sheet's Sort panel", query: "filters=on", show: openSort },
  {
    name: "the sheet's Browse all panel",
    query: "filters=on",
    show: openAllComputers,
  },
  { name: "the delete sheet", query: "stakes=on", show: openDelete },
  {
    name: "the delete sheet for every task",
    query: "stakes=on",
    show: openDeleteAll,
  },
];

for (const viewport of [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 767, height: 844 },
]) {
  test.describe(`at ${String(viewport.width)} px`, () => {
    test.use({ viewport });

    for (const surface of SURFACES) {
      test(`${surface.name} has 44 px targets and only the chips scroll sideways`, async ({
        page,
      }) => {
        await openHistory(page, surface.query);
        await surface.show(page);

        expect(await smallTargets(page)).toEqual([]);
        expect(await sidewaysScrollers(page)).toEqual([]);
      });
    }

    test("names every filter that is on, also while selecting", async ({
      page,
    }) => {
      await openHistory(page, "filters=on");
      const on = page
        .getByRole("group", { name: "Filters" })
        .getByRole("button", { pressed: true });

      await expect(on).toHaveText(FILTERS_ON);
      await holdToSelect(page);
      await expect(on).toHaveText(FILTERS_ON);
      for (const chip of await on.all()) {
        await chip.scrollIntoViewIfNeeded();
        await expect(chip).toBeInViewport({ ratio: 1 });
      }
    });

    test("leaves the start of the title readable beside an open tray", async ({
      page,
    }) => {
      await openHistory(page, "marks=on");
      await swipeOpen(page);
      const row = page.getByTestId("epics-list-row").filter({ hasText: TITLE });
      const title = await boxOf(row.getByText(TITLE, { exact: true }));
      const tray = await boxOf(row.getByTestId("epics-list-row-tray"));

      expect(title.x + title.width).toBeLessThanOrEqual(tray.x);
      // Room for the first word or two.
      expect(title.width).toBeGreaterThanOrEqual(80);
    });

    test("shows every mark whole beside the start of a long title", async ({
      page,
    }) => {
      await openHistory(page, "marks=on");
      const row = page
        .getByTestId("epics-list-row")
        .filter({ hasText: LONG_TITLE });
      await row.scrollIntoViewIfNeeded();
      const title = await boxOf(row.getByText(LONG_TITLE));
      const marks = await boxOf(row.getByTestId("epics-list-row-marks"));
      const time = await boxOf(row.locator("time"));

      await expect(row.getByTestId("epics-list-row-marks")).toHaveText(
        "Needs youOpen",
      );
      expect(title.width).toBeGreaterThanOrEqual(40);
      expect(title.x + title.width).toBeLessThanOrEqual(marks.x);
      expect(marks.x + marks.width).toBeLessThanOrEqual(time.x);
    });
  });
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 667, height: 375 },
]) {
  test.describe(`over a home indicator at ${String(viewport.width)} × ${String(viewport.height)}`, () => {
    test.use({ viewport });

    const OVER_IT: ReadonlyArray<
      Surface & { readonly buttons: ReadonlyArray<string> }
    > = [
      {
        name: "the Filters sheet's button",
        query: "",
        show: openFilters,
        buttons: ["Show tasks"],
      },
      {
        name: "the selection bar's buttons",
        query: "",
        show: holdToSelect,
        buttons: ["Sweep worktrees", "Delete"],
      },
      {
        name: "the delete sheet's buttons",
        query: "stakes=on",
        show: openDelete,
        buttons: ["Delete task", "Cancel"],
      },
      {
        name: "Sort's last choice",
        query: "",
        show: openSort,
        buttons: ["Title Z → A"],
      },
      {
        name: "the last computer of Browse all",
        query: "",
        show: openAllComputers,
        buttons: ["workstation-7"],
      },
    ];

    for (const { name, query, show, buttons } of OVER_IT) {
      test(`keeps ${name} above it`, async ({ page }) => {
        await openHistory(page, `${query}&inset=${String(INSET_PX)}`);
        await show(page);

        for (const label of buttons) {
          const button = page.getByRole("button", { name: label, exact: true });
          await button.scrollIntoViewIfNeeded();
          const box = await boxOf(button);
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.y + box.height).toBeLessThanOrEqual(
            viewport.height - INSET_PX,
          );
        }
      });
    }
  });
}

// The iPhone's keyboard lies over the page, and comes up after its field has
// focus. Only the app's own height, less the keyboard, makes room for it.
test.describe("over the iPhone app's keyboard", () => {
  const KEYBOARD_PX = 336;
  const viewport = { width: 390, height: 844 };
  const keyboardTop = viewport.height - KEYBOARD_PX;
  test.use({ viewport });

  async function raiseKeyboard(page: Page): Promise<void> {
    await page.evaluate(`window.__raiseKeyboard(${String(KEYBOARD_PX)})`);
    await settled(page);
  }

  test("the list ends above it and scrolls to its last task", async ({
    page,
  }) => {
    await openHistory(page, "");
    await page.getByRole("searchbox").focus();
    await raiseKeyboard(page);

    const scroller = await boxOf(page.getByTestId("mobile-history-scroller"));
    expect(scroller.y + scroller.height).toBeLessThanOrEqual(keyboardTop);
    const last = page.getByTestId("epics-list-row").last();
    await last.scrollIntoViewIfNeeded();
    const box = await boxOf(last);
    expect(box.y).toBeGreaterThanOrEqual(scroller.y);
    expect(box.y + box.height).toBeLessThanOrEqual(keyboardTop);
  });

  test("Browse all stands on it, down to its last computer", async ({
    page,
  }) => {
    await openHistory(page, "");
    await openAllComputers(page);
    const sheet = page.getByRole("dialog", { name: "Filters" });
    await sheet.getByPlaceholder("Search computers").focus();
    await raiseKeyboard(page);

    const box = await boxOf(sheet);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(keyboardTop);
    const last = sheet.getByRole("option").last();
    await last.scrollIntoViewIfNeeded();
    const lastBox = await boxOf(last);
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(keyboardTop);
  });

  for (const { place, title } of [
    { place: "in the middle of the list", title: LONG_TITLE },
    { place: "at its end", title: "Older task 8" },
  ]) {
    test(`the title being renamed ${place} stays above it`, async ({
      page,
    }) => {
      await openHistory(page, "");
      await swipeRowOpen(page, title);
      await page
        .getByRole("button", { name: `More actions for ${title}` })
        .tap();
      await page.getByRole("menuitem", { name: "Rename" }).tap();
      const field = page.getByRole("textbox", { name: `Rename ${title}` });
      await expect(field).toBeFocused();
      const before = await boxOf(field);
      expect(before.y).toBeGreaterThan(keyboardTop);
      await raiseKeyboard(page);

      const scroller = await boxOf(page.getByTestId("mobile-history-scroller"));
      const box = await boxOf(field);
      expect(box.y).toBeGreaterThanOrEqual(scroller.y);
      expect(box.y + box.height).toBeLessThanOrEqual(keyboardTop);
    });
  }
});

test.describe("a heading", () => {
  test.use({ viewport: { width: 390, height: 640 } });

  test("stays on top of the rows and their checkboxes while they scroll", async ({
    page,
  }) => {
    await openHistory(page, "");
    await holdToSelect(page);
    const scroller = page.getByTestId("mobile-history-scroller");
    const heading = page.getByRole("heading", { name: "Pinned" });
    const top = await boxOf(scroller);

    // Past the notice over the list, to the middle of a pinned row.
    await scroller.evaluate((element) => element.scrollTo(0, 130));
    await nextFrames(page, 2);

    const drawn = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest("li")?.textContent,
      // Where a checkbox passes under it.
      { x: top.x + 22, y: top.y + 12 },
    );
    expect(drawn).toBe("Pinned");
    expect((await boxOf(heading)).y).toBeGreaterThanOrEqual(top.y);
  });

  test("is not text a finger can select", async ({ page }) => {
    await openHistory(page, "");
    await page.getByRole("heading", { name: "Pinned" }).dblclick();
    expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
  });
});

test.describe("a hold on a row's icon", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // With four pinned tasks the list moves by next to nothing, so the row's new
  // checkbox comes to stand under the finger and gets the click.
  test("leaves the row picked", async ({ page }) => {
    await openHistory(page, "pinned=4");
    await holdRow(page, "Release Bot", 14);

    await expect(
      page.getByRole("checkbox", { name: "Select Release Bot" }),
    ).toBeChecked();
  });
});

test.describe("in a narrow window on a laptop with a touch screen", () => {
  test.use({ isMobile: false, viewport: { width: 390, height: 844 } });

  test("an open tray keeps the whole of Delete under the mouse", async ({
    page,
  }) => {
    await openHistory(page, "stakes=on");
    await swipeOpen(page);
    const remove = await boxOf(
      page.getByRole("button", { name: `Delete ${TITLE}` }),
    );

    await page.mouse.click(
      remove.x + remove.width - 8,
      remove.y + remove.height / 2,
    );

    await expect(
      page.getByRole("alertdialog", { name: `Delete "${TITLE}"?` }),
    ).toBeVisible();
  });
});

for (const theme of ["dark", "light"] as const) {
  test.describe(`a row's menu in ${theme}`, () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("offers Task and Factory as its type, Factory marked System and wholly on screen", async ({
      page,
    }, testInfo) => {
      await openHistory(page, `theme=${theme}`);
      await openMore(page);

      const menu = page.getByRole("menu");
      await expect(
        menu.getByRole("menuitemradio", { name: "Task" }),
      ).toBeVisible();
      const factory = menu.getByRole("menuitemradio", { name: /Factory/ });
      await expect(factory).toContainText("System");
      await expect(factory).toBeInViewport({ ratio: 1 });

      await page.screenshot({
        path: testInfo.outputPath(`history-factory-phone-${theme}.png`),
      });
    });
  });
}
