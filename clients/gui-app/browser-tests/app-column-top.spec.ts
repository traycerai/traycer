import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __appColumnTopErrors?: string[];
    __appColumnTopProbe?: {
      readonly openTabs: (count: number) => void;
      readonly openTabsAcrossSections: (
        count: number,
        teamTaskCount: number,
      ) => void;
      readonly setStripWidth: (widthPx: number) => void;
      readonly setNeedsYouCount: (count: number) => void;
      readonly openNewTaskDraft: () => void;
    };
  }
}

// Where the app's content starts is real layout: prod's, with nothing reserved
// above it for a music or Talk row, and a drag region at the top edge only
// where the window has no title bar of its own.

test.use({ viewport: { width: 1400, height: 800 }, deviceScaleFactor: 1 });

async function open(page: Page, query: string): Promise<void> {
  await page.addInitScript(() => {
    window.__appColumnTopErrors = [];
    window.addEventListener("error", (event) => {
      window.__appColumnTopErrors?.push(event.message);
    });
  });
  await page.goto(`${fixture("app-column-top")}?${query}`);
  await page.waitForFunction(() => window.__appColumnTopProbe !== undefined);
  await page.locator("main").waitFor();
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("no box");
  return box;
}

async function expectTakesThePointer(control: Locator): Promise<void> {
  const box = await boxOf(control);
  const hit = await control.evaluate(
    (node, [x, y]) => node.contains(document.elementFromPoint(x, y)),
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(hit).toBe(true);
}

/** Reads the controls in the header's last cluster, not the box around them. */
async function expectHeaderControlsInWindow(
  page: Page,
  width: number,
): Promise<void> {
  await expect(page.getByTestId("notifications-bell")).toBeVisible();
  await expect(page.getByTestId("user-menu-trigger")).toBeVisible();
  const controls = page
    .getByTestId("app-header")
    .locator("> :last-child")
    .locator("button, a");
  await expect
    .poll(() =>
      controls.evaluateAll((nodes) =>
        Math.max(...nodes.map((node) => node.getBoundingClientRect().right)),
      ),
    )
    .toBeLessThanOrEqual(width);
  const sideways = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  expect(sideways).toBe(0);
}

/** The OS drag region a node computes to: `drag`, `no-drag` or `none`. */
function appRegionOf(locator: Locator): Promise<string> {
  return locator.evaluate((node) =>
    getComputedStyle(node).getPropertyValue("-webkit-app-region"),
  );
}

/**
 * The OS drag region a control sits in: its own, else the nearest ancestor's
 * that is not `none`. The property is not inherited, so a control inside a
 * `no-drag` group computes to `none` itself and is no-drag all the same.
 */
function effectiveAppRegionOf(locator: Locator): Promise<string> {
  return locator.evaluate((node) => {
    for (let at: Element | null = node; at !== null; at = at.parentElement) {
      const region =
        getComputedStyle(at).getPropertyValue("-webkit-app-region");
      if (region !== "none") return region;
    }
    return "none";
  });
}

// A window narrower than the phone header's breakpoint, in a browser with no
// in-window menu, draws the mobile header whatever the placement.
test("tabs at the top, under the mobile header of a narrow window, draw no soundtrack or music button, and the content starts under the header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 800 });
  // A staging desktop's source bridge, so the build offers a soundtrack.
  await page.addInitScript(() => {
    Reflect.set(window, "runnerHost", {
      soundtrackSourceAvailable: true,
      readSoundtrackSet: () => Promise.resolve({ kind: "unavailable" }),
    });
  });
  await open(page, "placement=top");

  await expect(page.getByTestId("mobile-nav-trigger")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /soundtrack|music/i }),
  ).toHaveCount(0);
  const header = await boxOf(page.getByTestId("app-header"));
  expect((await boxOf(page.locator("main"))).y).toBe(header.y + header.height);
});

for (const width of [1400, 1100, 900, 800, 768]) {
  test(`with 12 real tabs at ${String(width)}px the window does not scroll sideways and New tab takes the pointer`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, "placement=top&account=1");
    await page.evaluate(() => window.__appColumnTopProbe?.openTabs(12));
    await page.getByTestId("header-tab-strip-scroll").waitFor();
    await expectHeaderControlsInWindow(page, width);
    await expectTakesThePointer(page.getByTestId("tab-new"));
    expect(await page.evaluate(() => window.__appColumnTopErrors)).toEqual([]);
  });
}

// Windows and Linux keep the desktop header in a zoomed window narrower than
// the phone header's breakpoint. The tab strip shares the row with the
// controls after it, and what the strip cannot fit is clipped at its own box:
// no control's drawn part may send a click to another control, and the last
// cluster stays left of the caption buttons. `reserve` is the right padding
// that holds the caption buttons' room: the fixture's own 150px, or 91px
// injected for the smaller buttons of a zoomed window.
const ZOOMED_WINDOWS_CASES = [
  { width: 640, reserve: 150 },
  { width: 560, reserve: 150 },
  { width: 549, reserve: 91 },
  { width: 480, reserve: 91 },
] as const;

for (const { width, reserve } of ZOOMED_WINDOWS_CASES) {
  test(`in a zoomed Windows window at ${String(width)}px with a ${String(reserve)}px caption reserve, no header control sends a click to another and the last cluster stays clear of the caption buttons`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, "placement=top&wco=win&account=1&history=1");
    if (reserve !== 150) {
      await page.addStyleTag({
        content: `html.wco header[data-testid="app-header"] { padding-right: ${String(reserve)}px !important; }`,
      });
    }
    await page.evaluate(() => window.__appColumnTopProbe?.openTabs(12));
    await page
      .getByTestId("header-tab-strip-scroll")
      .waitFor({ state: "attached" });
    const header = page.getByTestId("app-header");
    await expect
      .poll(() =>
        header.evaluate((node) => getComputedStyle(node).paddingRight),
      )
      .toBe(`${String(reserve)}px`);

    // Each control's drawn part is its rect cut by every ancestor, up to the
    // header, that clips sideways; the point at its centre must be the control.
    const probed = await header.evaluate((root) => {
      const nameOf = (node: Element): string =>
        node.getAttribute("data-testid") ??
        node.getAttribute("aria-label") ??
        node.textContent.trim().slice(0, 30);
      // The control's left and right edges cut by every clipping ancestor.
      const drawnSpan = (control: Element): readonly [number, number] => {
        const own = control.getBoundingClientRect();
        let left = own.left;
        let right = own.right;
        for (
          let ancestor = control.parentElement;
          ancestor !== null;
          ancestor = ancestor === root ? null : ancestor.parentElement
        ) {
          if (getComputedStyle(ancestor).overflowX === "visible") continue;
          const box = ancestor.getBoundingClientRect();
          left = Math.max(left, box.left);
          right = Math.min(right, box.right);
        }
        return [left, right];
      };
      const failures: string[] = [];
      const visibleWidths: Record<string, number> = {};
      for (const control of root.querySelectorAll("button, a")) {
        // A disabled control takes no click: the back arrow with no history.
        if (control.matches(":disabled")) continue;
        const label = nameOf(control);
        const [left, right] = drawnSpan(control);
        visibleWidths[label] = right - left;
        if (right - left <= 0) continue;
        const own = control.getBoundingClientRect();
        const hit = document.elementFromPoint(
          (left + right) / 2,
          own.top + own.height / 2,
        );
        if (hit !== null && control.contains(hit)) continue;
        const named = hit?.closest("button, a") ?? null;
        failures.push(
          `${label} -> ${named === null ? (hit?.tagName ?? "nothing") : nameOf(named)}`,
        );
      }
      return { failures, visibleWidths };
    });
    expect(probed.failures).toEqual([]);
    if (width === 640) {
      expect(probed.visibleWidths["tab-new"]).toBeGreaterThanOrEqual(20);
      for (const control of [
        "tab-new",
        "history-button",
        "notifications-bell",
        "user-menu-trigger",
      ]) {
        await expectTakesThePointer(page.getByTestId(control));
      }
    }

    const limit = await header.evaluate(
      (node) =>
        window.innerWidth - parseFloat(getComputedStyle(node).paddingRight),
    );
    await expect
      .poll(() =>
        header
          .locator("> :last-child")
          .locator("button, a")
          .evaluateAll((nodes) =>
            Math.max(
              ...nodes.map((node) => node.getBoundingClientRect().right),
            ),
          ),
      )
      .toBeLessThanOrEqual(limit);
    const sideways = await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
    expect(sideways).toBe(0);
  });
}

// With the tabs at a side, the open tasks are the task list's rows and the
// header holds no tabs.
for (const width of [1400, 1100, 900, 800, 768]) {
  test(`with 12 open tasks at ${String(width)}px the window does not scroll sideways and the task list's + takes the pointer`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, "placement=left&account=1");
    await page.evaluate(() => window.__appColumnTopProbe?.openTabs(12));
    await expect(
      page
        .getByTestId("header-tab-strip-scroll")
        .locator("[data-strip-item-id]"),
    ).toHaveCount(12);
    await expectHeaderControlsInWindow(page, width);
    await expectTakesThePointer(
      page.getByTestId("side-tab-strip").getByTestId("task-list-new-task"),
    );
    expect(await page.evaluate(() => window.__appColumnTopErrors)).toEqual([]);
  });
}

// A grouping's headings push the rows under them down, and the list is no
// longer at its end. The selected task, at the end of a scrolled list, must
// still be whole inside the list once the heading is drawn.
test("choosing Environment in a list scrolled to its end keeps the last, selected task whole in view under the new heading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 400 });
  await open(
    page,
    "placement=left&account=1&viewer=1&history=1&host=1&listing=1&team=0",
  );
  await page.evaluate(() => window.__appColumnTopProbe?.openTabs(12));
  await expect(page.getByTestId("task-list-count")).toHaveText("12");
  const list = page.getByTestId("header-tab-strip-scroll");
  const last = page.getByTestId("tab-epic-fixture-tab-11");
  // The fixture has no routes, so a click selects nothing: the selection is
  // the tabs store's, as the router's would have made it.
  await page.evaluate(
    'import("/src/stores/tabs/store.ts").then((m) => { m.useTabsStore.setState({ activeItemId: m.useTabsStore.getState().items.at(-1)?.id ?? null }); })',
  );
  await expect(last).toHaveAttribute("aria-selected", "true");
  await list.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  expect(await hangingOutside(last, list)).toEqual({ above: 0, below: 0 });

  await page.getByTestId("task-list-view-options").click();
  await page.getByRole("menuitemradio", { name: "Environment" }).click();
  await expect(
    page.getByTestId("task-list-section-header-personal"),
  ).toBeVisible();

  await expect
    .poll(() => hangingOutside(last, list), { timeout: 3000 })
    .toEqual({ above: 0, below: 0 });
});

/** How far `inner`'s box hangs past `outer`'s, above and below, as drawn. */
async function hangingOutside(
  inner: Locator,
  outer: Locator,
): Promise<{ readonly above: number; readonly below: number }> {
  const innerBox = await boxOf(inner);
  const outerBox = await boxOf(outer);
  return {
    above: Math.max(0, outerBox.y - innerBox.y),
    below: Math.max(
      0,
      innerBox.y + innerBox.height - (outerBox.y + outerBox.height),
    ),
  };
}

/** Six tasks in two environments by two people, so every grouping splits the list. */
async function openMixedTaskList(page: Page): Promise<void> {
  await open(
    page,
    "placement=left&account=1&viewer=1&history=1&host=1&listing=mixed",
  );
  await page.evaluate(() => window.__appColumnTopProbe?.openTabs(6));
  await expect(page.getByTestId("task-list-count")).toHaveText("6");
}

// The View options menu hands focus back to its icon as it closes. After a
// pick made with the pointer that focus shows (Chromium counts a scripted
// focus as keyboard focus), which opened the icon's label over the list until
// focus moved on.

/** The task list header's label delay, `SIDE_STRIP_TOP_LABEL_DELAY_MS`. */
const LABEL_OPEN_DELAY_MS = 700;

/**
 * Moves the pointer off the icon and runs the clock past the label's open
 * delay, so a label that is going to open has. The page's clock is the one the
 * test installed before it opened.
 */
async function expectNoViewOptionsLabel(
  page: Page,
  viewOptions: Locator,
): Promise<void> {
  const surface = await boxOf(page.locator("main"));
  await page.mouse.move(
    surface.x + surface.width / 2,
    surface.y + surface.height / 2,
  );
  await page.clock.runFor(LABEL_OPEN_DELAY_MS + 300);

  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(viewOptions).not.toBeFocused();
}

test("choosing Environment with the mouse leaves no View options label open once the pointer moves away", async ({
  page,
}) => {
  await page.clock.install();
  await openMixedTaskList(page);
  const viewOptions = page.getByTestId("task-list-view-options");

  await viewOptions.click();
  await page.getByRole("menuitemradio", { name: "Environment" }).click();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(viewOptions).toHaveAttribute("data-grouped", "true");

  await expectNoViewOptionsLabel(page, viewOptions);
});

// Radix picks an item on the release of a press that began on the icon.
test("pressing on the View options icon and releasing over Environment leaves no label open either", async ({
  page,
}) => {
  await page.clock.install();
  await openMixedTaskList(page);
  const viewOptions = page.getByTestId("task-list-view-options");

  const icon = await boxOf(viewOptions);
  await page.mouse.move(icon.x + icon.width / 2, icon.y + icon.height / 2);
  await page.mouse.down();
  const environment = page.getByRole("menuitemradio", { name: "Environment" });
  await expect(environment).toBeVisible();
  const item = await boxOf(environment);
  await page.mouse.move(item.x + item.width / 2, item.y + item.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(viewOptions).toHaveAttribute("data-grouped", "true");

  await expectNoViewOptionsLabel(page, viewOptions);
});

test("Escape closes the View options menu opened with the mouse and hands focus back to its icon", async ({
  page,
}) => {
  await openMixedTaskList(page);
  const viewOptions = page.getByTestId("task-list-view-options");
  const menu = page.getByRole("menu");

  await viewOptions.click();
  // Escape goes to the menu once it holds the focus, not before.
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");

  await expect(menu).toBeHidden();
  await expect(viewOptions).toBeFocused();
});

// Windows and Linux keep their in-window menu in a zoomed window narrower than
// the phone header's breakpoint: the title band above the task list holds it,
// and nothing in the band may run under the caption buttons. The bell, History
// and the account are the task list's, and stay on screen beside it.
test("in a zoomed Windows window the title band's menu stays clear of the caption buttons, and the task list keeps the bell, History and the account", async ({
  page,
}) => {
  await page.setViewportSize({ width: 560, height: 800 });
  await open(page, "placement=left&wco=win&account=1");
  await page.evaluate(() => window.__appColumnTopProbe?.openTabs(12));
  const band = page.getByTestId("app-title-band");
  await expect(
    band
      .getByRole("menubar", { name: "Application menu" })
      .getByRole("menuitem"),
  ).toHaveCount(5);
  const list = page.getByTestId("side-tab-strip");
  for (const control of [
    "notifications-bell",
    "history-button",
    "user-menu-trigger",
  ]) {
    await expect(list.getByTestId(control)).toBeInViewport({ ratio: 1 });
  }
  // The band reserves the caption buttons' room: the fixture's stand-in for
  // Windows' three 46px buttons and the 12px gutter.
  const reserve = await band.evaluate((node) =>
    parseFloat(getComputedStyle(node).paddingRight),
  );
  expect(reserve).toBe(150);
  const limit = (await page.evaluate(() => window.innerWidth)) - reserve;
  await expect
    .poll(() =>
      band
        .locator("button, a, [role='menuitem']")
        .evaluateAll((nodes) =>
          Math.max(...nodes.map((node) => node.getBoundingClientRect().right)),
        ),
    )
    .toBeLessThanOrEqual(limit);
  const sideways = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  expect(sideways).toBe(0);
});

for (const query of ["placement=right&wco=mac", "placement=left&wco=win"]) {
  test(`side tabs under a title band (${query}) start the content at the band's bottom`, async ({
    page,
  }) => {
    await open(page, query);

    const band = await boxOf(page.getByTestId("app-title-band"));
    expect((await boxOf(page.locator("main"))).y).toBe(band.y + band.height);
  });
}

test("side tabs with no band on a frameless mac start the content and the strip at the window's top, and drag from the strip's top block", async ({
  page,
}) => {
  await open(page, "placement=left&wco=mac");

  expect((await boxOf(page.locator("main"))).y).toBe(0);
  const block = page.getByTestId("side-strip-top-block");
  expect((await boxOf(block)).y).toBe(0);
  expect(await appRegionOf(page.getByTestId("side-strip-title-row"))).toBe(
    "drag",
  );
  const buttons = block.getByRole("button");
  await expect(buttons.first()).toBeVisible();
  const regions = await buttons.evaluateAll((nodes) =>
    nodes.map((node) => {
      for (
        let current: Element | null = node;
        current !== null;
        current = current.parentElement
      ) {
        const region =
          getComputedStyle(current).getPropertyValue("-webkit-app-region");
        if (region !== "none" && region !== "") return region;
      }
      return "none";
    }),
  );
  expect(new Set(regions)).toEqual(new Set(["no-drag"]));
});

test("side tabs in a browser window start the content at the top, and nothing computes a drag region", async ({
  page,
}) => {
  await open(page, "placement=left");

  expect((await boxOf(page.locator("main"))).y).toBe(0);
  const drags = await page.evaluate(
    () =>
      [...document.querySelectorAll("*")].filter(
        (node) =>
          getComputedStyle(node).getPropertyValue("-webkit-app-region") ===
          "drag",
      ).length,
  );
  expect(drags).toBe(0);
});

// The task list's controls in one row: back and forward at its start, then the
// bell, History and "Hide the task list" last, at its end; at the largest type
// size in the narrowest list the arrows take a line of their own, above. Under
// a macOS title band too narrow for all five, "Hide the task list" stays beside
// the traffic lights and the rest take a line under it, with 24px or more left
// to drag by either way.
//
// Pictures: each case attaches the task list's top.
// TASK_LIST_TOP_SHOTS_DIR=<dir> also writes them into <dir>.

const TOP_SHOTS_DIR = process.env.TASK_LIST_TOP_SHOTS_DIR;

/** The room the title band keeps free to drag the window by. */
const TITLE_BAND_MIN_DRAG_PX = 24;

/** The narrowest the strip draws. */
const MIN_STRIP_PX = 168;

/** The narrowest strip whose title band holds all five, at the fixture's 82px inset. */
const TITLE_BAND_ONE_ROW_STRIP_PX = 268;

async function pictureTop(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const block = await boxOf(page.getByTestId("side-strip-top-block"));
  const shot = await page.screenshot({
    clip: {
      x: 0,
      y: 0,
      width: block.x + block.width + 8,
      height: block.y + block.height + 8,
    },
  });
  await testInfo.attach(name, { body: shot, contentType: "image/png" });
  if (TOP_SHOTS_DIR !== undefined) {
    await mkdir(TOP_SHOTS_DIR, { recursive: true });
    await writeFile(path.join(TOP_SHOTS_DIR, `${name}.png`), shot);
  }
}

async function setStripWidth(page: Page, widthPx: number): Promise<void> {
  await page.evaluate(
    (width) => window.__appColumnTopProbe?.setStripWidth(width),
    widthPx,
  );
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }),
  );
}

/** The task list's five controls. */
function topControls(page: Page) {
  const block = page.getByTestId("side-strip-top-block");
  return {
    block,
    back: block.getByTestId("history-nav-back"),
    forward: block.getByTestId("history-nav-forward"),
    bell: block.getByTestId("notifications-bell"),
    history: block.getByTestId("history-button"),
    toggle: block.getByRole("button", { name: "Hide the task list" }),
  };
}

/** The five controls in screen order, as boxes. */
async function listControlBoxes(page: Page): Promise<{
  readonly back: Box;
  readonly forward: Box;
  readonly bell: Box;
  readonly history: Box;
  readonly toggle: Box;
}> {
  const controls = topControls(page);
  for (const control of [
    controls.back,
    controls.forward,
    controls.bell,
    controls.history,
    controls.toggle,
  ]) {
    await expect(control).toBeVisible();
  }
  return {
    back: await boxOf(controls.back),
    forward: await boxOf(controls.forward),
    bell: await boxOf(controls.bell),
    history: await boxOf(controls.history),
    toggle: await boxOf(controls.toggle),
  };
}

/** Where a row's content starts and ends on screen: its box less its padding. */
async function contentEdges(
  row: Locator,
): Promise<{ readonly start: number; readonly end: number }> {
  const box = await boxOf(row);
  const padding = await row.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      left: Number.parseFloat(style.paddingLeft) || 0,
      right: Number.parseFloat(style.paddingRight) || 0,
    };
  });
  return {
    start: box.x + padding.left,
    end: box.x + box.width - padding.right,
  };
}

function overlapVertically(a: Box, b: Box): boolean {
  return a.y < b.y + b.height && b.y < a.y + a.height;
}

function intersects(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** Where the list is: under a macOS title band, in full screen, or with no band. */
type Layout = "band" | "fullscreen" | "plain";

/**
 * Opens the list and its open tasks, `tabs` of them, in `layout`. Full
 * screen is the band's list with the window's controls hidden: the `wco`
 * class leaves <html>, as it does when they hide.
 */
async function openLayout(
  page: Page,
  layout: Layout,
  query: string,
  tabs: number,
): Promise<void> {
  const base =
    layout === "plain"
      ? "placement=left&account=1&history=1"
      : "placement=left&wco=mac&account=1&history=1";
  await open(page, `${base}${query}`);
  if (tabs > 0) {
    await page.evaluate((count) => {
      window.__appColumnTopProbe?.openTabs(count);
    }, tabs);
    await expect(
      page.locator("[data-task-list-section]").first(),
    ).toBeAttached();
  }
  await expect(topControls(page).toggle).toBeVisible();
  if (layout === "fullscreen") {
    await page.evaluate(() => {
      document.documentElement.classList.remove("wco");
    });
    await nextFrames(page, 2);
  }
}

function nextFrames(page: Page, count: number): Promise<void> {
  return page.evaluate(async (frames) => {
    for (let frame = 0; frame < frames; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }, count);
}

interface TopCase {
  readonly name: string;
  readonly query: string;
  readonly band: boolean;
  /** Whether only the toggle is in the band's first row. */
  readonly twoRows: boolean;
  /** A stored width to set, or `null` for the default the fixture starts at. */
  readonly storedWidth: number | null;
}

// The strip's default width and its minimum expanded width, with the macOS
// title band and without it, and the narrowest one-row strip under the band.
const TOP_CASES: ReadonlyArray<TopCase> = [
  {
    name: "band-default",
    query: "placement=left&wco=mac&account=1&history=1",
    band: true,
    twoRows: false,
    storedWidth: null,
  },
  {
    name: "band-min",
    query: "placement=left&wco=mac&account=1&history=1",
    band: true,
    twoRows: true,
    storedWidth: MIN_STRIP_PX,
  },
  {
    name: "band-one-row",
    query: "placement=left&wco=mac&account=1&history=1",
    band: true,
    twoRows: false,
    storedWidth: TITLE_BAND_ONE_ROW_STRIP_PX,
  },
  {
    name: "noband-default",
    query: "placement=left&account=1&history=1",
    band: false,
    twoRows: false,
    storedWidth: null,
  },
  {
    name: "noband-min",
    query: "placement=left&account=1&history=1",
    band: false,
    twoRows: false,
    storedWidth: MIN_STRIP_PX,
  },
];

async function openTop(page: Page, topCase: TopCase): Promise<void> {
  await open(page, topCase.query);
  if (topCase.storedWidth !== null) {
    await setStripWidth(page, topCase.storedWidth);
  }
  await expect(topControls(page).toggle).toBeVisible();
}

/** What a focused control is called: its test id, else its label. */
function focusedControl(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document.activeElement?.getAttribute("data-testid") ??
      document.activeElement?.getAttribute("aria-label") ??
      null,
  );
}

/** Waits for a box to stop changing, which a growing badge does for a moment. */
async function settledBox(locator: Locator): Promise<Box> {
  let previous = "";
  await expect
    .poll(async () => {
      const now = JSON.stringify(await boxOf(locator));
      const same = now === previous;
      previous = now;
      return same;
    })
    .toBe(true);
  return boxOf(locator);
}

const NEEDS_YOU_BADGE = '[data-testid="notifications-needs-you-badge"]';

for (const topCase of TOP_CASES) {
  test.describe(`task list top, ${topCase.name}`, () => {
    test("back and forward start their row and bell and History end it, the collapse toggle last at the end of the first, in tab order", async ({
      page,
    }) => {
      await openTop(page, topCase);
      const controls = topControls(page);
      const { back, forward, bell, history, toggle } =
        await listControlBoxes(page);
      expect(back.x + back.width).toBeLessThanOrEqual(forward.x);
      expect(forward.x + forward.width).toBeLessThanOrEqual(bell.x);
      expect(bell.x + bell.width).toBeLessThanOrEqual(history.x);
      // The arrows meet their row's start and the toggle its row's end.
      const content = await contentEdges(
        page.getByTestId(
          topCase.band ? "side-strip-title-row" : "side-strip-list-controls",
        ),
      );
      expect(Math.abs(toggle.x + toggle.width - content.end)).toBeLessThan(1);
      if (topCase.twoRows) {
        const strip = await boxOf(page.getByTestId("side-tab-strip"));
        for (const box of [back, forward, bell, history]) {
          expect(box.y).toBeGreaterThanOrEqual(toggle.y + toggle.height);
          expect(overlapVertically(box, back)).toBe(true);
        }
        // From the list's own 8px inset, under the traffic lights.
        expect(Math.abs(back.x - (strip.x + 8))).toBeLessThan(1);
        expect(Math.abs(history.x + history.width - content.end)).toBeLessThan(
          1,
        );
      } else {
        for (const box of [back, forward, bell, history]) {
          expect(overlapVertically(box, toggle)).toBe(true);
        }
        expect(history.x + history.width).toBeLessThanOrEqual(toggle.x);
        expect(Math.abs(back.x - content.start)).toBeLessThan(1);
      }

      // Back and forward are disabled while the fixture has nothing to go
      // back or forward to, so they take no Tab stop: their place in the tab
      // order is their place in the document, and the live Tab walk starts at
      // the bell.
      const documentOrder = await page.evaluate(() => {
        const ids = [
          "history-nav-back",
          "history-nav-forward",
          "notifications-bell",
          "history-button",
          "side-tab-strip-collapse",
        ];
        const nodes = ids.map((id) =>
          document.querySelector(`[data-testid="${id}"]`),
        );
        return nodes.every((node, index) => {
          const previous = nodes[index - 1];
          return (
            node !== null &&
            (index === 0 ||
              previous === null ||
              (previous.compareDocumentPosition(node) &
                Node.DOCUMENT_POSITION_FOLLOWING) !==
                0)
          );
        });
      });
      expect(documentOrder).toBe(true);

      await controls.bell.focus();
      const seen = [await focusedControl(page)];
      for (let step = 0; step < 2; step += 1) {
        await page.keyboard.press("Tab");
        seen.push(await focusedControl(page));
      }
      expect(seen).toEqual([
        "notifications-bell",
        "history-button",
        "side-tab-strip-collapse",
      ]);
    });

    for (const count of [45, 100, 1000]) {
      test(`a bell badge of ${String(count)}${count >= 100 ? ` (prints 99+: the desktop bell caps above 99)` : ""} stays inside the window and touches no other control`, async ({
        page,
      }) => {
        await openTop(page, topCase);
        const controls = topControls(page);
        const badge = controls.block.locator(NEEDS_YOU_BADGE);
        if (count > 99) {
          await page.evaluate(
            (value) => window.__appColumnTopProbe?.setNeedsYouCount(value),
            count,
          );
          await expect(badge).toHaveText("99+");
        } else {
          // The digits roll inside a shadow root, so the number shows as the
          // badge's width: one digit first, then each added digit widens it.
          await page.evaluate(() =>
            window.__appColumnTopProbe?.setNeedsYouCount(5),
          );
          const oneDigit = (await settledBox(badge)).width;
          await page.evaluate(
            (value) => window.__appColumnTopProbe?.setNeedsYouCount(value),
            count,
          );
          await expect
            .poll(async () => (await boxOf(badge)).width)
            .toBeGreaterThan(oneDigit + (String(count).length - 1) * 3);
        }
        const box = await settledBox(badge);
        const viewport = page.viewportSize();
        if (viewport === null) throw new Error("no viewport");
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        for (const other of [
          controls.history,
          controls.toggle,
          controls.forward,
          controls.back,
        ]) {
          expect(intersects(box, await boxOf(other))).toBe(false);
        }
        if (topCase.band) {
          const band = await boxOf(page.getByTestId("side-strip-title-row"));
          expect(box.y).toBeGreaterThanOrEqual(band.y);
          expect(box.y + box.height).toBeLessThanOrEqual(band.y + band.height);
          expect(box.x + box.width).toBeLessThanOrEqual(band.x + band.width);
        }
      });
    }

    test("the notifications popover opens from the bell, and History opens from its button", async ({
      page,
    }) => {
      await openTop(page, topCase);
      const controls = topControls(page);
      await controls.bell.click();
      await expect(page.getByTestId("notifications-popover")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("notifications-popover")).toHaveCount(0);

      await expect(controls.history).toHaveAttribute("aria-expanded", "false");
      await controls.history.click();
      await expect(controls.history).toHaveAttribute("aria-expanded", "true");
    });

    if (topCase.band) {
      test("the title band's first row is 40px, a drag area with the controls inside it, clear of the traffic lights, no-drag, and 24px or more to drag by", async ({
        page,
      }) => {
        await openTop(page, topCase);
        const controls = topControls(page);
        const bandLocator = page.getByTestId("side-strip-title-row");
        const band = await boxOf(bandLocator);
        expect(band.height).toBe(topCase.twoRows ? 68 : 40);
        expect(await appRegionOf(bandLocator)).toBe("drag");
        const leadingInset = await bandLocator.evaluate(
          (node) => Number.parseFloat(getComputedStyle(node).paddingLeft) || 0,
        );
        const { back, forward, bell, history, toggle } =
          await listControlBoxes(page);
        for (const box of [back, forward, bell, history, toggle]) {
          // Only the first row is beside the lights.
          if (box.y < band.y + 40) {
            expect(box.x).toBeGreaterThanOrEqual(band.x + leadingInset);
          }
          expect(box.x + box.width).toBeLessThanOrEqual(band.x + band.width);
          expect(box.y).toBeGreaterThanOrEqual(band.y);
          expect(box.y + box.height).toBeLessThanOrEqual(band.y + band.height);
        }
        for (const control of [
          controls.back,
          controls.forward,
          controls.bell,
          controls.history,
          controls.toggle,
        ]) {
          expect(await effectiveAppRegionOf(control)).toBe("no-drag");
        }
        expect(
          await effectiveAppRegionOf(
            page.getByTestId("side-strip-title-band-gap"),
          ),
        ).toBe("drag");
        expect(
          (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
        ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX);
      });
    }
  });
}

test("under the title band the strip draws every stored width down to the minimum, and all five controls share one row from 268", async ({
  page,
}) => {
  await open(page, "placement=left&wco=mac&account=1&history=1");
  const strip = page.getByTestId("side-tab-strip");
  // Nobody has resized it yet.
  await expect.poll(async () => (await boxOf(strip)).width).toBe(314);
  for (const width of [
    MIN_STRIP_PX,
    TITLE_BAND_ONE_ROW_STRIP_PX - 1,
    TITLE_BAND_ONE_ROW_STRIP_PX,
    400,
  ]) {
    await setStripWidth(page, width);
    await expect.poll(async () => (await boxOf(strip)).width).toBe(width);
    const { back, bell, toggle } = await listControlBoxes(page);
    const oneRow = width >= TITLE_BAND_ONE_ROW_STRIP_PX;
    expect(overlapVertically(back, toggle)).toBe(oneRow);
    expect(overlapVertically(bell, toggle)).toBe(oneRow);
  }
});

test("without a title band the strip keeps its 240px default and its minimum", async ({
  page,
}) => {
  await open(page, "placement=left&account=1&history=1");
  const strip = page.getByTestId("side-tab-strip");
  await expect.poll(async () => (await boxOf(strip)).width).toBe(240);
  await setStripWidth(page, MIN_STRIP_PX);
  await expect.poll(async () => (await boxOf(strip)).width).toBe(MIN_STRIP_PX);
});

test("the resize handle reads and steps the width a small window caps the strip at", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await open(page, "placement=left&wco=mac&account=1&history=1");
  await setStripWidth(page, 400);
  const strip = page.getByTestId("side-tab-strip");
  const handle = page.getByTestId("side-tab-strip-resize-handle");
  await expect.poll(async () => (await boxOf(strip)).width).toBe(320);
  await expect(handle).toHaveAttribute("aria-valuenow", "320");
  await handle.focus();
  await handle.press("ArrowLeft");
  await expect.poll(async () => (await boxOf(strip)).width).toBe(296);
  await expect(handle).toHaveAttribute("aria-valuenow", "296");
});

test("the bell's mark stays clear of History beside it, a dot or a count", async ({
  page,
}, testInfo) => {
  await open(page, "placement=left&account=1&history=1");
  const block = page.getByTestId("side-strip-top-block");
  const mark = block.locator(
    [
      "notifications-needs-you-badge",
      "notifications-attention-badge",
      "notifications-quiet-dot",
      "notifications-unknown-indicator",
    ]
      .map((id) => `[data-testid="${id}"]`)
      .join(", "),
  );
  for (const [needsYou, shot] of [
    [0, "task-list-top-bell-mark"],
    [12, "task-list-top-bell-count"],
  ] as const) {
    await page.evaluate(
      (count) => window.__appColumnTopProbe?.setNeedsYouCount(count),
      needsYou,
    );
    if (needsYou > 0) {
      await expect(
        block.getByTestId("notifications-needs-you-badge"),
      ).toContainText(String(needsYou));
    }
    await expect(mark).toHaveCount(1);
    // Measured once the mark has finished growing in.
    const history = await boxOf(block.getByTestId("history-button"));
    await expect
      .poll(async () => (await boxOf(mark)).x + (await boxOf(mark)).width)
      .toBeLessThanOrEqual(history.x);
    await pictureTop(page, testInfo, shot);
  }
});

test("at the narrowest width without a band the controls share one row, back at its start and Hide the task list last at its end", async ({
  page,
}, testInfo) => {
  await open(page, "placement=left&account=1&history=1");
  await setStripWidth(page, MIN_STRIP_PX);
  const { back, forward, bell, history, toggle } = await listControlBoxes(page);
  for (const box of [back, forward, bell, history]) {
    expect(overlapVertically(box, toggle)).toBe(true);
  }
  expect(forward.x + forward.width).toBeLessThanOrEqual(bell.x);
  expect(history.x + history.width).toBeLessThanOrEqual(toggle.x);
  const content = await contentEdges(
    page.getByTestId("side-strip-list-controls"),
  );
  expect(Math.abs(back.x - content.start)).toBeLessThan(1);
  expect(Math.abs(toggle.x + toggle.width - content.end)).toBeLessThan(1);
  await pictureTop(page, testInfo, "task-list-top-narrow");
});

/** Sets the root font size, as the interface size setting does, and waits two frames. */
async function setRootFontSize(page: Page, sizePx: number): Promise<void> {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${String(size)}px`;
  }, sizePx);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }),
  );
}

// The title band's rows follow the interface size, beside the traffic lights
// and in full screen, where the row starts at the list's own inset.
for (const layout of ["band", "fullscreen"] as const) {
  for (const fontPx of [15, 16, 20]) {
    test(`${layout} at a ${String(fontPx)}px root font and the minimum stored width keeps the strip at it, 24px or more to drag, and every control inside the strip and clear of the others`, async ({
      page,
    }) => {
      await openLayout(page, layout, "", 3);
      await setRootFontSize(page, fontPx);
      await setStripWidth(page, MIN_STRIP_PX);
      const strip = await boxOf(page.getByTestId("side-tab-strip"));
      expect(strip.width).toBe(MIN_STRIP_PX);
      expect(
        (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
      ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX - 0.5);
      const boxes = Object.values(await listControlBoxes(page));
      for (const [index, box] of boxes.entries()) {
        expect(box.x).toBeGreaterThanOrEqual(strip.x);
        expect(box.x + box.width).toBeLessThanOrEqual(
          strip.x + strip.width + 0.5,
        );
        for (const other of boxes.slice(index + 1)) {
          expect(intersects(box, other)).toBe(false);
        }
      }
    });
  }
}

// With no band, at the largest interface size and the narrowest strip, the
// five controls may not fit one line: the arrows take one line, at its start,
// and the bell, History and toggle the line below, at its end, inside the strip.
for (const placement of ["left", "right"]) {
  test(`with no title band, a 20px root font and the minimum stored width, the controls stay inside the ${placement} strip, the toggle last at the end of its line, with the bell and History on its row`, async ({
    page,
  }) => {
    await open(page, `placement=${placement}&account=1&history=1`);
    await setRootFontSize(page, 20);
    await setStripWidth(page, MIN_STRIP_PX);
    const strip = await boxOf(page.getByTestId("side-tab-strip"));
    const { back, forward, bell, history, toggle } =
      await listControlBoxes(page);
    for (const box of [back, forward, bell, history, toggle]) {
      expect(box.x).toBeGreaterThanOrEqual(strip.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(
        strip.x + strip.width + 0.5,
      );
    }
    for (const box of [bell, history]) {
      expect(overlapVertically(box, toggle)).toBe(true);
    }
    expect(bell.x + bell.width).toBeLessThanOrEqual(history.x);
    expect(history.x + history.width).toBeLessThanOrEqual(toggle.x);
    // Last: nothing of the end group is after the toggle, in order or on screen.
    for (const box of [back, forward, bell, history]) {
      expect(box.y < toggle.y - 0.5 || box.x + box.width <= toggle.x).toBe(
        true,
      );
    }
    // The arrows' own line is above the others and starts the row; the toggle
    // ends the line below.
    const content = await contentEdges(
      page.getByTestId("side-strip-list-controls"),
    );
    expect(overlapVertically(back, forward)).toBe(true);
    expect(back.x + back.width).toBeLessThanOrEqual(forward.x);
    expect(forward.y + forward.height).toBeLessThanOrEqual(toggle.y);
    expect(Math.abs(back.x - content.start)).toBeLessThan(1);
    expect(Math.abs(toggle.x + toggle.width - content.end)).toBeLessThan(1);
  });
}

// A count past 999 prints 99+, so the badge cannot reach Forward or History,
// with no band and with the band.
for (const [name, query, width] of [
  ["no band", "placement=left&account=1&history=1", 240],
  ["the band", "placement=left&wco=mac&account=1&history=1", 400],
] as const) {
  test(`a bell count of 1000 reads 99+ and meets neither Forward nor History, ${name}`, async ({
    page,
  }) => {
    await open(page, query);
    await setStripWidth(page, width);
    const controls = topControls(page);
    await page.evaluate(() =>
      window.__appColumnTopProbe?.setNeedsYouCount(1000),
    );
    const badge = controls.block.locator(NEEDS_YOU_BADGE);
    await expect(badge).toHaveText("99+");
    const box = await settledBox(badge);
    for (const other of [controls.forward, controls.history]) {
      expect(intersects(box, await boxOf(other))).toBe(false);
    }
  });
}

// Pictures of the task list's top in the dark theme, for each strip width
// with and without the title band.
test.describe("task list top, dark theme", () => {
  test.use({ colorScheme: "dark" });

  for (const topCase of TOP_CASES) {
    test(`${topCase.name} picture`, async ({ page }, testInfo) => {
      await openTop(page, topCase);
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      await pictureTop(
        page,
        testInfo,
        `task-list-top-pr1-${topCase.name}-dark`,
      );
    });
  }

  test("band-min picture with a badge of 45", async ({ page }, testInfo) => {
    await openTop(page, TOP_CASES[1]);
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await page.evaluate(() => window.__appColumnTopProbe?.setNeedsYouCount(45));
    const badge = page
      .getByTestId("side-strip-top-block")
      .locator(NEEDS_YOU_BADGE);
    await expect(badge).toContainText("45");
    await settledBox(badge);
    await pictureTop(
      page,
      testInfo,
      "task-list-top-pr1-band-min-badge-45-dark",
    );
  });
});
