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
      readonly setStripWidth: (widthPx: number) => void;
      readonly setNeedsYouCount: (count: number) => void;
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

// The task list's controls: the environment switcher, the bell and History,
// then back, forward and "Hide the task list" last, in one row, the second
// group wrapping onto a row of its own, at the end, when the list is too
// narrow. Under a macOS title band the band keeps its height: it holds both
// groups while they fit with room to drag; otherwise, as before, it holds
// back, forward and the toggle, and the first group is the row below it.
//
// Pictures: each case attaches the task list's top.
// TASK_LIST_TOP_SHOTS_DIR=<dir> also writes them into <dir>.

const TOP_SHOTS_DIR = process.env.TASK_LIST_TOP_SHOTS_DIR;

/** The room the title band keeps free to drag the window by. */
const TITLE_BAND_MIN_DRAG_PX = 24;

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

/** The six controls in their order, as boxes. */
async function listControlBoxes(page: Page): Promise<ReadonlyArray<Box>> {
  const block = page.getByTestId("side-strip-top-block");
  const controls = [
    block.getByTestId("task-list-environment-switcher"),
    block.getByTestId("notifications-bell"),
    block.getByTestId("history-button"),
    block.getByTestId("history-nav-back"),
    block.getByTestId("history-nav-forward"),
    block.getByRole("button", { name: "Hide the task list" }),
  ];
  const boxes: Box[] = [];
  for (const control of controls) {
    await expect(control).toBeVisible();
    boxes.push(await boxOf(control));
  }
  return boxes;
}

function overlapVertically(a: Box, b: Box): boolean {
  return a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Where the title band put the first group, on each of the next `frames`
 * frames: "band" when the band holds it, "below" when the row below does,
 * anything else when neither or both do.
 */
function bandArrangements(page: Page, frames: number): Promise<string[]> {
  return page.evaluate(async (count) => {
    const seen: string[] = [];
    for (let frame = 0; frame < count; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const inBand =
        document.querySelector(
          '[data-testid="side-strip-title-row"] [data-testid="task-list-environment-switcher"]',
        ) !== null;
      const below =
        document.querySelector(
          '[data-testid="side-strip-list-controls-below-band"] [data-testid="task-list-environment-switcher"]',
        ) !== null;
      if (inBand === below) seen.push("neither or both");
      else seen.push(inBand ? "band" : "below");
    }
    return seen;
  }, frames);
}

test("the task list's six controls share one row at the default width, Hide the task list last", async ({
  page,
}, testInfo) => {
  await open(page, "placement=left&account=1&history=1");
  const boxes = await listControlBoxes(page);
  for (const box of boxes) {
    expect(overlapVertically(box, boxes[0])).toBe(true);
  }
  const toggle = boxes[5];
  for (const box of boxes.slice(0, 5)) {
    expect(box.x + box.width).toBeLessThanOrEqual(toggle.x);
  }
  await pictureTop(page, testInfo, "task-list-top-one-row");
});

test("the bell's mark stays clear of History beside it, a dot or a count, with the six controls still in one row", async ({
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
    const boxes = await listControlBoxes(page);
    for (const box of boxes) {
      expect(overlapVertically(box, boxes[0])).toBe(true);
    }
    await pictureTop(page, testInfo, shot);
  }
});

test("at a narrow width the second group wraps onto its own row at the end, Hide the task list still last", async ({
  page,
}, testInfo) => {
  await open(page, "placement=left&account=1&history=1");
  await setStripWidth(page, 192);
  const boxes = await listControlBoxes(page);
  const [switcher, bell, history, back, forward, toggle] = boxes;
  for (const box of [bell, history]) {
    expect(overlapVertically(box, switcher)).toBe(true);
  }
  for (const box of [back, forward]) {
    expect(overlapVertically(box, toggle)).toBe(true);
  }
  expect(toggle.y).toBeGreaterThanOrEqual(switcher.y + switcher.height);
  expect(back.x + back.width).toBeLessThanOrEqual(forward.x);
  expect(forward.x + forward.width).toBeLessThanOrEqual(toggle.x);
  // At the end: the toggle's right edge meets the row's.
  const row = await boxOf(page.getByTestId("side-strip-list-controls"));
  expect(Math.abs(row.x + row.width - (toggle.x + toggle.width))).toBeLessThan(
    1,
  );
  await pictureTop(page, testInfo, "task-list-top-narrow");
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

test("under a narrow macOS title band the band keeps its height, a drag area and back, forward and the toggle, clear of the traffic lights, and the first group is the row below", async ({
  page,
}, testInfo) => {
  await open(page, "placement=left&wco=mac&account=1&history=1");
  await setStripWidth(page, 192);
  const bandLocator = page.getByTestId("side-strip-title-row");
  const band = await boxOf(bandLocator);
  expect(band.height).toBe(40);
  expect(await appRegionOf(bandLocator)).toBe("drag");
  const leadingInset = await bandLocator.evaluate(
    (node) => Number.parseFloat(getComputedStyle(node).paddingLeft) || 0,
  );
  const [switcher, bell, history, back, forward, toggle] =
    await listControlBoxes(page);
  for (const box of [back, forward, toggle]) {
    expect(box.x).toBeGreaterThanOrEqual(band.x + leadingInset);
    expect(box.x + box.width).toBeLessThanOrEqual(band.x + band.width);
    expect(overlapVertically(box, band)).toBe(true);
  }
  expect(forward.x + forward.width).toBeLessThanOrEqual(toggle.x);
  for (const box of [switcher, bell, history]) {
    expect(box.y).toBeGreaterThanOrEqual(band.y + band.height);
  }
  // The gap between the arrows and the toggle is free to drag the window by.
  expect(
    (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
  ).toBeGreaterThan(0);
  await pictureTop(page, testInfo, "task-list-top-title-band-narrow");
});

test("under a wide macOS title band both groups sit in the band with room to drag, Hide the task list last", async ({
  page,
}, testInfo) => {
  await open(page, "placement=left&wco=mac&account=1&history=1");
  await setStripWidth(page, 400);
  const band = await boxOf(page.getByTestId("side-strip-title-row"));
  const boxes = await listControlBoxes(page);
  for (const box of boxes) {
    expect(overlapVertically(box, band)).toBe(true);
  }
  const toggle = boxes[5];
  for (const box of boxes.slice(0, 5)) {
    expect(box.x + box.width).toBeLessThanOrEqual(toggle.x);
  }
  expect(
    (await boxOf(page.getByTestId("side-strip-title-band-gap"))).width,
  ).toBeGreaterThanOrEqual(TITLE_BAND_MIN_DRAG_PX);
  await expect(
    page.getByTestId("side-strip-list-controls-below-band"),
  ).toHaveCount(0);
  await pictureTop(page, testInfo, "task-list-top-title-band-wide");
});

test("at the width where the macOS title band stops holding both groups, a pixel either way gives one steady arrangement, resizing up or down", async ({
  page,
}) => {
  await open(page, "placement=left&wco=mac&account=1&history=1");
  await setStripWidth(page, 400);
  expect(await bandArrangements(page, 2)).toEqual(["band", "band"]);
  // The gap shrinks pixel for pixel with the list: the band holds both
  // groups down to the width that leaves exactly the room to drag.
  const gap = (await boxOf(page.getByTestId("side-strip-title-band-gap")))
    .width;
  const holdsBoth = Math.ceil(400 - (gap - TITLE_BAND_MIN_DRAG_PX));
  const steps: ReadonlyArray<readonly [number, string]> = [
    [holdsBoth, "band"],
    [holdsBoth - 1, "below"],
    [holdsBoth, "band"],
    [holdsBoth - 1, "below"],
    [holdsBoth - 2, "below"],
    [holdsBoth + 1, "band"],
  ];
  for (const [width, expected] of steps) {
    await setStripWidth(page, width);
    expect({ width, seen: await bandArrangements(page, 8) }).toEqual({
      width,
      seen: Array.from({ length: 8 }, () => expected),
    });
  }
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

// Crossing the width moves the first group (the filter, the bell and History)
// between the band and the row below it, and back, forward and the toggle
// stay in the band's row: none of them is created again, so the focus a
// control had and the filter's open menu survive the move.
test("crossing the title band's width keeps each control as it was, a focused History button focused", async ({
  page,
}) => {
  await open(page, "placement=left&wco=mac&account=1&history=1");
  await setStripWidth(page, 400);
  expect(await bandArrangements(page, 2)).toEqual(["band", "band"]);

  const block = page.getByTestId("side-strip-top-block");
  const kept = {
    start: block.getByTestId("side-strip-list-controls-start"),
    back: block.getByTestId("history-nav-back"),
    forward: block.getByTestId("history-nav-forward"),
    toggle: block.getByRole("button", { name: "Hide the task list" }),
  };
  for (const [name, control] of Object.entries(kept)) {
    await tag(control, `__kept_${name}`);
  }
  const history = block.getByTestId("history-button");
  await history.focus();
  await expect(history).toBeFocused();

  await setStripWidth(page, 192);
  expect(await bandArrangements(page, 8)).toEqual(
    Array.from({ length: 8 }, () => "below"),
  );

  // The same elements, the first group now in the row below the band.
  for (const [name, control] of Object.entries(kept)) {
    expect({ name, same: await isTagged(control, `__kept_${name}`) }).toEqual({
      name,
      same: true,
    });
  }
  await expect(
    page
      .getByTestId("side-strip-list-controls-below-band")
      .getByTestId("side-strip-list-controls-start"),
  ).toHaveCount(1);
  await expect(history).toBeFocused();

  // And back into the band.
  await setStripWidth(page, 400);
  expect(await bandArrangements(page, 8)).toEqual(
    Array.from({ length: 8 }, () => "band"),
  );
  for (const [name, control] of Object.entries(kept)) {
    expect({ name, same: await isTagged(control, `__kept_${name}`) }).toEqual({
      name,
      same: true,
    });
  }
  await expect(history).toBeFocused();
});

test("crossing the title band's width leaves the environment filter's menu open", async ({
  page,
}) => {
  await open(page, "placement=left&wco=mac&account=1&history=1");
  await setStripWidth(page, 400);
  const start = page
    .getByTestId("side-strip-top-block")
    .getByTestId("side-strip-list-controls-start");
  await tag(start, "__kept_start");
  await page.getByTestId("task-list-environment-switcher").click();
  await expect(page.getByRole("menu")).toBeVisible();

  await setStripWidth(page, 192);
  expect(await bandArrangements(page, 8)).toEqual(
    Array.from({ length: 8 }, () => "below"),
  );

  await expect(page.getByRole("menu")).toBeVisible();
  expect(await isTagged(start, "__kept_start")).toBe(true);

  await setStripWidth(page, 400);
  expect(await bandArrangements(page, 8)).toEqual(
    Array.from({ length: 8 }, () => "band"),
  );
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await isTagged(start, "__kept_start")).toBe(true);
});
