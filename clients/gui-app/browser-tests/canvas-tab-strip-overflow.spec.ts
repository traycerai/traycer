import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// The epic canvas tile's VS Code-style tab strip (`TabStrip`,
// `src/components/epic-canvas/canvas/tab-strip.tsx`): a fixed h-9 tab item used
// to overflow the scroller's real 35px row by 1px, and because an
// `overflow-x-auto` scroller computes `overflow-y` to `auto`, a vertical mouse
// wheel over the strip - when there is no HORIZONTAL overflow, so
// `useHorizontalWheelScroll` returns early without `preventDefault()` - fell
// through to the browser's own native scroll-on-wheel action, which scrolled
// that 1px of vertical slack: the active tab's top accent bar and label
// wobbled up and down by a pixel. The fix drops the tab item's fixed height
// (it now stretches to the scroller's row) and adds `pt-px` so the icon/title
// sit on the same 18px centre line the old, clipped h-9 tab drew them on.
//
// jsdom cannot answer any of this. It lays nothing out, so `scrollHeight` and
// `clientHeight` are always 0 and "does this row have 1px of vertical
// overflow" has no answer there; and jsdom's `fireEvent.wheel` is a synthetic
// event with no native default action behind it, so it can never reach the
// mechanism the bug actually lived in - the BROWSER choosing which axis to
// scroll when a synthetic handler declines to call `preventDefault()`. Only a
// real layout engine plus a real, trusted wheel event can tell a 35px row with
// zero vertical slack apart from one with 1px of it.
//
// It also covers a second, narrower regression in the same fixed-height fix:
// `TabStripDropIndicator` (the vertical drop line a strip drag renders inside
// the hovered tab) was `inset-y-1` on the old fixed 36px tab, spanning
// 4px-32px from the tab's top; on the now-35px tab that same `inset-y-1`
// spans only 4px-31px, a 1px visible shrink. The fix reclaims it with
// `top-1 bottom-0.75`, and the drop-indicator test seeds a drop preview via
// the fixture's `?dropIndex=` param and measures the indicator back to
// 4px-32px.

const STRIP = '[data-testid="tab-strip"]';
const SCROLLER = '[data-testid="tab-strip-end"]';
const DROP_INDICATOR = '[data-testid="tab-strip-drop-indicator"]';
// Wide enough that a single ~100px blank tab never overflows it, narrow
// enough that twenty of them comfortably do.
const VIEWPORT_WIDTH_PX = 640;
const VIEWPORT_HEIGHT_PX = 200;
// Enough blank tabs to overflow `VIEWPORT_WIDTH_PX` several times over -
// twenty blank tabs at ~100px each is ~2000px of content in a 640px strip.
const OVERFLOW_TAB_COUNT = 20;
// Vertical wheel notches, dispatched as a real trusted wheel event - see the
// header for why this cannot be `fireEvent.wheel`.
const WHEEL_DELTA_PX = 120;
// "Look preserved" baseline: where the icon and title centres sat on the
// pre-fix layout (tab item `h-9`, no `pt-px`), measured by reverting
// `tab-strip.tsx` to it and running this driver. The fixed layout measures the
// same, so the fix moved nothing; a change here is a visible change.
const EXPECTED_ICON_CENTER_Y_FROM_STRIP_TOP_PX = 18;
const EXPECTED_TITLE_CENTER_Y_FROM_STRIP_TOP_PX = 18;
// Drop-indicator baseline: where `inset-y-1` placed the line on the old fixed
// 36px tab (4px from the top, 32px from the top - a 28px-tall line). The
// 35px tab's `top-1 bottom-0.75` fix reclaims exactly this span.
const EXPECTED_DROP_INDICATOR_TOP_FROM_TAB_TOP_PX = 4;
const EXPECTED_DROP_INDICATOR_BOTTOM_FROM_TAB_TOP_PX = 32;

declare global {
  interface Window {
    __tileStripActions: {
      selected: string | null;
      opened: number;
      consumed: number;
      consumedChatId: string | null;
      closed: string | null;
    };
    __removeTile: (id: string) => void;
  }
}

test.use({
  viewport: { width: VIEWPORT_WIDTH_PX, height: VIEWPORT_HEIGHT_PX },
  deviceScaleFactor: 1,
});

test("task and ordinary panes keep equal tab-strip height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const theme of ["light", "dark"]) {
    const heights = [];
    const accents = [];
    for (const taskPane of [false, true]) {
      await page.goto(
        `${fixture("canvas-tab-strip-overflow")}?tabs=1&kind=chat&taskPane=${taskPane ? "1" : "0"}`,
      );
      await page.addStyleTag({
        content:
          "*, *::before, *::after { transition: none !important; animation: none !important; }",
      });
      await page.evaluate((mode) => {
        document.documentElement.style.fontSize = "20px";
        document.documentElement.classList.toggle("dark", mode === "dark");
      }, theme);
      await nextFrames(page, 2);
      const strip = page.locator(STRIP);
      await expect(strip).toBeVisible();
      const box = await strip.boundingBox();
      const accent = await page.getByTestId("tab-active-accent").boundingBox();
      if (box === null || accent === null)
        throw new Error("Missing tab strip or active line");
      const visibleTitle = page.locator(
        `${STRIP} [role="tab"] span[aria-hidden="true"] > span.truncate`,
      );
      const titleFits = await visibleTitle.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      );
      expect(titleFits).toBe(true);
      heights.push(box.height);
      accents.push(accent.height);
      await page.screenshot({
        path: test
          .info()
          .outputPath(
            `${theme}-${taskPane ? "task" : "ordinary"}-pane-strip.png`,
          ),
      });
    }
    expect(heights[0]).toBe(heights[1]);
    expect(accents[0]).toBeGreaterThan(0);
    expect(accents[0]).toBe(accents[1]);
  }
});

test("reveals hidden tile tabs and opens a new tab on desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=20&kind=chat`);
  const hidden = page.getByTestId("hidden-tile-tabs");
  await expect(hidden).toBeVisible();
  const count = Number(await hidden.textContent());
  expect(count).toBeGreaterThan(0);
  await hidden.click();
  const chooser = page.getByRole("dialog");
  await expect(
    chooser.getByRole("combobox", { name: "Search hidden tabs" }),
  ).toBeVisible();
  await expect(chooser.getByRole("option")).toHaveCount(count);
  const selectedRow = chooser.locator(
    '[data-slot="command-item"][data-selected="true"]',
  );
  await expect(selectedRow).toHaveCSS("outline-style", "none");
  await expect(selectedRow).toHaveCSS("background-color", /0\.14\)$/);
  await page.screenshot({
    path: test.info().outputPath("hidden-tile-tabs.png"),
  });
  await chooser.getByRole("option", { name: "Chat 19" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__tileStripActions.selected))
    .toBe("fixture-chat-inst-19");
  expect(await page.evaluate(() => window.__tileStripActions.consumed)).toBe(1);
  expect(
    await page.evaluate(() => window.__tileStripActions.consumedChatId),
  ).toBe("fixture-chat-19");
  await expect(
    page.getByTestId("tab-item-fixture-chat-inst-19"),
  ).toHaveAttribute("aria-selected", "true");
  await page.locator(SCROLLER).evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect
    .poll(() =>
      page.locator(SCROLLER).evaluate((element) => element.scrollLeft),
    )
    .toBeGreaterThan(0);
  await hidden.click();
  await expect(chooser.getByRole("option", { name: "Chat 0" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  expect(await page.evaluate(() => window.__tileStripActions.opened)).toBe(1);
});

test("a retired hidden chat cannot be selected or marked read", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=20&kind=chat`);
  await page.getByTestId("hidden-tile-tabs").click();
  const option = page.getByRole("option", { name: "Chat 19" });
  await expect(option).toBeVisible();
  await option.evaluate((element) => {
    window.__removeTile("fixture-chat-inst-19");
    if (!(element instanceof HTMLElement))
      throw new Error("Expected an option");
    element.click();
  });
  expect(
    await page.evaluate(() => window.__tileStripActions.selected),
  ).toBeNull();
  expect(await page.evaluate(() => window.__tileStripActions.consumed)).toBe(0);
  await expect(
    page.getByTestId("tab-item-fixture-chat-inst-0"),
  ).toHaveAttribute("aria-selected", "true");
});

test("keyboard selection reveals the already-active hidden tab", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=20&kind=chat`);
  const scroller = page.locator(SCROLLER);
  await scroller.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await nextFrames(page, 4);
  await page.getByTestId("hidden-tile-tabs").click();
  const search = page.getByRole("combobox", { name: "Search hidden tabs" });
  await search.fill("Chat 0");
  await expect(page.getByRole("option", { name: /^Chat 0/ })).toBeVisible();
  await page.keyboard.press("Enter");
  const active = page.getByTestId("tab-item-fixture-chat-inst-0");
  await expect(active).toBeFocused();
  const [tabBox, scrollBox] = await Promise.all([
    active.boundingBox(),
    scroller.boundingBox(),
  ]);
  if (tabBox === null || scrollBox === null)
    throw new Error("Missing tab bounds");
  expect(tabBox.x).toBeGreaterThanOrEqual(scrollBox.x - 1);
  expect(tabBox.x + tabBox.width).toBeLessThanOrEqual(
    scrollBox.x + scrollBox.width + 1,
  );
  expect(
    await page.evaluate(() => window.__tileStripActions.consumedChatId),
  ).toBe("fixture-chat-0");
});

test("a revealed preview can be promoted and closed on its real tab", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=20&kind=chat`);
  const scroller = page.locator(SCROLLER);
  await scroller.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await nextFrames(page, 4);
  await page.getByTestId("hidden-tile-tabs").click();
  await page
    .getByRole("combobox", { name: "Search hidden tabs" })
    .fill("Chat 0");
  await page.keyboard.press("Enter");
  const tab = page.getByTestId("tab-item-fixture-chat-inst-0");
  await expect(tab).toHaveAttribute("data-preview", "true");
  await tab.dblclick();
  await expect(tab).toHaveAttribute("data-preview", "false");
  await page.getByTestId("tab-close-fixture-chat-inst-0").click();
  expect(await page.evaluate(() => window.__tileStripActions.closed)).toBe(
    "fixture-chat-inst-0",
  );
  await expect(tab).toHaveCount(0);
});

test("hidden tab search ignores IDs and follows live titles in a long list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=150&kind=chat`);
  const trigger = page.getByTestId("hidden-tile-tabs");
  await expect(trigger).toContainText("99+");
  await expect(trigger).toHaveAccessibleDescription(/hidden tabs/);
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Hidden tabs" });
  const search = dialog.getByRole("combobox", { name: "Search hidden tabs" });
  await search.fill("fixture-chat-inst-149");
  await expect(dialog.getByRole("option")).toHaveCount(0);
  await search.fill("Chat 149");
  await expect(dialog.getByRole("option", { name: "Chat 149" })).toBeVisible();
  await page
    .getByTestId("tab-item-fixture-chat-inst-149")
    .evaluate((element) => {
      element.setAttribute("data-tab-title", "Updated delivery notes");
    });
  await nextFrames(page, 3);
  await search.fill("Updated delivery");
  await expect(
    dialog.getByRole("option", { name: "Updated delivery notes" }),
  ).toBeVisible();
});

test("an open hidden-tabs portal closes across the desktop breakpoint", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=20&kind=chat`);
  await page.getByTestId("hidden-tile-tabs").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("closing the last hidden list by clicking outside keeps that focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=10&kind=chat`);
  await page.getByTestId("hidden-tile-tabs").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.setViewportSize({ width: 2400, height: 900 });
  await nextFrames(page, 4);
  const outside = page.getByRole("button", { name: "New tab", exact: true });
  await outside.click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(outside).toBeFocused();
});

interface StripState {
  readonly scroller: {
    readonly scrollHeight: number;
    readonly clientHeight: number;
    readonly scrollWidth: number;
    readonly clientWidth: number;
    readonly scrollTop: number;
    readonly scrollLeft: number;
  };
  readonly stripTop: number;
  readonly tabTop: number;
  readonly tabHeight: number;
  readonly iconCenterYFromStripTop: number;
  readonly titleCenterYFromStripTop: number;
  readonly accentTopFromStripTop: number;
}

/**
 * Loads the strip with `tabs` blank tabs, and a seeded drop preview at
 * `dropIndex` when one is given, then waits for every tab to be drawn and
 * layout (fonts, motion mounts) to settle.
 */
async function openStrip(
  page: Page,
  tabs: number,
  dropIndex: number | undefined,
): Promise<void> {
  const dropQuery =
    dropIndex === undefined ? "" : `&dropIndex=${String(dropIndex)}`;
  await page.goto(
    `${fixture("canvas-tab-strip-overflow")}?tabs=${String(tabs)}${dropQuery}`,
  );
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.locator(`${STRIP} [role="tab"]`)).toHaveCount(tabs);
  await nextFrames(page, 3);
}

/**
 * The scroller's overflow/scroll state, the strip's top, and - for the
 * strip's FIRST (active + globally-active) tab - its own top, its icon and
 * title's vertical centres relative to the strip's top, and its accent bar's
 * top relative to the strip's top.
 */
function readStripState(page: Page): Promise<StripState> {
  return page.evaluate(
    (selectors: { readonly strip: string; readonly scroller: string }) => {
      const strip = document.querySelector(selectors.strip);
      const scroller = document.querySelector(selectors.scroller);
      if (
        !(strip instanceof HTMLElement) ||
        !(scroller instanceof HTMLElement)
      ) {
        throw new Error("the tab strip is missing");
      }
      const tab = strip.querySelector('[role="tab"]');
      if (tab === null) throw new Error("the tab strip has no tab");
      const icon = tab.querySelector("svg");
      const title = tab.querySelector('[data-testid^="tab-title-"]');
      const accent = tab.querySelector('[data-testid="tab-active-accent"]');
      if (icon === null || title === null || accent === null) {
        throw new Error("the first tab is missing its icon, title or accent");
      }
      const stripRect = strip.getBoundingClientRect();
      const tabRect = tab.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      const titleRect = title.getBoundingClientRect();
      const accentRect = accent.getBoundingClientRect();
      return {
        scroller: {
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
          scrollWidth: scroller.scrollWidth,
          clientWidth: scroller.clientWidth,
          scrollTop: scroller.scrollTop,
          scrollLeft: scroller.scrollLeft,
        },
        stripTop: stripRect.top,
        tabTop: tabRect.top,
        tabHeight: tabRect.height,
        iconCenterYFromStripTop:
          iconRect.top + iconRect.height / 2 - stripRect.top,
        titleCenterYFromStripTop:
          titleRect.top + titleRect.height / 2 - stripRect.top,
        accentTopFromStripTop: accentRect.top - stripRect.top,
      };
    },
    { strip: STRIP, scroller: SCROLLER },
  );
}

function readScrollTop(page: Page): Promise<number> {
  return page.evaluate((selector: string) => {
    const scroller = document.querySelector(selector);
    if (!(scroller instanceof HTMLElement)) throw new Error("no scroller");
    return scroller.scrollTop;
  }, SCROLLER);
}

/**
 * The strip's first tab's `TabStripDropIndicator` rect relative to that tab's
 * top, or `null` for a side that is absent.
 */
function readDropIndicator(
  page: Page,
): Promise<{ readonly top: number | null; readonly bottom: number | null }> {
  return page.evaluate(
    (selectors: { readonly strip: string; readonly indicator: string }) => {
      const strip = document.querySelector(selectors.strip);
      const tab = strip === null ? null : strip.querySelector('[role="tab"]');
      const indicator =
        tab === null ? null : tab.querySelector(selectors.indicator);
      if (tab === null || indicator === null) {
        return { top: null, bottom: null };
      }
      const tabRect = tab.getBoundingClientRect();
      const indicatorRect = indicator.getBoundingClientRect();
      return {
        top: indicatorRect.top - tabRect.top,
        bottom: indicatorRect.bottom - tabRect.top,
      };
    },
    { strip: STRIP, indicator: DROP_INDICATOR },
  );
}

// ── (a): a single tab leaves no vertical scroll range ─────────────────────

test("a single tab leaves the scroller with no vertical scroll range and no horizontal overflow", async ({
  page,
}) => {
  await openStrip(page, 1, undefined);
  const single = await readStripState(page);
  expect(
    single.scroller.scrollHeight,
    `a single tab must leave the scroller with NO vertical scroll range ` +
      `(scrollHeight ${String(single.scroller.scrollHeight)}px, ` +
      `clientHeight ${String(single.scroller.clientHeight)}px)`,
  ).toBe(single.scroller.clientHeight);
  expect(
    single.scroller.scrollWidth <= single.scroller.clientWidth,
    `a single tab must not overflow horizontally either ` +
      `(scrollWidth ${String(single.scroller.scrollWidth)}px, ` +
      `clientWidth ${String(single.scroller.clientWidth)}px)`,
  ).toBe(true);

  // Assigning `scrollTop` directly must read back 0: there is no range to
  // move it into.
  await page.evaluate(`document.querySelector('${SCROLLER}').scrollTop = 5`);
  const afterAssign = await readScrollTop(page);
  expect(
    afterAssign,
    `assigning scrollTop = 5 on a strip with no vertical range must read ` +
      `back 0 (read ${String(afterAssign)})`,
  ).toBe(0);
});

// ── (b): a real vertical wheel over that strip moves nothing ──────────────

test("a real vertical wheel over a single-tab strip moves nothing, at any notch", async ({
  page,
}) => {
  await openStrip(page, 1, undefined);
  const singleStart = await readStripState(page);

  // Tracked page-side across the WHOLE sequence, not just at its end: a
  // down-then-up sequence can net-cancel back to scrollTop 0 on the BUGGY
  // (pre-fix) code too, which would make a final-value-only check pass on
  // both the broken and the fixed layout. The real invariant a zero-range
  // scroller must satisfy is that it never moves AT ALL, at any point in the
  // sequence, so `scrollTop` is sampled every frame and every scroll event
  // is counted. The wheel events are counted too: they are the positive proof
  // the gesture reached the page, which a "nothing moved" result needs.
  const probe = await page.evaluateHandle((selector: string) => {
    const scroller = document.querySelector(selector);
    if (!(scroller instanceof HTMLElement)) throw new Error("no scroller");
    let maxAbsScrollTop = Math.abs(scroller.scrollTop);
    let scrollEvents = 0;
    let wheelEvents = 0;
    scroller.addEventListener("scroll", () => {
      scrollEvents += 1;
    });
    document.addEventListener(
      "wheel",
      (event) => {
        if (event.isTrusted) wheelEvents += 1;
      },
      { capture: true, passive: true },
    );
    const sample = (): void => {
      maxAbsScrollTop = Math.max(maxAbsScrollTop, Math.abs(scroller.scrollTop));
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    return {
      read: () => ({
        maxAbsScrollTop,
        scrollEvents,
        wheelEvents,
        scrollTop: scroller.scrollTop,
      }),
    };
  }, SCROLLER);

  const centre = await centreOf(page.locator(SCROLLER));
  await page.mouse.move(centre.x, centre.y);
  const notches = [
    WHEEL_DELTA_PX,
    WHEEL_DELTA_PX,
    WHEEL_DELTA_PX,
    -WHEEL_DELTA_PX,
    -WHEEL_DELTA_PX,
  ];
  let delivered = 0;
  for (const deltaY of notches) {
    await page.mouse.wheel(0, deltaY);
    delivered += 1;
    await expect
      .poll(() => probe.evaluate((p) => p.read().wheelEvents), {
        message: `wheel notch ${String(delivered)} must reach the page as a trusted event`,
      })
      .toBe(delivered);
    // Let this notch's native scroll land before the next is dispatched, so
    // an intermediate wobble cannot be skipped over by two notches
    // coalescing into one paint. Frames, not milliseconds: the compositor
    // hands a native scroll to the main thread on the next frame.
    await nextFrames(page, 2);
  }
  await nextFrames(page, 3);

  const seen = await probe.evaluate((p) => p.read());
  const singleAfterWheel = await readStripState(page);
  expect(
    seen.maxAbsScrollTop,
    `scrollTop must never move off 0 at ANY point during the wheel ` +
      `sequence, not merely settle back to 0 at the end (max |scrollTop| ` +
      `seen mid-sequence ${String(seen.maxAbsScrollTop)}, final ` +
      `${String(singleAfterWheel.scroller.scrollTop)})`,
  ).toBe(0);
  expect(
    seen.scrollEvents,
    "the scroller must not fire a single scroll event under a wheel over a strip with no scroll range",
  ).toBe(0);
  expect(
    singleAfterWheel.scroller.scrollTop,
    `a real vertical wheel over a non-overflowing strip must not move ` +
      `scrollTop (read ${String(singleAfterWheel.scroller.scrollTop)})`,
  ).toBe(0);
  expect(
    singleAfterWheel.tabTop,
    `the tab's top must not move under the wheel (before ` +
      `${String(singleStart.tabTop)}px, after ${String(singleAfterWheel.tabTop)}px) - this ` +
      `is the 1px wobble the fix removes`,
  ).toBe(singleStart.tabTop);
  expect(
    singleAfterWheel.accentTopFromStripTop,
    `the active tab's top accent bar must not move under the wheel ` +
      `(before ${String(singleStart.accentTopFromStripTop)}px from the strip top, ` +
      `after ${String(singleAfterWheel.accentTopFromStripTop)}px)`,
  ).toBe(singleStart.accentTopFromStripTop);
});

// ── (d): the look is preserved ────────────────────────────────────────────

test("the tab item fills the scroller's row exactly and the accent bar sits flush with the strip's top", async ({
  page,
}) => {
  await openStrip(page, 1, undefined);
  const single = await readStripState(page);
  expect(
    single.tabHeight,
    `the tab item's height must equal the scroller's row height - a ` +
      `mismatch is exactly the 1px overflow the fix removes (tab ` +
      `${String(single.tabHeight)}px, scroller ${String(single.scroller.clientHeight)}px)`,
  ).toBe(single.scroller.clientHeight);
  expect(
    single.accentTopFromStripTop,
    `the active tab's top accent bar must sit flush with the strip's top ` +
      `(measured ${String(single.accentTopFromStripTop)}px from the strip top)`,
  ).toBe(0);
});

test("the tab's icon and title sit on the centre line the pre-fix layout drew them on", async ({
  page,
}) => {
  await openStrip(page, 1, undefined);
  const single = await readStripState(page);
  expect(
    single.iconCenterYFromStripTop,
    `the tab icon's vertical centre must sit where the pre-fix layout drew ` +
      `it, ${String(EXPECTED_ICON_CENTER_Y_FROM_STRIP_TOP_PX)}px from the strip's ` +
      `top (measured ${String(single.iconCenterYFromStripTop)}px)`,
  ).toBe(EXPECTED_ICON_CENTER_Y_FROM_STRIP_TOP_PX);
  expect(
    single.titleCenterYFromStripTop,
    `the tab title's vertical centre must sit where the pre-fix layout ` +
      `drew it, ${String(EXPECTED_TITLE_CENTER_Y_FROM_STRIP_TOP_PX)}px from the ` +
      `strip's top (measured ${String(single.titleCenterYFromStripTop)}px)`,
  ).toBe(EXPECTED_TITLE_CENTER_Y_FROM_STRIP_TOP_PX);
});

// ── (e): the strip drop indicator reclaims its pre-35px-tab span ──────────

test("the drop indicator spans 4px-32px of the tab, where it sat on the old fixed 36px tab", async ({
  page,
}) => {
  // A seeded `artifact-tab-strip` drop preview at index 0 (the fixture's
  // `?dropIndex=` param) mounts `TabStripDropIndicator` inside the single
  // tab with no real drag gesture needed.
  await openStrip(page, 1, 0);
  await expect(
    page.locator(`${STRIP} [role="tab"] ${DROP_INDICATOR}`),
  ).toHaveCount(1);
  // The indicator's 120ms mount animation (opacity/scaleY) must settle before
  // its rect means anything: each side is polled to its settled value.
  await expect
    .poll(async () => (await readDropIndicator(page)).top, {
      message:
        `the drop indicator's top must sit ` +
        `${String(EXPECTED_DROP_INDICATOR_TOP_FROM_TAB_TOP_PX)}px below the tab's top ` +
        `- where inset-y-1 placed it on the old fixed 36px tab`,
    })
    .toBe(EXPECTED_DROP_INDICATOR_TOP_FROM_TAB_TOP_PX);
  await expect
    .poll(async () => (await readDropIndicator(page)).bottom, {
      message:
        `the drop indicator's bottom must sit ` +
        `${String(EXPECTED_DROP_INDICATOR_BOTTOM_FROM_TAB_TOP_PX)}px below the tab's ` +
        `top (a ${String(
          EXPECTED_DROP_INDICATOR_BOTTOM_FROM_TAB_TOP_PX -
            EXPECTED_DROP_INDICATOR_TOP_FROM_TAB_TOP_PX,
        )}px-tall line) - the drop line sits where it did when the tab was a ` +
        `fixed 36px (inset-y-1 on 36px)`,
    })
    .toBe(EXPECTED_DROP_INDICATOR_BOTTOM_FROM_TAB_TOP_PX);
});

// ── (c): enough tabs to overflow, a vertical wheel scrolls horizontally ───

test("an overflowing strip has no vertical scroll range of its own and starts at its first tab", async ({
  page,
}) => {
  await openStrip(page, OVERFLOW_TAB_COUNT, undefined);
  const overflowStart = await readStripState(page);
  expect(
    overflowStart.scroller.scrollHeight,
    `an overflowing strip must still have NO vertical scroll range of its ` +
      `own (scrollHeight ${String(overflowStart.scroller.scrollHeight)}px, ` +
      `clientHeight ${String(overflowStart.scroller.clientHeight)}px)`,
  ).toBe(overflowStart.scroller.clientHeight);
  expect(
    overflowStart.scroller.scrollWidth > overflowStart.scroller.clientWidth,
    `${String(OVERFLOW_TAB_COUNT)} blank tabs at ${String(VIEWPORT_WIDTH_PX)}px must ` +
      `overflow the scroller horizontally (scrollWidth ` +
      `${String(overflowStart.scroller.scrollWidth)}px, clientWidth ` +
      `${String(overflowStart.scroller.clientWidth)}px)`,
  ).toBe(true);
  expect(
    overflowStart.scroller.scrollLeft,
    "the overflowing strip must start scrolled to its first tab",
  ).toBe(0);
});

test("a real vertical wheel over an overflowing strip scrolls it horizontally, never vertically", async ({
  page,
}) => {
  await openStrip(page, OVERFLOW_TAB_COUNT, undefined);
  const centre = await centreOf(page.locator(SCROLLER));
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.wheel(0, WHEEL_DELTA_PX);
  await expect
    .poll(async () => (await readStripState(page)).scroller.scrollLeft, {
      message:
        "a real vertical wheel over an overflowing strip must turn into horizontal scroll",
    })
    .toBeGreaterThan(0);
  // Horizontal scroll has been seen, so the wheel has been handled: any
  // native vertical scroll it would have caused has had its chance.
  await nextFrames(page, 2);
  const afterWheel = await readStripState(page);
  expect(
    afterWheel.scroller.scrollTop,
    `the same wheel must leave scrollTop at 0 - it is horizontal scroll, ` +
      `never vertical (read ${String(afterWheel.scroller.scrollTop)})`,
  ).toBe(0);
});

test("closing the hidden-tab list after a resize keeps focus and does not reopen it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=8&kind=chat`);
  const hidden = page.getByTestId("hidden-tile-tabs");
  await expect(hidden).toBeVisible();
  await hidden.click();
  const chooser = page.getByRole("dialog");
  await expect(chooser).toBeVisible();
  await page.setViewportSize({ width: 2400, height: 900 });
  await expect(chooser.getByText("0 hidden tabs")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chooser).toBeHidden();
  await expect(page.locator(SCROLLER)).toBeFocused();
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(hidden).toBeVisible();
  await expect(chooser).toBeHidden();
});

test("hidden middle tabs reveal outside both fades and long titles stay bounded", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`${fixture("canvas-tab-strip-overflow")}?tabs=150&kind=chat`);
  const scroller = page.locator(SCROLLER);
  const middle = page.getByTestId("tab-item-fixture-chat-inst-70");
  await middle.evaluate((element) => (element as HTMLElement).click());
  for (const direction of ["left", "right"] as const) {
    await scroller.evaluate((element, edge) => {
      element.scrollLeft = edge === "left" ? 0 : element.scrollWidth;
    }, direction);
    await nextFrames(page, 4);
    await page.getByTestId("hidden-tile-tabs").click();
    await page
      .getByRole("combobox", { name: "Search hidden tabs" })
      .fill("Chat 70");
    await page.keyboard.press("Enter");
    await expect(middle).toBeFocused();
    const distance = await middle.evaluate((element) => {
      const scroll = element.closest<HTMLElement>(
        '[data-testid="tab-strip-end"]',
      );
      if (scroll === null) throw new Error("Missing scroller");
      const item = element.getBoundingClientRect();
      const box = scroll.getBoundingClientRect();
      return {
        left: item.left - box.left,
        right: box.right - item.right,
        fade: Number.parseFloat(getComputedStyle(scroll).scrollPaddingRight),
      };
    });
    if (direction === "left")
      expect(distance.right).toBeGreaterThanOrEqual(distance.fade - 1);
    else expect(distance.left).toBeGreaterThanOrEqual(distance.fade - 1);
  }
  await scroller.evaluate((element) => {
    element.scrollLeft = 0;
  });
  const fullTitle = `Long title ${"unbroken".repeat(40)}`;
  await middle.evaluate(
    (element, title) => element.setAttribute("data-tab-title", title),
    fullTitle,
  );
  await nextFrames(page, 4);
  await page.getByTestId("hidden-tile-tabs").click();
  const search = page.getByRole("combobox", { name: "Search hidden tabs" });
  await search.fill("Long title");
  const option = page.getByRole("option", { name: fullTitle });
  await expect(option).toBeVisible();
  const height = await option.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(height).toBeLessThan(100);
  await page.getByText("Full tab title", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Hidden tabs" })).toBeVisible();
  await expect(page.locator("details")).toHaveAttribute("open", "");
  await expect(page.locator("details")).toContainText(fullTitle);
  await page.screenshot({
    path: test.info().outputPath("long-hidden-tab-title.png"),
    animations: "disabled",
  });
});
