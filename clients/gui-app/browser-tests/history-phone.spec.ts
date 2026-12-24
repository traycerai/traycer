import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

/**
 * History on a phone, under a finger. The fixture is the real panel below a
 * header that holds its "⋯"; only the computer's answers are made up.
 */

/** A task the list shows with and without `?filters=on`. */
const TITLE = "VAPT Remediation for SOC2";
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

/** Swipes the task's row left, as far as it takes to leave its tray open. */
async function swipeOpen(page: Page): Promise<void> {
  const row = page.getByTestId("epics-list-row").filter({ hasText: TITLE });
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

/** Holds a row until it starts selecting. */
async function holdToSelect(page: Page): Promise<void> {
  const row = page.getByTestId("epics-list-row").filter({ hasText: TITLE });
  await row.scrollIntoViewIfNeeded();
  const box = await boxOf(row);
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + 80, y: box.y + box.height / 2 }],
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

/**
 * Every control on screen that a finger cannot hit over 44 × 44 px, found by
 * walking out from its centre until something else is hit. One cut off by the
 * edge of a scroller is left out: scrolling brings it in whole.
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
      const hits = (atX: number, atY: number): boolean => {
        const hit = document.elementFromPoint(atX, atY);
        return hit !== null && element.contains(hit);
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
  readonly show: (page: Page) => Promise<void>;
}

const SURFACES: ReadonlyArray<Surface> = [
  { name: "the list", show: settled },
  { name: "an open tray", show: swipeOpen },
  { name: "a row's menu", show: openMore },
  {
    name: "the header's menu",
    show: async (page) => {
      await page.getByRole("button", { name: "History actions" }).tap();
      await expect(page.getByRole("menu")).toBeVisible();
      await settled(page);
    },
  },
  { name: "selecting", show: holdToSelect },
  { name: "the Filters sheet", show: openFilters },
  {
    name: "the sheet's Sort panel",
    show: async (page) => {
      await openFilters(page);
      await page.getByRole("button", { name: /^Sort/ }).tap();
      await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
      await settled(page);
    },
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
        await openHistory(page, "filters=on");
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
      await openHistory(page, "");
      await swipeOpen(page);
      const row = page.getByTestId("epics-list-row").filter({ hasText: TITLE });
      const title = await boxOf(row.getByText(TITLE, { exact: true }));
      const tray = await boxOf(row.getByTestId("epics-list-row-tray"));

      expect(title.x + title.width).toBeLessThanOrEqual(tray.x);
      // Room for the first word or two.
      expect(title.width).toBeGreaterThanOrEqual(80);
    });
  });
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 667, height: 375 },
]) {
  test.describe(`over a home indicator at ${String(viewport.width)} × ${String(viewport.height)}`, () => {
    test.use({ viewport });

    test("keeps the Filters sheet's button above it", async ({ page }) => {
      await openHistory(page, `inset=${String(INSET_PX)}`);
      await openFilters(page);
      const button = await boxOf(
        page.getByRole("button", { name: "Show tasks" }),
      );

      expect(button.y + button.height).toBeLessThanOrEqual(
        viewport.height - INSET_PX,
      );
    });

    test("keeps the selection bar's buttons above it", async ({ page }) => {
      await openHistory(page, `inset=${String(INSET_PX)}`);
      await holdToSelect(page);

      for (const name of ["Sweep worktrees", "Delete"]) {
        const button = await boxOf(
          page.getByRole("button", { name, exact: true }),
        );
        expect(button.y + button.height).toBeLessThanOrEqual(
          viewport.height - INSET_PX,
        );
      }
    });
  });
}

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
