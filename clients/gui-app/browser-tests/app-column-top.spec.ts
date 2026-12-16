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
      readonly setSwitcherSelection: (
        selection: "all" | "pair" | "personal" | "team",
      ) => void;
      readonly setTeamLabel: (teamLabel: string) => Promise<void>;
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

// A window narrower than the phone header's breakpoint, in a browser with no
// in-window menu, draws the mobile header whatever the placement.
test("tabs at the top, under the mobile header of a narrow window, draw no soundtrack or music button, and the content starts under the header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 800 });
  // This fixture is a development build, which offers a soundtrack.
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
  test(`with 12 open tasks at ${String(width)}px the window does not scroll sideways and the task list's section + takes the pointer`, async ({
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
      page
        .getByTestId("side-tab-strip")
        .getByRole("button", { name: /^New (task )?in / })
        .first(),
    );
    expect(await page.evaluate(() => window.__appColumnTopErrors)).toEqual([]);
  });
}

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

// The task list's controls: the environment switcher alone at the start, then
// back, forward, the bell, History and "Hide the task list" last at the end,
// in one row, the end group wrapping onto a row of its own when the list is
// too narrow. The switcher is an icon like the bell's, with a count beside it
// when some environments are ticked, and boxed only on the row the end group
// wrapped away from. Under a macOS title band the band keeps its height and is never
// narrower than 314px, where the icon (with a count) always fits beside the end
// group with 24px left to drag by. A list of one section also has that
// section's "+": where it does not fit beside the icon, it is alone in the row
// below the band, at its end (the switcher is then "split" from it).
//
// Pictures: each case attaches the task list's top.
// TASK_LIST_TOP_SHOTS_DIR=<dir> also writes them into <dir>.

const TOP_SHOTS_DIR = process.env.TASK_LIST_TOP_SHOTS_DIR;

/** The room the title band keeps free to drag the window by. */
const TITLE_BAND_MIN_DRAG_PX = 24;

/** The narrowest strip a title band draws, at the fixture's 82px inset. */
const TITLE_BAND_MIN_STRIP_PX = 314;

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

/** The task list's six controls. */
function topControls(page: Page) {
  const block = page.getByTestId("side-strip-top-block");
  return {
    block,
    switcher: block.getByTestId("task-list-environment-switcher"),
    back: block.getByTestId("history-nav-back"),
    forward: block.getByTestId("history-nav-forward"),
    bell: block.getByTestId("notifications-bell"),
    history: block.getByTestId("history-button"),
    toggle: block.getByRole("button", { name: "Hide the task list" }),
  };
}

/** The six controls in screen order, as boxes. */
async function listControlBoxes(page: Page): Promise<{
  readonly switcher: Box;
  readonly back: Box;
  readonly forward: Box;
  readonly bell: Box;
  readonly history: Box;
  readonly toggle: Box;
}> {
  const controls = topControls(page);
  for (const control of [
    controls.switcher,
    controls.back,
    controls.forward,
    controls.bell,
    controls.history,
    controls.toggle,
  ]) {
    await expect(control).toBeVisible();
  }
  return {
    switcher: await boxOf(controls.switcher),
    back: await boxOf(controls.back),
    forward: await boxOf(controls.forward),
    bell: await boxOf(controls.bell),
    history: await boxOf(controls.history),
    toggle: await boxOf(controls.toggle),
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

/**
 * What the switcher is on each of the next `frames` frames: "icon" in the title
 * band or the plain row, "split" when it is the band's icon and the lone
 * section's "+" is alone in the row below, "boxed" in the plain row's wrapped
 * first line, "below" when it is boxed in the row below the band, "both" when
 * it is in the band and the row below.
 */
function topArrangements(page: Page, frames: number): Promise<string[]> {
  return page.evaluate(async (count) => {
    const seen: string[] = [];
    for (let frame = 0; frame < count; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const switcher = document.querySelector(
        '[data-testid="task-list-environment-switcher"]',
      );
      const inBand = Boolean(
        switcher?.closest('[data-testid="side-strip-title-row"]'),
      );
      const below = Boolean(
        switcher?.closest(
          '[data-testid="side-strip-list-controls-below-band"]',
        ),
      );
      const plusBelow =
        document.querySelector(
          '[data-testid="side-strip-list-controls-below-band"] [data-testid="task-list-switcher-row-new"]',
        ) !== null;
      const form = switcher?.getAttribute("data-form") ?? "none";
      if (inBand && below) seen.push("both");
      else if (below) seen.push("below");
      else if (inBand && form === "icon" && plusBelow) seen.push("split");
      else seen.push(form);
    }
    return seen;
  }, frames);
}

/** `count` frames of one arrangement. */
function steady(count: number, arrangement: string): string[] {
  return Array.from({ length: count }, () => arrangement);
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

function openMacList(page: Page, query: string, tabs: number): Promise<void> {
  return openLayout(page, "band", query, tabs);
}

function nextFrames(page: Page, count: number): Promise<void> {
  return page.evaluate(async (frames) => {
    for (let frame = 0; frame < frames; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }, count);
}

const SEVERAL_SECTIONS = "";
const ONE_SECTION = "&host=1&listing=1&ticked=personal";
const SOME_TICKED = "&host=1&listing=1&ticked=pair";

/**
 * The lowest strip width, from `from` down to `floor`, at which the
 * arrangement is still `wide`: the strip is stepped down a pixel at a time
 * until it changes.
 */
async function lowestWidthHolding(
  page: Page,
  wide: string,
  from: number,
  floor: number,
): Promise<number> {
  for (let width = from; width >= floor; width -= 1) {
    await setStripWidth(page, width);
    const seen = await topArrangements(page, 2);
    if (seen[1] !== wide) {
      if (width === from) throw new Error(`not ${wide} at ${String(from)}`);
      return width + 1;
    }
  }
  throw new Error(`still ${wide} at ${String(floor)}`);
}

interface TopCase {
  readonly name: string;
  readonly query: string;
  readonly band: boolean;
  /** A stored width to set, or `null` for the default the fixture starts at. */
  readonly storedWidth: number | null;
}

// The strip's default width and its minimum expanded width, with the macOS
// title band and without it. Under the band a stored 192 reads as 314.
const TOP_CASES: ReadonlyArray<TopCase> = [
  {
    name: "band-default",
    query: "placement=left&wco=mac&account=1&history=1",
    band: true,
    storedWidth: null,
  },
  {
    name: "band-min",
    query: "placement=left&wco=mac&account=1&history=1",
    band: true,
    storedWidth: 192,
  },
  {
    name: "noband-default",
    query: "placement=left&account=1&history=1",
    band: false,
    storedWidth: null,
  },
  {
    name: "noband-min",
    query: "placement=left&account=1&history=1",
    band: false,
    storedWidth: 192,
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
    test("bell and History sit directly before the collapse toggle in one row, in screen order and in tab order", async ({
      page,
    }) => {
      await openTop(page, topCase);
      const controls = topControls(page);
      const { back, forward, bell, history, toggle } =
        await listControlBoxes(page);
      for (const box of [back, forward, bell, history]) {
        expect(overlapVertically(box, toggle)).toBe(true);
      }
      expect(back.x + back.width).toBeLessThanOrEqual(forward.x);
      expect(forward.x + forward.width).toBeLessThanOrEqual(bell.x);
      expect(bell.x + bell.width).toBeLessThanOrEqual(history.x);
      expect(history.x + history.width).toBeLessThanOrEqual(toggle.x);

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

    test("the switcher's group holds neither the bell nor History, which are in the end group or the band after it", async ({
      page,
    }) => {
      await openTop(page, topCase);
      const controls = topControls(page);
      const start = controls.block.getByTestId(
        "side-strip-list-controls-start",
      );
      await expect(
        start.getByTestId("task-list-environment-switcher"),
      ).toHaveCount(1);
      await expect(start.getByTestId("notifications-bell")).toHaveCount(0);
      await expect(start.getByTestId("history-button")).toHaveCount(0);

      const boxes = await listControlBoxes(page);
      if (topCase.band) {
        // The switcher is in the row below the band, or in the band before
        // the end group's controls.
        const holder = await controls.switcher.evaluate((node) =>
          node.closest(
            '[data-testid="side-strip-list-controls-below-band"]',
          ) !== null
            ? "below"
            : "band",
        );
        if (holder === "below") {
          const row = controls.block.getByTestId(
            "side-strip-list-controls-below-band",
          );
          await expect(row.getByTestId("notifications-bell")).toHaveCount(0);
          await expect(row.getByTestId("history-button")).toHaveCount(0);
          expect(boxes.switcher.y).toBeGreaterThanOrEqual(
            boxes.toggle.y + boxes.toggle.height,
          );
        }
        const band = controls.block.getByTestId(
          "side-strip-title-band-controls",
        );
        await expect(band.getByTestId("notifications-bell")).toHaveCount(1);
        await expect(band.getByTestId("history-button")).toHaveCount(1);
      } else {
        const end = controls.block.getByTestId("side-strip-list-controls-end");
        await expect(end.getByTestId("notifications-bell")).toHaveCount(1);
        await expect(end.getByTestId("history-button")).toHaveCount(1);
        const sameRow = overlapVertically(boxes.switcher, boxes.toggle);
        if (sameRow) {
          expect(boxes.switcher.x + boxes.switcher.width).toBeLessThanOrEqual(
            boxes.back.x,
          );
        } else {
          expect(boxes.toggle.y).toBeGreaterThanOrEqual(
            boxes.switcher.y + boxes.switcher.height,
          );
        }
      }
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
          controls.switcher,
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
      test("the title band is 40px, a drag area with the bell, History and toggle inside it, clear of the traffic lights, no-drag, and 24px or more to drag by", async ({
        page,
      }) => {
        await openTop(page, topCase);
        const controls = topControls(page);
        const bandLocator = page.getByTestId("side-strip-title-row");
        const band = await boxOf(bandLocator);
        expect(band.height).toBe(40);
        expect(await appRegionOf(bandLocator)).toBe("drag");
        const leadingInset = await bandLocator.evaluate(
          (node) => Number.parseFloat(getComputedStyle(node).paddingLeft) || 0,
        );
        const { bell, history, toggle } = await listControlBoxes(page);
        for (const box of [bell, history, toggle]) {
          expect(box.x).toBeGreaterThanOrEqual(band.x + leadingInset);
          expect(box.x + box.width).toBeLessThanOrEqual(band.x + band.width);
          expect(box.y).toBeGreaterThanOrEqual(band.y);
          expect(box.y + box.height).toBeLessThanOrEqual(band.y + band.height);
        }
        expect(await appRegionOf(controls.bell)).toBe("no-drag");
        expect(await appRegionOf(controls.history)).toBe("no-drag");
        expect(
          (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
        ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX);
      });
    }
  });
}

test("a strip stored at 192 under the title band draws 314 wide, and at its default width too; without a band 192 and 240 stand", async ({
  page,
}) => {
  await open(page, "placement=left&wco=mac&account=1&history=1");
  const strip = page.getByTestId("side-tab-strip");
  await expect
    .poll(async () => (await boxOf(strip)).width)
    .toBe(TITLE_BAND_MIN_STRIP_PX);
  await setStripWidth(page, 192);
  await expect
    .poll(async () => (await boxOf(strip)).width)
    .toBe(TITLE_BAND_MIN_STRIP_PX);
  await setStripWidth(page, 400);
  await expect.poll(async () => (await boxOf(strip)).width).toBe(400);
});

test("without a title band the strip keeps its 240px default and its 192px minimum", async ({
  page,
}) => {
  await open(page, "placement=left&account=1&history=1");
  const strip = page.getByTestId("side-tab-strip");
  await expect.poll(async () => (await boxOf(strip)).width).toBe(240);
  await setStripWidth(page, 192);
  await expect.poll(async () => (await boxOf(strip)).width).toBe(192);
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

test("at the narrowest width without a band the end group wraps onto its own row at the end, Hide the task list still last", async ({
  page,
}, testInfo) => {
  await open(page, "placement=left&account=1&history=1");
  await setStripWidth(page, 192);
  const { switcher, back, forward, bell, history, toggle } =
    await listControlBoxes(page);
  for (const box of [back, forward, bell, history]) {
    expect(overlapVertically(box, toggle)).toBe(true);
  }
  await expect(topControls(page).switcher).toHaveAttribute(
    "data-form",
    "boxed",
  );
  expect(toggle.y).toBeGreaterThanOrEqual(switcher.y + switcher.height);
  expect(forward.x + forward.width).toBeLessThanOrEqual(bell.x);
  expect(history.x + history.width).toBeLessThanOrEqual(toggle.x);
  // At the end: the toggle's right edge meets the row's.
  const row = await boxOf(page.getByTestId("side-strip-list-controls"));
  expect(Math.abs(row.x + row.width - (toggle.x + toggle.width))).toBeLessThan(
    1,
  );
  await pictureTop(page, testInfo, "task-list-top-narrow");
});

test("without a band at the default width, with several sections, the switcher is the icon and shares the first row with the end group", async ({
  page,
}) => {
  await openLayout(page, "plain", SEVERAL_SECTIONS, 3);
  const { switcher, back, toggle } = await listControlBoxes(page);
  await expect(topControls(page).switcher).toHaveAttribute("data-form", "icon");
  await expect(topControls(page).switcher).toHaveText("");
  expect(overlapVertically(switcher, toggle)).toBe(true);
  expect(switcher.x + switcher.width).toBeLessThanOrEqual(back.x);
});

test("the environment switcher's menu opens at the width of the controls' row", async ({
  page,
}) => {
  await open(page, "placement=left&account=1&history=1");
  const row = await boxOf(page.getByTestId("side-strip-list-controls"));
  await page.getByTestId("task-list-environment-switcher").click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  // Measured once the menu has finished opening, which zooms it in.
  await expect
    .poll(async () => Math.abs((await boxOf(menu)).width - row.width))
    .toBeLessThan(1);
});

test("at the title band's floor, with several sections, the band keeps its height, a drag area, the switcher as an icon, back, forward, the bell, History and the toggle, clear of the traffic lights", async ({
  page,
}, testInfo) => {
  await openMacList(page, SEVERAL_SECTIONS, 3);
  await setStripWidth(page, 192);
  const bandLocator = page.getByTestId("side-strip-title-row");
  const band = await boxOf(bandLocator);
  expect(band.height).toBe(40);
  expect(await appRegionOf(bandLocator)).toBe("drag");
  const leadingInset = await bandLocator.evaluate(
    (node) => Number.parseFloat(getComputedStyle(node).paddingLeft) || 0,
  );
  const { switcher, back, forward, bell, history, toggle } =
    await listControlBoxes(page);
  await expect(topControls(page).switcher).toHaveAttribute("data-form", "icon");
  expect(await topArrangements(page, 4)).toEqual(steady(4, "icon"));
  for (const box of [switcher, back, forward, bell, history, toggle]) {
    expect(box.x).toBeGreaterThanOrEqual(band.x + leadingInset);
    expect(box.x + box.width).toBeLessThanOrEqual(band.x + band.width);
    expect(overlapVertically(box, band)).toBe(true);
  }
  expect(switcher.x + switcher.width).toBeLessThanOrEqual(back.x);
  expect(forward.x + forward.width).toBeLessThanOrEqual(bell.x);
  expect(history.x + history.width).toBeLessThanOrEqual(toggle.x);
  // The gap between the controls is free to drag the window by.
  expect(
    (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
  ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX);
  await expect(
    page.getByTestId("side-strip-list-controls-below-band"),
  ).toHaveCount(0);
  await pictureTop(page, testInfo, "task-list-top-title-band-narrow");
});

test("at the title band's floor, with one section, the switcher is the band's icon and the section's + is alone in the row below, at its end", async ({
  page,
}, testInfo) => {
  await openMacList(page, ONE_SECTION, 3);
  await setStripWidth(page, 192);
  const band = await boxOf(page.getByTestId("side-strip-title-row"));
  const { switcher, toggle } = await listControlBoxes(page);
  expect(await topArrangements(page, 4)).toEqual(steady(4, "split"));
  expect(overlapVertically(switcher, toggle)).toBe(true);
  const plus = await boxOf(page.getByTestId("task-list-switcher-row-new"));
  expect(plus.y).toBeGreaterThanOrEqual(band.y + band.height);
  const row = await boxOf(
    page.getByTestId("side-strip-list-controls-below-band"),
  );
  expect(plus.x).toBeGreaterThan(row.x + row.width / 2);
  expect(plus.x + plus.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
  expect(
    (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
  ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX);
  await pictureTop(page, testInfo, "task-list-top-title-band-split");
});

test("under a wide macOS title band the switcher is the icon in the band with room to drag, Hide the task list last", async ({
  page,
}, testInfo) => {
  await openMacList(page, SEVERAL_SECTIONS, 3);
  await setStripWidth(page, 400);
  const band = await boxOf(page.getByTestId("side-strip-title-row"));
  const { switcher, back, forward, bell, history, toggle } =
    await listControlBoxes(page);
  await expect(topControls(page).switcher).toHaveAttribute("data-form", "icon");
  expect(await topArrangements(page, 2)).toEqual(steady(2, "icon"));
  for (const box of [switcher, back, forward, bell, history, toggle]) {
    expect(overlapVertically(box, band)).toBe(true);
  }
  // On screen: the switcher, the gap, then back, forward, bell, History, toggle.
  const inOrder = [switcher, back, forward, bell, history, toggle];
  for (let index = 1; index < inOrder.length; index += 1) {
    expect(inOrder[index - 1].x + inOrder[index - 1].width).toBeLessThanOrEqual(
      inOrder[index].x,
    );
  }
  expect(
    (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
  ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX);
  await expect(
    page.getByTestId("side-strip-list-controls-below-band"),
  ).toHaveCount(0);
  await pictureTop(page, testInfo, "task-list-top-title-band-wide");
});

/** Marks a node with a property only that node has, so a copy would not. */
async function tag(locator: Locator, name: string): Promise<void> {
  await locator.evaluate((node, key) => {
    Reflect.set(node, key, true);
  }, name);
}

async function isTagged(locator: Locator, name: string): Promise<boolean> {
  return locator.evaluate((node, key) => Reflect.get(node, key) === true, name);
}

// Each crossing: where the list is, the sections it has, a width where the
// roomier arrangement is drawn, the width of the narrower one, and the two
// arrangements either side. Where the title band cannot be narrower than 314px
// the switcher is the band's icon and, with one section, the "+" leaves it for
// the row below; with no band the icon gives way to the boxed switcher on the
// first line of a wrapped row.
const CROSSINGS = [
  {
    name: "the icon and the section's + split from it",
    layout: "band",
    query: ONE_SECTION,
    from: 360,
    narrowWidth: TITLE_BAND_MIN_STRIP_PX,
    wide: "icon",
    narrow: "split",
  },
  {
    name: "the icon and the boxed switcher below it",
    layout: "plain",
    query: SEVERAL_SECTIONS,
    from: 260,
    narrowWidth: 192,
    wide: "icon",
    narrow: "boxed",
  },
] as const;

for (const crossing of CROSSINGS) {
  test(`at the width where the switcher changes between ${crossing.name}, a pixel either way gives one steady arrangement, resizing up or down`, async ({
    page,
  }) => {
    await openLayout(page, crossing.layout, crossing.query, 3);
    await setStripWidth(page, crossing.from);
    expect(await topArrangements(page, 2)).toEqual(steady(2, crossing.wide));
    const holds = await lowestWidthHolding(
      page,
      crossing.wide,
      crossing.from,
      crossing.narrowWidth,
    );
    expect(holds - 2).toBeGreaterThanOrEqual(crossing.narrowWidth);
    // Moving to the roomier arrangement takes a couple of pixels more than
    // staying in it, so the pixels at the crossing may be either, but each one
    // holds one arrangement, however it is reached.
    const steps: ReadonlyArray<readonly [number, readonly string[]]> = [
      [holds + 3, [crossing.wide]],
      [holds - 1, [crossing.narrow]],
      [holds + 1, [crossing.wide, crossing.narrow]],
      [holds - 1, [crossing.narrow]],
      [holds - 2, [crossing.narrow]],
      [holds + 3, [crossing.wide]],
      [holds, [crossing.wide, crossing.narrow]],
    ];
    for (const [width, allowed] of steps) {
      await setStripWidth(page, width);
      const seen = await topArrangements(page, 8);
      expect({ width, steady: new Set(seen).size }).toEqual({
        width,
        steady: 1,
      });
      expect({ width, allowed: allowed.includes(seen[0]) }).toEqual({
        width,
        allowed: true,
      });
    }
  });
}

// Crossing a width changes the switcher's form, and with one section moves the
// section's "+" to the row below the band, and back; the switcher, back,
// forward, the bell, History and the toggle stay where they are: none of them
// is created again, so the focus a control had and the open menu survive.
test.describe("crossing the switcher's widths", () => {
  for (const crossing of CROSSINGS) {
    test(`between ${crossing.name} keeps each control as it was, a focused switcher focused${crossing.narrow === "split" ? ", and a focused +" : ""}`, async ({
      page,
    }) => {
      await openLayout(page, crossing.layout, crossing.query, 3);
      await setStripWidth(page, crossing.from);
      expect(await topArrangements(page, 2)).toEqual(steady(2, crossing.wide));

      const block = page.getByTestId("side-strip-top-block");
      const kept: Record<string, Locator> = {
        start: block.getByTestId("side-strip-list-controls-start"),
        switcher: block.getByTestId("task-list-environment-switcher"),
        back: block.getByTestId("history-nav-back"),
        forward: block.getByTestId("history-nav-forward"),
        bell: block.getByTestId("notifications-bell"),
        history: block.getByTestId("history-button"),
        toggle: block.getByRole("button", { name: "Hide the task list" }),
      };
      const plus = block
        .getByTestId("task-list-switcher-row-new")
        .getByRole("button");
      if (crossing.narrow === "split") kept.plus = plus;
      for (const [name, control] of Object.entries(kept)) {
        await tag(control, `__kept_${name}`);
      }
      const expectKept = async (): Promise<void> => {
        for (const [name, control] of Object.entries(kept)) {
          expect({
            name,
            same: await isTagged(control, `__kept_${name}`),
          }).toEqual({ name, same: true });
        }
      };

      for (const focused of crossing.narrow === "split"
        ? [kept.switcher, plus]
        : [kept.switcher]) {
        await focused.focus();
        await expect(focused).toBeFocused();

        await setStripWidth(page, crossing.narrowWidth);
        expect(await topArrangements(page, 8)).toEqual(
          steady(8, crossing.narrow),
        );
        await expectKept();
        await expect(focused).toBeFocused();

        await setStripWidth(page, crossing.from);
        expect(await topArrangements(page, 8)).toEqual(
          steady(8, crossing.wide),
        );
        await expectKept();
        await expect(focused).toBeFocused();
      }
    });

    test(`between ${crossing.name} leaves the environment filter's menu open`, async ({
      page,
    }) => {
      await openLayout(page, crossing.layout, crossing.query, 3);
      await setStripWidth(page, crossing.from);
      const start = page
        .getByTestId("side-strip-top-block")
        .getByTestId("side-strip-list-controls-start");
      await tag(start, "__kept_start");
      await page.getByTestId("task-list-environment-switcher").click();
      await expect(page.getByRole("menu")).toBeVisible();

      await setStripWidth(page, crossing.narrowWidth);
      expect(await topArrangements(page, 8)).toEqual(
        steady(8, crossing.narrow),
      );
      await expect(page.getByRole("menu")).toBeVisible();
      expect(await isTagged(start, "__kept_start")).toBe(true);

      await setStripWidth(page, crossing.from);
      expect(await topArrangements(page, 8)).toEqual(steady(8, crossing.wide));
      await expect(page.getByRole("menu")).toBeVisible();
      expect(await isTagged(start, "__kept_start")).toBe(true);
    });
  }
});

// With one section the "+" is the control that moves, and it must stay the
// window's no-drag area wherever it is, and keep the keyboard focus across the
// crossing, up or down, with no tooltip drawn by the move.
test.describe("the lone section's + across the split crossing", () => {
  // In full screen the strip's floor is 8px of inset and 232px at 16px.
  const FULL_SCREEN_FLOOR_16_PX = 240;

  const plusOf = (page: Page): Locator =>
    page.getByTestId("task-list-switcher-row-new").getByRole("button");

  test("is no-drag in the row below at the floor, and again after widening to 360 and back", async ({
    page,
  }) => {
    await openLayout(page, "band", ONE_SECTION, 3);
    await setStripWidth(page, TITLE_BAND_MIN_STRIP_PX);
    expect(await topArrangements(page, 4)).toEqual(steady(4, "split"));
    expect(await appRegionOf(plusOf(page))).toBe("no-drag");

    await setStripWidth(page, 360);
    expect(await topArrangements(page, 4)).toEqual(steady(4, "icon"));
    expect(await appRegionOf(plusOf(page))).toBe("no-drag");

    await setStripWidth(page, TITLE_BAND_MIN_STRIP_PX);
    expect(await topArrangements(page, 4)).toEqual(steady(4, "split"));
    expect(await appRegionOf(plusOf(page))).toBe("no-drag");
  });

  for (const direction of ["up", "down"] as const) {
    test(`keeps its focus, with no tooltip shown, stepping a pixel ${direction} across the crossing in full screen at 16px`, async ({
      page,
    }) => {
      await openLayout(page, "fullscreen", ONE_SECTION, 3);
      await setRootFontSize(page, 16);
      const holds = await lowestWidthHolding(
        page,
        "icon",
        300,
        FULL_SCREEN_FLOOR_16_PX,
      );
      // A couple of pixels past `holds` keep the icon however it is reached.
      const from = direction === "up" ? holds - 1 : holds + 3;
      const to = direction === "up" ? holds + 3 : holds - 1;
      await setStripWidth(page, from);
      const plus = plusOf(page);
      await plus.focus();
      await expect(plus).toBeFocused();

      const step = direction === "up" ? 1 : -1;
      for (let width = from + step; width !== to + step; width += step) {
        await setStripWidth(page, width);
      }
      expect(await topArrangements(page, 8)).toEqual(
        steady(8, direction === "up" ? "icon" : "split"),
      );
      await expect(plus).toBeFocused();
      // The "+" shows its own tooltip while it holds the keyboard focus; the
      // switcher's must not be drawn.
      await expect(
        page.getByRole("tooltip").filter({ hasText: /environment/i }),
      ).toHaveCount(0);
    });
  }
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

// The title band's floor follows the interface size: the leading inset plus
// the controls' rem-derived width, and never under 232px.
for (const fontPx of [15, 16, 20]) {
  for (const stored of [192, null]) {
    test(`under the title band at a ${String(fontPx)}px root font the strip keeps its floor (stored ${stored === null ? "default" : String(stored)}), 24px or more to drag, and the bell, History and toggle in the band`, async ({
      page,
    }) => {
      await open(page, "placement=left&wco=mac&account=1&history=1");
      await setRootFontSize(page, fontPx);
      if (stored !== null) await setStripWidth(page, stored);
      const bandLocator = page.getByTestId("side-strip-title-row");
      const inset = await bandLocator.evaluate(
        (node) => Number.parseFloat(getComputedStyle(node).paddingLeft) || 0,
      );
      const strip = page.getByTestId("side-tab-strip");
      // The fixture's inset is 82px: 314 at 15 and 16px, 82 + 257.5 + 26
      // at 20px, where the controls' rem-derived width outgrows 232.
      const expected =
        fontPx === 20 ? inset + 12.875 * fontPx + 26 : inset + 232;
      await expect
        .poll(async () => (await boxOf(strip)).width)
        .toBeGreaterThanOrEqual(Math.floor(expected));
      expect((await boxOf(strip)).width).toBeGreaterThanOrEqual(inset + 232);
      if (stored === 192) {
        expect(Math.abs((await boxOf(strip)).width - expected)).toBeLessThan(
          1.5,
        );
      }
      const band = await boxOf(bandLocator);
      expect(
        (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
      ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX - 0.5);
      const { bell, history, toggle } = await listControlBoxes(page);
      for (const box of [bell, history, toggle]) {
        expect(box.x).toBeGreaterThanOrEqual(band.x + inset);
        expect(box.x + box.width).toBeLessThanOrEqual(band.x + band.width);
        expect(box.y).toBeGreaterThanOrEqual(band.y);
        expect(box.y + box.height).toBeLessThanOrEqual(band.y + band.height);
      }
    });
  }
}

// The type sizes the interface allows run from 10 to 20px; 15 is the default.
const TYPE_SIZES = [15, 16, 20] as const;

// At the default width the switcher is the icon at every type size, under the
// band and in full screen, whatever is ticked: with several sections or
// some ticked it is the icon with a count; with one section the "+" is alone
// in the row below.
for (const layout of ["band", "fullscreen"] as const) {
  for (const fontPx of TYPE_SIZES) {
    for (const [name, query, expected, count] of [
      ["several sections", SEVERAL_SECTIONS, "icon", ""],
      ["2 ticked", SOME_TICKED, "icon", "2"],
      ["one section", ONE_SECTION, "split", ""],
    ] as const) {
      test(`at its default width ${layout === "band" ? "under the title band" : "in full screen"} at a ${String(fontPx)}px root font, with ${name}, the switcher is ${expected === "icon" ? "the icon" : "the icon with the + alone below"}`, async ({
        page,
      }) => {
        await openLayout(page, layout, query, 3);
        await setRootFontSize(page, fontPx);
        expect(await topArrangements(page, 8)).toEqual(steady(8, expected));
        await expect(topControls(page).switcher).toHaveText(count);
        expect(
          (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
        ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX - 0.5);
      });
    }
  }
}

// In full screen the window's controls are hidden, so the strip's floor is the
// row's own 0.5rem inset and the controls, not the traffic lights' inset.
for (const fontPx of [16, 20] as const) {
  test(`in full screen at a ${String(fontPx)}px root font a stored 192 draws at least the floor, with 24px or more to drag by and no control past the strip's right edge`, async ({
    page,
  }) => {
    await openLayout(page, "fullscreen", SEVERAL_SECTIONS, 3);
    await setRootFontSize(page, fontPx);
    await setStripWidth(page, 192);
    const floor = 8 + Math.max(232, 12.875 * fontPx + 26);
    const strip = page.getByTestId("side-tab-strip");
    await expect
      .poll(async () => (await boxOf(strip)).width)
      .toBeGreaterThanOrEqual(Math.floor(floor));
    const stripBox = await boxOf(strip);
    expect(
      (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
    ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX - 0.5);
    const rights = await page
      .getByTestId("side-strip-top-block")
      .locator("button, a")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().right),
      );
    for (const right of rights) {
      expect(right).toBeLessThanOrEqual(stripBox.x + stripBox.width + 0.5);
    }
  });
}

// A type size change, or the window leaving full screen, changes the room each
// control takes while the strip's width is held: the switcher then settles on
// one arrangement and stays on it, never flipping between two.
for (const [name, layout, query, width] of [
  ["full screen, several sections", "fullscreen", SEVERAL_SECTIONS, 276],
  ["full screen, one section", "fullscreen", ONE_SECTION, 276],
  ["the plain row, one section", "plain", ONE_SECTION, 287],
] as const) {
  test(`changing the type size from 16px to 20px with the strip held at ${String(width)}px leaves the switcher on one arrangement, ${name}`, async ({
    page,
  }) => {
    await openLayout(page, layout, query, 3);
    await setRootFontSize(page, 16);
    await setStripWidth(page, width);
    await setRootFontSize(page, 20);
    const seen = await topArrangements(page, 16);
    expect({ seen: [...new Set(seen)].length }).toEqual({ seen: 1 });
  });
}

// The icon's tooltip is for a hover or a focus that shows. Neither survives the
// strip shrinking to the floor: no tooltip is drawn once the pointer has left,
// or the focus has gone.
test("a hovered then left, or focused then blurred, icon draws no tooltip after the strip shrinks to the floor", async ({
  page,
}) => {
  await openMacList(page, SOME_TICKED, 3);
  await setStripWidth(page, 370);
  const switcher = topControls(page).switcher;

  await switcher.hover();
  await expect(page.getByRole("tooltip")).toHaveText("2 environments");
  await page.mouse.move(900, 600, { steps: 10 });
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await switcher.focus();
  await expect(page.getByRole("tooltip")).toHaveText("2 environments");
  await switcher.blur();
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await setStripWidth(page, TITLE_BAND_MIN_STRIP_PX);
  await nextFrames(page, 4);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

// With no band, at the largest interface size and the narrowest strip, the
// five end controls may not fit one line: the arrows take one line and the
// bell, History and toggle the line below, at the end, inside the strip.
for (const placement of ["left", "right"]) {
  test(`with no title band, a 20px root font and a stored 192, the controls stay inside the ${placement} strip, the toggle last at the end of its line, with the bell and History on its row`, async ({
    page,
  }) => {
    await open(page, `placement=${placement}&account=1&history=1`);
    await setRootFontSize(page, 20);
    await setStripWidth(page, 192);
    const strip = await boxOf(page.getByTestId("side-tab-strip"));
    const { switcher, back, forward, bell, history, toggle } =
      await listControlBoxes(page);
    for (const box of [switcher, back, forward, bell, history, toggle]) {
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
    // At the end of its line: the end group's right edge meets the row's.
    const end = await boxOf(page.getByTestId("side-strip-list-controls-end"));
    expect(
      Math.abs(end.x + end.width - (toggle.x + toggle.width)),
    ).toBeLessThan(1.5);
  });
}

// A count past 999 prints 99+, so the badge cannot reach Forward or History,
// with no band and with the band holding the switcher.
for (const [name, query, width] of [
  ["no band", "placement=left&account=1&history=1", 240],
  [
    "the band holding the switcher",
    "placement=left&wco=mac&account=1&history=1",
    400,
  ],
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

test("under the title band the resize handle reads the strip's drawn width, not the stored 192", async ({
  page,
}) => {
  await open(page, "placement=left&wco=mac&account=1&history=1");
  await setStripWidth(page, 192);
  const strip = await boxOf(page.getByTestId("side-tab-strip"));
  await expect(
    page.getByTestId("side-tab-strip-resize-handle"),
  ).toHaveAttribute("aria-valuenow", String(Math.round(strip.width)));
});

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

// Pictures of the switcher in the task list's top, in each theme, at the
// default type size of 15px.
for (const scheme of ["dark", "light"] as const) {
  test.describe(`task list top, switcher pictures, ${scheme} theme`, () => {
    test.use({ colorScheme: scheme });

    test("pictures", async ({ page }, testInfo) => {
      const picture = (name: string): Promise<void> =>
        pictureTop(page, testInfo, `${name}-${scheme}`);
      const select = (selection: "all" | "pair" | "personal" | "team") =>
        page.evaluate((next) => {
          window.__appColumnTopProbe?.setSwitcherSelection(next);
        }, selection);
      const teamQuery = "&host=1&listing=1";

      await openLayout(page, "band", teamQuery, 3);
      await setRootFontSize(page, 15);
      await expect(page.locator("html")).toHaveClass(
        scheme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
      );
      await picture("mac-default-all");
      await setStripWidth(page, 400);
      await picture("mac-wide-400-all");

      await select("pair");
      await setStripWidth(page, 240);
      await picture("mac-default-some");

      await select("personal");
      await expect(
        page
          .getByTestId("side-strip-list-controls-below-band")
          .getByTestId("task-list-switcher-row-new"),
      ).toBeVisible();
      await picture("mac-default-one-split");

      // One team with a long name: the icon is all the row holds, and the name
      // is in full in the tooltip.
      const longName = "Platform Infrastructure and Reliability";
      const switcher = topControls(page).switcher;
      const expectNameInTooltip = async (): Promise<void> => {
        await switcher.focus();
        await expect(page.getByRole("tooltip")).toHaveText(longName);
      };

      await select("team");
      await page.evaluate(
        (label) => window.__appColumnTopProbe?.setTeamLabel(label),
        longName,
      );
      await setStripWidth(page, 400);
      await expect(switcher).toHaveAttribute("data-form", "icon");
      const band = await boxOf(page.getByTestId("side-strip-title-row"));
      const button = await boxOf(switcher);
      expect(button.x + button.width).toBeLessThanOrEqual(
        (await boxOf(topControls(page).back)).x,
      );
      expect(button.y).toBeGreaterThanOrEqual(band.y);
      expect(button.y + button.height).toBeLessThanOrEqual(
        band.y + band.height,
      );
      await expectNameInTooltip();
      await picture("mac-wide-400-long-name");

      await switcher.evaluate((node) => node.blur());
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await setStripWidth(page, 240);
      await expect(switcher).toHaveAttribute("data-form", "icon");
      await expectNameInTooltip();
      await picture("mac-default-long-name");

      await openLayout(page, "plain", teamQuery, 3);
      await setRootFontSize(page, 15);
      await select("all");
      await setStripWidth(page, 240);
      await picture("nomac-240-all");
      await setStripWidth(page, 192);
      await picture("nomac-192-wrapped");

      await select("personal");
      await setStripWidth(page, 240);
      await picture("nomac-240-one");

      await select("team");
      await page.evaluate(
        (label) => window.__appColumnTopProbe?.setTeamLabel(label),
        longName,
      );
      await expectNameInTooltip();
      await picture("nomac-240-long-name");
    });
  });
}
