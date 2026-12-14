import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { centreOf, nextFrames } from "./support/fixtures.ts";
import {
  MODES,
  PHONES,
  expectOnScreen,
  holdFinger,
  openDrawer,
  readNarrowMenus,
  rowOf,
  tabsState,
  type Mode,
  type Phone,
} from "./support/mobile-drawer.ts";

// What a finger does to a row of the phone's task-list drawer: a tap on its
// card button, a long press that opens its menu, and the group editor under a
// keyboard. Each runs in the browser and in the installed app's drawer.

const KEYBOARD_PX = 310;

/** A row's title, for rows that are not the open task. */
const OTHER_TASK = "Onboarding copy";
const OPEN_TASK = "Fix login redirect";

/**
 * The card of a row, opened by a touch tap on its card button. A touch ends
 * with the mouse leaving the row, which the browser makes up from the tap's own
 * mouse events: here the mouse is on the button for the tap and then moves off.
 */
async function tapOpenCard(
  page: Page,
  title: string,
  phone: Phone,
): Promise<void> {
  const opener = rowOf(page, title).getByTestId("task-list-row-card-opener");
  const { x, y } = await centreOf(opener);
  await page.mouse.move(x, y);
  await page.touchscreen.tap(x, y);
  await expect(page.getByTestId("task-row-hover-card")).toBeVisible();
  await page.mouse.move(phone.width - 4, 4);
}

/** A point on a row's title: not its card button, and a place a click opens the task. */
async function titlePoint(
  page: Page,
  title: string,
  dx: number | null,
): Promise<{ readonly x: number; readonly y: number }> {
  const box = await rowOf(page, title).boundingBox();
  expect(box).not.toBeNull();
  if (box === null) throw new Error("no row");
  return {
    x: dx === null ? box.x + box.width / 2 : dx,
    y: box.y + box.height / 2,
  };
}

function defineCardTests(mode: Mode, phone: Phone): void {
  for (const [kind, title] of [
    ["the open task's", OPEN_TASK],
    ["another task's", OTHER_TASK],
  ] as const) {
    test(`${kind} card, opened by a tap on its button, stays open past the hover delay and its controls work`, async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      await tapOpenCard(page, title, phone);
      const card = page.getByTestId("task-row-hover-card");
      await nextFrames(page, 10);
      // The hover card's own close delay is 150 ms: the wait is the claim.
      await page.waitForTimeout(400);
      await expect(card).toBeVisible();

      const before = await tabsState(page);
      await card.getByRole("button", { name: "Close this task" }).tap();
      await expect
        .poll(async () => (await tabsState(page)).count)
        .toBe(before.count - 1);
    });
  }
}

/** Where a press near the screen's left edge leaves the least room for a submenu. */
function edgePressX(phone: Phone): number {
  return phone.width === 360 ? 71 : 86;
}

/** The Labels submenu is wholly on screen, and so is its Factory row where it has one. */
async function expectLabelsSubmenuOnScreen(
  page: Page,
  phone: Phone,
): Promise<void> {
  await expectSubmenuOnScreen(page, phone);
  const factory = page
    .getByRole("menu")
    .last()
    .getByRole("menuitemcheckbox", { name: /Factory/ });
  if ((await factory.count()) > 0) {
    expectOnScreen(await factory.boundingBox(), phone);
    expectOnScreen(await factory.locator("svg").first().boundingBox(), phone);
  }
}

async function expectSubmenuOnScreen(page: Page, phone: Phone): Promise<void> {
  await expect(page.getByRole("menu")).toHaveCount(2);
  await nextFrames(page, 4);
  expectOnScreen(await page.getByRole("menu").last().boundingBox(), phone);
}

/**
 * An element's text lies on one line: the boxes of its text nodes (not of any
 * inline element inside it) start at tops no more than half a line apart.
 */
async function expectOneLine(text: Locator): Promise<void> {
  await expect(text).toBeVisible();
  const lines = await text.evaluate((element) => {
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    const tolerance = Number.isFinite(lineHeight) ? lineHeight / 2 : 8;
    const tops: number[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      if ((node.textContent ?? "").trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of Array.from(range.getClientRects()))
        tops.push(rect.top);
    }
    tops.sort((a, b) => a - b);
    let count = 0;
    let previous = Number.NEGATIVE_INFINITY;
    for (const top of tops) {
      if (top - previous > tolerance) count += 1;
      previous = top;
    }
    return count;
  });
  expect(lines).toBe(1);
}

/** A submenu of a task row's menu that keeps the width of its rows. */
interface RowsSubmenu {
  /** Its trigger's name in the row's menu. */
  readonly trigger: string;
  /** More fixture params, such as `group=1`. */
  readonly fixture: string | null;
  /** Names its picture files, and its cases. */
  readonly slug: string;
  /** Asserts the rows that wrapped in a squeezed submenu lie on one line. */
  readonly expectRowsOnOneLine: (submenu: Locator) => Promise<void>;
}

const LABELS_SUBMENU: RowsSubmenu = {
  trigger: "Labels",
  fixture: null,
  slug: "labels",
  expectRowsOnOneLine: async (submenu) => {
    await expectOneLine(
      submenu
        .getByRole("menuitemcheckbox", { name: /Factory/ })
        .getByText("This task couldn't be read."),
    );
    await expectOneLine(submenu.getByText("Manage labels…"));
  },
};

/** The fixture's group, which the open row is not in, so its trigger reads Add to group. */
const GROUP_SUBMENU: RowsSubmenu = {
  trigger: "Add to group",
  fixture: "group=1",
  slug: "group",
  expectRowsOnOneLine: async (submenu) => {
    await expectOneLine(submenu.getByText("New group…"));
    await expectOneLine(submenu.getByText("Work", { exact: true }));
  },
};

const ROWS_SUBMENUS = [LABELS_SUBMENU, GROUP_SUBMENU];

/** The submenu keeps the width of its rows, however narrow the room beside its menu. */
async function expectRowsReadable(
  page: Page,
  phone: Phone,
  kind: RowsSubmenu,
): Promise<void> {
  await expectLabelsSubmenuOnScreen(page, phone);
  const submenu = page.getByRole("menu").last();
  // A clone laid out alone gives the width its rows want, whatever room the
  // popper left beside the menu, so a squeezed submenu is told from a narrow one.
  const { width, natural, screen } = await submenu.evaluate((element) => {
    const clone = element.cloneNode(true);
    if (!(clone instanceof HTMLElement)) throw new Error("not an element");
    clone.removeAttribute("id");
    clone.style.cssText =
      "position:fixed;left:0;top:0;width:max-content;max-width:none;translate:none;transform:none;visibility:hidden";
    document.body.append(clone);
    const naturalWidth = clone.getBoundingClientRect().width;
    clone.remove();
    return {
      width: element.getBoundingClientRect().width,
      natural: naturalWidth,
      screen: window.innerWidth,
    };
  });
  expect(natural).toBeGreaterThan(0);
  expect(width).toBeGreaterThanOrEqual(Math.min(natural, screen) - 1);
  await kind.expectRowsOnOneLine(submenu);
}

/** A picture of the 360-wide browser case, for a person to look at. */
async function saveSubmenuShot(shot: {
  readonly page: Page;
  readonly mode: Mode;
  readonly phone: Phone;
  readonly testInfo: TestInfo;
  readonly name: string;
}): Promise<void> {
  if (shot.mode.app || shot.phone.width !== 360) return;
  await shot.page.screenshot({ path: shot.testInfo.outputPath(shot.name) });
}

function defineMenuTests(mode: Mode, phone: Phone): void {
  for (const [where, dx] of [
    ["the row's centre", null],
    ["x=100", 100],
    [
      `the narrowest press point, x=${String(edgePressX(phone))}`,
      edgePressX(phone),
    ],
  ] as const) {
    test(`a row's menu opened at ${where} is wholly on screen, and so is its Add to group submenu`, async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      const point = await titlePoint(page, OTHER_TASK, dx);
      await page.mouse.click(point.x, point.y, { button: "right" });
      const menu = page.getByRole("menu").first();
      await expect(menu).toBeVisible();
      await nextFrames(page, 4);
      expectOnScreen(await menu.boundingBox(), phone);

      await page.getByRole("menuitem", { name: "Add to group" }).hover();
      await expectSubmenuOnScreen(page, phone);
    });
  }

  for (const kind of ROWS_SUBMENUS) {
    for (const dx of [100, edgePressX(phone)]) {
      test(`a row's ${kind.trigger} submenu, at a press at x=${String(dx)}, keeps its rows readable and stays open under the pointer`, async ({
        page,
      }, testInfo) => {
        await page.clock.install();
        await openDrawer(page, mode, kind.fixture);
        const point = await titlePoint(page, OTHER_TASK, dx);
        await page.mouse.click(point.x, point.y, { button: "right" });
        await expect(page.getByRole("menu").first()).toBeVisible();

        await page.getByRole("menuitem", { name: kind.trigger }).hover();
        await expectRowsReadable(page, phone, kind);
        // Radix's submenu timers (100 ms to open, 300 ms of pointer grace) run on the
        // installed clock: advancing it past them is the claim.
        await page.clock.runFor(600);
        await expect(page.getByRole("menu")).toHaveCount(2);
        await saveSubmenuShot({
          page,
          mode,
          phone,
          testInfo,
          name: `${kind.slug}-submenu-360-hover.png`,
        });
      });
    }
  }

  if (phone.width === 360) {
    test("the keyboard moving to another row closes a Labels submenu a resting pointer held open, leaving one submenu", async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      const point = await titlePoint(page, OTHER_TASK, edgePressX(phone));
      await page.mouse.click(point.x, point.y, { button: "right" });
      const menu = page.getByRole("menu").first();
      await expect(menu).toBeVisible();
      const labels = page.getByRole("menuitem", {
        name: "Labels",
        exact: true,
      });
      await labels.hover();
      await expect(page.getByRole("menu")).toHaveCount(2);
      await nextFrames(page, 10);

      // The mouse stays where it is: only the keyboard moves from here.
      await page.keyboard.press("ArrowDown");
      await nextFrames(page, 4);
      await page.keyboard.press("ArrowDown");
      await nextFrames(page, 4);
      await page.keyboard.press("ArrowRight");
      await nextFrames(page, 10);

      await expect(labels).not.toHaveAttribute("aria-expanded", "true");
      await expect(page.getByRole("menu")).toHaveCount(2);
      await expect(
        menu.locator('[role="menuitem"][aria-expanded="true"]'),
      ).toHaveCount(1);
    });
  }

  test.describe("by touch", () => {
    test.use({ hasTouch: true });

    test("a finger held on a row until its menu opens keeps the menu and the drawer, and its lift opens no task", async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      const before = await tabsState(page);
      const point = await titlePoint(page, OTHER_TASK, null);
      const finger = await holdFinger(page, point, 900);
      await expect(page.getByRole("menu").first()).toBeVisible();
      // Chrome follows a held touch's lift with the click of its own.
      await finger.lift();
      await nextFrames(page, 10);

      await expect(page.getByRole("menu").first()).toBeVisible();
      await expect(page.getByTestId("mobile-task-list")).toBeVisible();
      expect((await tabsState(page)).active).toBe(before.active);
    });

    test("a menu held open near the left edge keeps its Add to group submenu on screen", async ({
      page,
    }) => {
      await openDrawer(page, mode, null);
      const point = await titlePoint(page, OTHER_TASK, edgePressX(phone));
      const finger = await holdFinger(page, point, 900);
      await expect(page.getByRole("menu").first()).toBeVisible();
      await finger.lift();
      await nextFrames(page, 10);
      await page.getByRole("menuitem", { name: "Add to group" }).tap();
      await expectSubmenuOnScreen(page, phone);
    });

    for (const kind of ROWS_SUBMENUS) {
      for (const dx of [100, edgePressX(phone)]) {
        test(`a ${kind.trigger} submenu opened by a long press at x=${String(dx)} and a tap keeps its rows readable`, async ({
          page,
        }, testInfo) => {
          await openDrawer(page, mode, kind.fixture);
          const point = await titlePoint(page, OTHER_TASK, dx);
          const finger = await holdFinger(page, point, 900);
          await expect(page.getByRole("menu").first()).toBeVisible();
          await finger.lift();
          await nextFrames(page, 10);
          await page.getByRole("menuitem", { name: kind.trigger }).tap();
          await expectRowsReadable(page, phone, kind);
          await saveSubmenuShot({
            page,
            mode,
            phone,
            testInfo,
            name: `${kind.slug}-submenu-360-tap.png`,
          });
        });
      }
    }
  });
}

function defineTouchMenuRowTests(mode: Mode, phone: Phone): void {
  test.describe("on touch", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("every row of Add to group's submenu is at least a finger tall, and a row of one line is as tall as the menu's own rows", async ({
      page,
    }) => {
      await openDrawer(page, mode, "group=1");
      const menus = await readNarrowMenus(page, edgePressX(phone));
      const labels = menus.parent[0];
      expect(labels.height).toBeGreaterThanOrEqual(44);
      expect(menus.submenu.length).toBeGreaterThanOrEqual(2);
      for (const row of menus.submenu) {
        expect(row.height).toBeGreaterThanOrEqual(44);
        // A row that wraps takes its extra lines; one that does not is the menu's row.
        if (row.lines === 1) {
          expect(row.height, `${row.name} is as tall as Labels`).toBeCloseTo(
            labels.height,
            0,
          );
        }
      }
    });

    test("no word runs out of a row of Add to group's submenu, where it is narrowest", async ({
      page,
    }) => {
      await openDrawer(page, mode, "group=1");
      const menus = await readNarrowMenus(page, edgePressX(phone));
      expect(menus.submenu.length).toBeGreaterThanOrEqual(2);
      for (const row of menus.submenu) {
        expect(
          row.overflow,
          `${row.name} runs out of its row`,
        ).toBeLessThanOrEqual(0.5);
      }
    });
  });
}

/**
 * A browser's keyboard, as the page sees it: a visual viewport 310px shorter
 * than the window. The page's `visualViewport` is replaced before it loads by
 * an object with the fields the placement reads (width, height, offsets, scale)
 * and the resize event, since Chromium on a desktop cannot shrink it for real.
 */
const FAKE_VISUAL_VIEWPORT = `
  const fake = new EventTarget();
  Object.assign(fake, {
    width: window.innerWidth,
    height: window.innerHeight,
    offsetLeft: 0,
    offsetTop: 0,
    pageLeft: 0,
    pageTop: 0,
    scale: 1,
  });
  Object.defineProperty(window, "visualViewport", {
    value: fake,
    configurable: true,
  });
  window.__setVisualViewportHeight = (height) => {
    fake.height = height;
    fake.dispatchEvent(new Event("resize"));
  };
`;

function defineBrowserKeyboardTest(mode: Mode, phone: Phone): void {
  test("a group's editor in a browser is not squeezed by a keyboard that shrinks the visual viewport", async ({
    page,
  }) => {
    await page.addInitScript(FAKE_VISUAL_VIEWPORT);
    await openDrawer(page, mode, "group=high");
    await page
      .getByTestId("side-tab-group-label-fixture-group")
      .click({ button: "right" });
    const editor = page.locator('[data-slot="popover-content"]');
    await expect(editor).toBeVisible();
    await nextFrames(page, 6);
    const natural = (await editor.boundingBox())?.height ?? 0;

    const reduced = phone.height - KEYBOARD_PX;
    await page.evaluate(`window.__setVisualViewportHeight(${String(reduced)})`);
    await nextFrames(page, 10);

    // Room below the label for the whole editor: it keeps its height, and
    // nothing in it scrolls.
    const box = await editor.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) return;
    expect(box.height).toBeGreaterThanOrEqual(natural - 1);
    expect(
      await editor.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    ).toBe(true);
    const buttons = editor.getByRole("button");
    for (let index = 0; index < (await buttons.count()); index += 1) {
      const buttonBox = await buttons.nth(index).boundingBox();
      expect(buttonBox).not.toBeNull();
      if (buttonBox === null) continue;
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(reduced);
    }
  });
}

function defineKeyboardTest(mode: Mode, phone: Phone): void {
  test("a group's editor keeps its buttons above the soft keyboard", async ({
    page,
  }) => {
    await openDrawer(page, mode, "group=1");
    await page
      .getByTestId("side-tab-group-label-fixture-group")
      .click({ button: "right" });
    const editor = page.locator('[data-slot="popover-content"]');
    await expect(editor).toBeVisible();

    // The installed app writes the keyboard's height first, then its state.
    await page.evaluate(
      'document.documentElement.style.setProperty("--keyboard-inset", "310px")',
    );
    await page.evaluate(
      'import("/src/lib/native-keyboard.ts").then((m) => m.setNativeKeyboardState({ open: true, transitioning: false }))',
    );
    await nextFrames(page, 10);

    const buttons = editor.getByRole("button");
    const count = await buttons.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const box = await buttons.nth(index).boundingBox();
      expect(box).not.toBeNull();
      if (box === null) continue;
      expect(box.y + box.height).toBeLessThanOrEqual(
        phone.height - KEYBOARD_PX,
      );
    }
  });
}

for (const mode of MODES) {
  for (const phone of PHONES) {
    test.describe(`${mode.name} ${phone.name}`, () => {
      test.use({
        viewport: { width: phone.width, height: phone.height },
        deviceScaleFactor: 1,
      });
      test.describe("by touch", () => {
        test.use({ hasTouch: true });
        defineCardTests(mode, phone);
      });
      defineMenuTests(mode, phone);
      defineTouchMenuRowTests(mode, phone);
      defineKeyboardTest(mode, phone);
      if (!mode.app) defineBrowserKeyboardTest(mode, phone);
    });
  }
}
