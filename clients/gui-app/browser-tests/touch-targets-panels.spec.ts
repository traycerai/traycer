import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { boxRect, hitAreaOf, overlaps, type Rect } from "./support/hit-area.ts";
import { waitForFiniteAnimations } from "./support/layout-editor/waits.ts";
import { anyOverlap } from "./support/tree-measure.ts";

// The small controls of the phone's panels take a tap within 44 by 44 points
// on touch, without reaching into each other, and keep their size under a
// mouse. Hit areas and hit testing are the claims, so a real browser.

const MIN_TOUCH_PX = 43.5;

// The app's default text size and a smaller one it allows: a size given in rem
// shrinks with the text, so it can be 44 at one and short at the other.
// `gapPx` is the least space between Add and the bin.
const TEXT_SIZES = [
  { textPx: 15, gapPx: 7 },
  { textPx: 12, gapPx: 5.5 },
];

async function expectTextSize(page: Page, textPx: number): Promise<void> {
  await expect(page.locator("html")).toHaveCSS(
    "font-size",
    `${String(textPx)}px`,
  );
}

async function openPanel(
  page: Page,
  panel: string,
  textPx: number,
): Promise<void> {
  await page.goto(
    `${fixture("finger-sized-panels")}?panel=${panel}&text=${String(textPx)}`,
  );
  await expectTextSize(page, textPx);
}

/**
 * Resolves once the panel the control is in has slid into place. The panel is
 * drawn off the screen first and may start to move only later, so its
 * animations alone do not tell.
 */
async function atRest(control: Locator): Promise<void> {
  await control.click({ trial: true });
}

/** The Resources panel, open, on the page that carries it. */
async function openResources(page: Page, textPx: number): Promise<Locator> {
  await page.goto(fixture("popover-scroll-cap"));
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${String(size)}px`;
  }, textPx);
  await page.locator("header button").click();
  const panel = page.getByRole("dialog", { name: "Resources" });
  await expect(panel).toBeVisible();
  await waitForFiniteAnimations(page);
  await expectTextSize(page, textPx);
  return panel;
}

/**
 * How wide and high a press finds the control, walking out from its centre
 * until another thing answers. A hit area cut short by an edge or a neighbour
 * counts only as far as it is reached.
 */
function reachOf(
  control: Locator,
): Promise<{ readonly width: number; readonly height: number }> {
  return control.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const walk = (dx: number, dy: number): number => {
      const step = 0.5;
      let far = 0;
      while (far < 200) {
        const hit = document.elementFromPoint(
          x + dx * (far + step),
          y + dy * (far + step),
        );
        if (hit === null || !node.contains(hit)) break;
        far += step;
      }
      return far;
    };
    return {
      width: walk(-1, 0) + walk(1, 0),
      height: walk(0, -1) + walk(0, 1),
    };
  });
}

/**
 * Checks that a finger reaches the control across 44 by 44, and returns its
 * hit area, to hold against its neighbours'.
 */
async function fingerSizedArea(control: Locator): Promise<Rect> {
  await expect(control).toBeVisible();
  const reach = await reachOf(control);
  expect(reach.width, String(control)).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  expect(reach.height, String(control)).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  return hitAreaOf(control);
}

/** The Resources rows of the page's processes, top to bottom. */
function workerRows(panel: Locator): Locator {
  return panel.locator("div.group").filter({ hasText: "worker-" });
}

/** The area neither starts above the box nor ends below it. */
function expectWithin(area: Rect, box: Rect): void {
  expect(area.y).toBeGreaterThanOrEqual(box.y - 0.5);
  expect(area.y + area.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
}

/** Each of the rows is at least a finger high. */
async function expectFingerHigh(rows: Locator): Promise<void> {
  await expect(rows.first()).toBeVisible();
  await waitForFiniteAnimations(rows.page());
  for (const row of await rows.all()) {
    expect((await boxRect(row)).height, String(row)).toBeGreaterThanOrEqual(
      MIN_TOUCH_PX,
    );
  }
}

const TOUCH_PHONE = {
  viewport: { width: 360, height: 780 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 1,
};

test.describe("on a touch phone at 10px text", () => {
  test.use(TOUCH_PHONE);

  test("the Usage limits eye is finger-sized beside the navigation rail", async ({
    page,
  }) => {
    await page.goto(`${fixture("provider-rows-overflow")}?panel=usage&text=10`);
    await expectTextSize(page, 10);
    const eye = page.getByTestId("rate-limit-profile-status-bar-eye");
    await atRest(eye);
    await waitForFiniteAnimations(page);
    await fingerSizedArea(eye);
  });
});

for (const textPx of [10, 12, 15]) {
  test.describe(`History on a touch phone at ${String(textPx)}px text`, () => {
    test.use(TOUCH_PHONE);

    test("the History worktree group checkbox is finger-sized and clear of its disclosure", async ({
      page,
    }) => {
      await openPanel(page, "delete", textPx);
      const group = page.getByTestId("delete-tasks-worktree-group-checkbox");
      await atRest(group);
      const area = await fingerSizedArea(group);
      const disclosure = page
        .getByTestId("delete-tasks-worktree-cleanup")
        .getByRole("button");
      expect(overlaps(area, await fingerSizedArea(disclosure))).toBe(false);
    });
  });
}

for (const { textPx, gapPx } of TEXT_SIZES) {
  test.describe(`on a touch phone at ${String(textPx)}px text`, () => {
    test.use(TOUCH_PHONE);

    test("the folder panel's buttons are finger-sized, apart and inside their own rows", async ({
      page,
    }) => {
      await openPanel(page, "folders", textPx);
      const rows = page.getByTestId("recent-workspace-row");
      await expect(rows).toHaveCount(4);
      await atRest(rows.first().getByRole("button").first());

      const areas: Rect[] = [];
      for (const row of await rows.all()) {
        const box = await boxRect(row);
        const inRow: Rect[] = [];
        for (const button of await row.getByRole("button").all()) {
          const area = await fingerSizedArea(button);
          expectWithin(area, box);
          const before = inRow.at(-1);
          if (before !== undefined) {
            expect(area.x - (before.x + before.width)).toBeGreaterThanOrEqual(
              gapPx,
            );
          }
          inRow.push(area);
        }
        areas.push(...inRow);
      }
      // Add and the bin on three rows; Retry, Locate and the bin on the failed one.
      expect(areas).toHaveLength(9);
      expect(anyOverlap(areas)).toBe(false);
    });

    test("a press in the gap beside Add forgets no folder", async ({
      page,
    }) => {
      await openPanel(page, "folders", textPx);
      const rows = page.getByTestId("recent-workspace-row");
      await expect(rows).toHaveCount(4);
      await atRest(rows.first().getByRole("button").first());
      const row = rows.first();
      const add = await hitAreaOf(row.getByRole("button", { name: /^Add/ }));

      // In the gap's half beside Add. The browser hands a press in the gap to
      // the nearer button, so one in the other half is the bin's.
      await page.touchscreen.tap(add.x + add.width + 2, add.y + add.height / 2);
      await nextFrames(page, 4);
      await expect(rows).toHaveCount(4);

      // The bin does forget, so presses do land on this page.
      await row.getByRole("button", { name: /^Forget/ }).tap();
      await expect(rows).toHaveCount(3);
    });

    test("the computer list's Refresh and Close are finger-sized and apart", async ({
      page,
    }) => {
      await openPanel(page, "computers", textPx);
      await expect(page.getByRole("option")).toHaveCount(3);
      const refreshHosts = page.getByRole("button", { name: "Refresh hosts" });
      await atRest(refreshHosts);

      const refresh = await fingerSizedArea(refreshHosts);
      const close = await fingerSizedArea(
        page.getByRole("button", { name: "Close picker" }),
      );

      expect(overlaps(refresh, close)).toBe(false);
    });

    test("Resources' Sort and Stop are finger-sized, in rows a finger high", async ({
      page,
    }) => {
      const panel = await openResources(page, textPx);
      const sort = await fingerSizedArea(
        panel.getByRole("button", { name: "Sort resource rows" }),
      );
      const select = await hitAreaOf(
        panel.getByRole("button", { name: "Select processes to kill" }),
      );
      const search = await boxRect(panel.locator('[data-slot="input-group"]'));
      expect(overlaps(sort, search)).toBe(false);

      const areas = [sort, select];
      for (const number of ["01", "02", "03"]) {
        const stop = panel.getByRole("button", {
          name: new RegExp(`^(Stop|Kill) .*worker-${number}`),
        });
        // Without a hover, which a finger does not have.
        await expect(stop).toHaveCSS("opacity", "1");
        areas.push(await fingerSizedArea(stop));
      }
      expect(anyOverlap(areas)).toBe(false);
      await expectFingerHigh(workerRows(panel));
    });

    test("a waiting Stop's Confirm and Cancel take taps only within their own row", async ({
      page,
    }) => {
      const panel = await openResources(page, textPx);
      const row = workerRows(panel).nth(0);
      await row.getByRole("button", { name: /^(Stop|Kill) / }).tap();
      const confirm = panel.getByRole("button", {
        name: /^Confirm (stop|kill) /,
      });
      await expect(confirm).toBeVisible();
      await waitForFiniteAnimations(page);

      const drawn = await boxRect(
        panel.locator("[data-resource-confirmation]"),
      );
      expectWithin(drawn, await boxRect(row));
      for (const button of [
        confirm,
        panel.getByRole("button", { name: /^Keep .* running/ }),
      ]) {
        expect((await reachOf(button)).height).toBeGreaterThanOrEqual(
          MIN_TOUCH_PX,
        );
        expectWithin(await hitAreaOf(button), drawn);
      }
    });

    test("the theme list's rows are a finger high", async ({ page }) => {
      await openPanel(page, "themes", textPx);
      await page
        .getByRole("button", { name: "Light theme", exact: true })
        .tap();

      await expectFingerHigh(page.getByRole("option"));
    });

    test("the shell list's rows and Add this shell are finger-sized", async ({
      page,
    }) => {
      await openPanel(page, "shells", textPx);
      await page.getByRole("button").first().tap();
      await expectFingerHigh(page.getByRole("option"));

      const path = page.getByRole("textbox", { name: "Add a shell by path" });
      await path.fill("/bin/nu");
      const add = await fingerSizedArea(
        page.getByRole("button", { name: "Add this shell" }),
      );
      expect(overlaps(add, await boxRect(path))).toBe(false);
    });

    test("the diff settings' rows and gutter choices are a finger high", async ({
      page,
    }) => {
      await openPanel(page, "diff", textPx);
      await page.getByRole("button", { name: "Diff settings" }).tap();

      await expectFingerHigh(page.locator('[data-slot="label"]'));
      await expectFingerHigh(
        page.getByRole("button", { name: "Open in editor" }),
      );

      const gutterRow = page.getByText("Gutter marks").locator("xpath=..");
      await expectFingerHigh(gutterRow);
      const row = await boxRect(gutterRow);
      const choices = page.getByRole("radio");
      await expect(choices).toHaveCount(3);
      for (const choice of await choices.all()) {
        expect((await reachOf(choice)).height).toBeGreaterThanOrEqual(
          MIN_TOUCH_PX,
        );
        expectWithin(await hitAreaOf(choice), row);
      }
    });
  });
}

test.describe("with a mouse", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the folder panel's buttons keep their size and distance, and Stop waits for a hover", async ({
    page,
  }) => {
    await openPanel(page, "folders", 15);
    const row = page.getByTestId("recent-workspace-row").first();
    await expect(row).toBeVisible();
    await waitForFiniteAnimations(page);
    const add = await hitAreaOf(row.getByRole("button", { name: /^Add/ }));
    const bin = await hitAreaOf(row.getByRole("button", { name: /^Forget/ }));

    // At 15px: a 22.5px Add, a 26.25px bin, under 2px between them.
    expect(Math.abs(add.height - 22.5)).toBeLessThanOrEqual(1);
    expect(add.width).toBeLessThan(MIN_TOUCH_PX);
    expect(Math.abs(bin.width - 26.25)).toBeLessThanOrEqual(1);
    expect(Math.abs(bin.height - 26.25)).toBeLessThanOrEqual(1);
    expect(Math.abs(bin.x - (add.x + add.width) - 1.875)).toBeLessThanOrEqual(
      1,
    );

    const panel = await openResources(page, 15);
    const stop = panel.getByRole("button", {
      name: /^(Stop|Kill) .*worker-01/,
    });
    await expect(stop).toHaveCSS("opacity", "0");
    await panel.getByText("worker-01").first().hover();
    await expect(stop).toHaveCSS("opacity", "1");
  });
});
