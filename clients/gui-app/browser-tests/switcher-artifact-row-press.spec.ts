import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";
import { fixture, nextFrames, type Point } from "./support/fixtures.ts";

interface ArtifactRowsWindow extends Window {
  __artifactRowsProbe?: {
    readonly openArtifactIds: () => ReadonlyArray<string>;
  };
}

const VIEWPORT = { width: 390, height: 844 };
const EXPECTED_ENTRIES = [
  "Export as Markdown",
  "Export as PDF",
  "Rename",
  "Delete",
];

function row(page: Page, id: string): Locator {
  return page.getByTestId(`switcher-artifact-row-${id}`);
}

function menu(page: Page): Locator {
  return page.getByRole("menu");
}

async function openFixture(page: Page, app: boolean): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  await page.goto(`${fixture("switcher-artifact-rows")}${app ? "?app=1" : ""}`);
  await expect(page.getByTestId("mobile-tab-switcher-sheet")).toBeVisible();
  await page.waitForFunction(
    () => (window as ArtifactRowsWindow).__artifactRowsProbe !== undefined,
  );
  await expect(row(page, "note-1")).toBeVisible();
  await nextFrames(page, 4);
}

async function pointOf(target: Locator): Promise<Point> {
  const bounds = await target.boundingBox();
  if (bounds === null) throw new Error(`${target.toString()} has no bounds`);
  return {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2),
  };
}

async function touchStart(page: Page, point: Point): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: point.x, y: point.y }],
  });
  return cdp;
}

async function touchEnd(cdp: CDPSession): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await cdp.detach();
}

async function tap(page: Page, point: Point): Promise<void> {
  const cdp = await touchStart(page, point);
  await touchEnd(cdp);
}

async function holdRow(page: Page, id: string): Promise<CDPSession> {
  const cdp = await touchStart(page, await pointOf(row(page, id)));
  await expect(menu(page)).toBeVisible();
  return cdp;
}

async function moveTouch(
  cdp: CDPSession,
  from: Point,
  step: Point,
): Promise<void> {
  for (let count = 1; count <= 8; count += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: from.x + count * step.x, y: from.y + count * step.y }],
    });
  }
}

/** Frames that outlast the 700 ms hold, the finger still down. */
const FRAMES_PAST_HOLD = 60;

async function expectMenuEntries(page: Page): Promise<void> {
  await expect(menu(page).getByRole("menuitem")).toHaveText(EXPECTED_ENTRIES);
}

async function openArtifactIds(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(
    () =>
      (window as ArtifactRowsWindow).__artifactRowsProbe?.openArtifactIds() ??
      [],
  );
}

test.describe("touch artifact row menus", () => {
  test.use({ viewport: VIEWPORT, hasTouch: true });

  test("a hold opens the ordered menu, and lifting keeps it open without opening the artifact", async ({
    page,
  }) => {
    await openFixture(page, true);
    const cdp = await holdRow(page, "note-1");
    await expectMenuEntries(page);
    expect(await openArtifactIds(page)).toEqual([]);

    await touchEnd(cdp);

    await expect(menu(page)).toBeVisible();
    expect(await openArtifactIds(page)).toEqual([]);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.closest('[role="menu"]') !== null,
        ),
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await tap(page, await pointOf(row(page, "note-1")));
    await expect.poll(() => openArtifactIds(page)).toEqual(["note-1"]);
  });

  test("after a hold and lift, tapping Rename opens the artifact rename dialog", async ({
    page,
  }) => {
    await openFixture(page, true);
    const cdp = await holdRow(page, "note-1");
    await touchEnd(cdp);
    const rename = menu(page).getByRole("menuitem", { name: "Rename" });
    await expect(rename).toBeVisible();
    await tap(page, await pointOf(rename));
    await expect(
      page.getByRole("dialog", { name: "Rename artifact" }),
    ).toBeVisible();
  });

  test("scrolling the list opens no row menu, however long the finger stays down", async ({
    page,
  }) => {
    await openFixture(page, true);
    const scroller = page.getByRole("tree", { name: "Task artifacts tree" });
    const start = await pointOf(row(page, "note-1"));
    const cdp = await touchStart(page, start);
    await moveTouch(cdp, start, { x: 0, y: -24 });
    await expect
      .poll(() => scroller.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);
    await nextFrames(page, FRAMES_PAST_HOLD);
    await expect(menu(page)).toHaveCount(0);
    await touchEnd(cdp);
  });

  test("dragging the panel opens no row menu, however long the finger stays down", async ({
    page,
  }) => {
    await openFixture(page, true);
    const sheet = page.getByTestId("mobile-tab-switcher-sheet");
    const start = await pointOf(row(page, "note-1"));
    const atRest = (await sheet.boundingBox())?.x ?? 0;
    const cdp = await touchStart(page, start);
    await moveTouch(cdp, start, { x: 6, y: 0 });
    await expect
      .poll(async () => (await sheet.boundingBox())?.x ?? 0)
      .toBeGreaterThan(atRest + 20);
    await nextFrames(page, FRAMES_PAST_HOLD);
    await expect(menu(page)).toHaveCount(0);
    await touchEnd(cdp);
  });

  test("a finger that opened the menu does not drag the panel", async ({
    page,
  }) => {
    await openFixture(page, true);
    const sheet = page.getByTestId("mobile-tab-switcher-sheet");
    const atRest = await sheet.boundingBox();
    const start = await pointOf(row(page, "note-1"));
    const cdp = await holdRow(page, "note-1");
    await moveTouch(cdp, start, { x: 12, y: 0 });
    await nextFrames(page, 4);
    expect(await sheet.boundingBox()).toEqual(atRest);
    await touchEnd(cdp);
    await expect(menu(page)).toBeVisible();
  });

  test("touch rows have a one-pixel keyboard trigger and no painted ellipsis", async ({
    page,
  }) => {
    await openFixture(page, true);
    const trigger = page.getByTestId("switcher-more-note-1");
    await expect(trigger).toHaveAttribute(
      "aria-label",
      "Actions for Meeting notes 1",
    );
    await expect(trigger).toBeVisible();
    expect(await trigger.locator("svg").count()).toBe(0);
    const bounds = await trigger.boundingBox();
    expect(bounds?.width).toBe(1);
  });

  test("a focused row opens its menu with Shift+F10", async ({ page }) => {
    await openFixture(page, true);
    await row(page, "note-1").focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu(page)).toBeVisible();
    await expectMenuEntries(page);
  });

  test("after a hold, overlay dismissal leaves no row ring; Tab onto the trigger paints it", async ({
    page,
  }) => {
    await openFixture(page, true);
    const cdp = await holdRow(page, "note-1");
    await touchEnd(cdp);
    const rowButton = row(page, "note-1");
    const rowContainer = rowButton.locator("xpath=../..");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.closest('[role="menu"]') !== null,
        ),
      )
      .toBe(true);
    await tap(page, { x: 30, y: 820 });
    await expect(menu(page)).toHaveCount(0);
    const trigger = page.getByTestId("switcher-more-note-1");
    await expect(trigger).toBeFocused();
    const ringAfterDismiss = await rowContainer.evaluate(
      (element) => getComputedStyle(element).boxShadow,
    );
    expect(ringAfterDismiss).toBe("none");

    await rowButton.focus();
    await page.keyboard.press("Tab");
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("data-row-press-trigger", "ring");
    const ringAfterTab = await rowContainer.evaluate(
      (element) => getComputedStyle(element).boxShadow,
    );
    expect(ringAfterTab).not.toBe("none");
  });
});

test.describe("mouse artifact row menu affordance", () => {
  test.use({ viewport: VIEWPORT, hasTouch: false });

  test("shows the ellipsis trigger with a mouse", async ({ page }) => {
    await openFixture(page, false);
    const trigger = page.getByTestId("switcher-more-note-1");
    await expect(trigger).toHaveAttribute(
      "aria-label",
      "Actions for Meeting notes 1",
    );
    await expect(trigger).toBeVisible();
    expect(await trigger.locator("svg").count()).toBeGreaterThan(0);
    expect((await trigger.boundingBox())?.width).toBeGreaterThan(1);
  });
});
