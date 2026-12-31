import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  board,
  boxOnBoard,
  pickOnBoard,
  pointOnBoard,
  serveBoardsFromPage,
  waitForViewportSteady,
  type ProbeWindow,
} from "./support/canvas-play.ts";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import { lineSays, NOT_FOUND } from "./support/comment-line.ts";
import {
  holdBoardAnswers,
  installAnswerHold,
  releaseAnswers,
  waitForHeldAnswer,
} from "./support/held-page-answers.ts";
import { hoverUntilOutlined } from "./support/selection-outline.ts";

// A comment being written on a canvas, after its reader has been away (another
// tab, pane or task), has dragged the canvas, or has expanded the view: the box
// has the keyboard again if it had it before, and only then. Back from another
// task, what the comment is on is outlined again. Chromium drops the focus of
// what is hidden and a page's press reaches the app only as a relay, neither of
// which jsdom does.

// Wide enough for both boards in each half of a split.
test.use({ viewport: { width: 2200, height: 900 }, actionTimeout: 10_000 });

const WORDS = "words";
const BOX = '[data-slot="anchored-draft-popover"]';
const DISCARD_QUESTION =
  "Discard this comment draft? Unsaved text will be lost.";

function field(page: Page): Locator {
  return page.locator(`${BOX} [contenteditable]`);
}

/** The pane the comment is written in, with a second view behind its tab. */
function first(page: Page): Locator {
  return page.getByTestId("pane-first");
}

/** The pane beside it, with a view of the same canvas. */
function beside(page: Page): Locator {
  return page.getByTestId("pane-beside");
}

async function pressTab(page: Page, view: string): Promise<void> {
  await page.getByTestId(`tab-item-${view}`).click();
}

/** Every question asked: none of these ways of leaving or returning asks one. */
function questions(page: Page): readonly string[] {
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  return asked;
}

/** Opens the split task, with both panes' canvases drawn. */
async function open(page: Page, query: string): Promise<void> {
  await serveBoardsFromPage(page, "");
  await page.goto(`${fixture("canvas-play")}?tabs${query}`);
  await page.waitForFunction(
    () => (window as ProbeWindow).__playProbe?.ready === true,
  );
  for (const pane of [first(page), beside(page)])
    await expect(board(pane, "A").locator('[data-tid="name"]')).toHaveText("A");
}

async function comment(page: Page): Promise<void> {
  await first(page).getByRole("button", { name: "Comments" }).click();
  await pickOnBoard(page, first(page), "A", '[data-tid="name"]');
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(WORDS);
  await expect(field(page)).toHaveText(WORDS);
}

/** Comments from the select tool, which leaves the canvas's tools there. */
async function commentBesideTools(page: Page): Promise<void> {
  await pickOnBoard(page, first(page), "A", '[data-tid="name"]');
  await first(page)
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(WORDS);
}

/** A place on a pane's canvas with nothing drawn on it. */
async function blankOf(
  pane: Locator,
): Promise<{ readonly x: number; readonly y: number }> {
  const box = await boxOf(pane);
  return { x: box.x + 300, y: box.y + 700 };
}

/**
 * Drags the first pane's canvas from `at` with a button that only moves it. The
 * canvas takes the keyboard at the press, as it does at any.
 */
async function dragFrom(
  page: Page,
  at: { readonly x: number; readonly y: number },
  button: "middle" | "right",
): Promise<void> {
  const drawn = first(page).locator('iframe[title="A"]');
  const before = await boxOf(drawn);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button });
  await page.mouse.move(at.x + 40, at.y - 30, { steps: 5 });
  await expect(field(page)).not.toBeFocused();
  await page.mouse.up({ button });
  await expect
    .poll(async () => (await boxOf(drawn)).x - before.x)
    .toBeGreaterThan(20);
}

/** Drags from blank canvas. */
async function drag(page: Page, button: "middle" | "right"): Promise<void> {
  await dragFrom(page, await blankOf(first(page)), button);
}

/** The first pane's board A, as the canvas draws it. */
function boardNode(page: Page): Locator {
  return first(page).locator(
    '.react-flow__node[data-id="board:boards/a.html"]',
  );
}

/** Presses a board's title, which puts the keyboard on the board. */
async function pressBoardTitle(page: Page): Promise<void> {
  await boardNode(page).locator("[data-canvas-board-handle]").click();
  await expect(boardNode(page)).toBeFocused();
}

async function pressBlankBeside(page: Page): Promise<void> {
  const at = await blankOf(beside(page));
  await page.mouse.click(at.x, at.y);
}

/** Plays board A beside, and answers a press into its page. */
async function playBeside(page: Page): Promise<() => Promise<void>> {
  await beside(page).getByRole("button", { name: "Play A on canvas" }).click();
  // The app's cover is off the board once a frame without it has been painted.
  await nextFrames(page, 2);
  return async () => {
    const at = await pointOnBoard(beside(page), "A", '[data-tid="name"]');
    await page.mouse.click(at.x, at.y);
    await expect(beside(page).locator('iframe[title="A"]')).toBeFocused();
  };
}

/** Puts the keyboard on the menu button at the canvas's top, as a reader does. */
async function useZoomMenu(page: Page): Promise<void> {
  const zoom = first(page).getByRole("button", { name: /, zoom$/ });
  await zoom.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(zoom).toBeFocused();
}

async function expand(page: Page): Promise<Locator> {
  await first(page)
    .getByRole("button", { name: "Expand", exact: true })
    .click();
  const close = page.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeVisible();
  return close;
}

async function expectKeyboardBack(page: Page): Promise<void> {
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(" more");
  await expect(field(page)).toHaveText(`${WORDS} more`);
}

/**
 * The box is on show, has had its frame to ask, and was not given keys. The
 * letter typed is no shortcut, and presses no button that has the keyboard.
 */
async function expectKeyboardAway(page: Page): Promise<void> {
  await expect(field(page)).toBeVisible();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  await expect(field(page)).not.toBeFocused();
  await page.keyboard.type("q");
  await expect(field(page)).toHaveText(WORDS);
}

interface Trip {
  readonly from: string;
  /** Leaves the comment's tile, and answers how to come back. */
  readonly leave: (page: Page) => Promise<() => Promise<void>>;
}

const otherTab: Trip = {
  from: "another tab of its pane",
  leave: async (page) => {
    await pressTab(page, "play-tile-behind");
    await expect(field(page)).toBeHidden();
    return () => pressTab(page, "play-tile");
  },
};

const TRIPS: readonly Trip[] = [
  otherTab,
  {
    from: "another task",
    leave: async (page) => {
      await page.getByRole("button", { name: "Other task" }).click();
      await expect(field(page)).toBeHidden();
      return () => page.getByRole("button", { name: "This task" }).click();
    },
  },
  {
    from: "a pane beside, pressed and then closed",
    leave: async (page) => {
      await pressBlankBeside(page);
      await expect(field(page)).not.toBeFocused();
      return () =>
        beside(page).getByRole("button", { name: "Close group" }).click();
    },
  },
  {
    from: "another pane, by its tab",
    leave: async (page) => {
      await pressTab(page, "play-tile-beside");
      await expect(field(page)).not.toBeFocused();
      return () => pressTab(page, "play-tile");
    },
  },
  {
    from: "another tab, by the keys",
    leave: async (page) => {
      await page.keyboard.press("Alt+Digit2");
      await expect(field(page)).toBeHidden();
      return () => page.keyboard.press("Alt+Digit1");
    },
  },
  {
    from: "another task, by the keys",
    leave: async (page) => {
      await page.keyboard.press("Alt+Digit3");
      await expect(field(page)).toBeHidden();
      return () => page.keyboard.press("Alt+Digit3");
    },
  },
];

test.describe("the keyboard on coming back to a comment", () => {
  for (const trip of TRIPS)
    test(`is the box's again, back from ${trip.from}`, async ({ page }) => {
      const asked = questions(page);
      await open(page, "");
      await comment(page);

      const back = await trip.leave(page);
      await back();

      await expectKeyboardBack(page);
      expect(asked).toEqual([]);
    });

  for (const change of ["move", "extend", "clear"] as const) {
    test(`keeps the selection on a quick return by the keys (${change})`, async ({
      page,
    }) => {
      await open(page, "");
      await comment(page);
      await page.keyboard.press("End");
      if (change === "clear") {
        await page.keyboard.press("ArrowLeft");
        await nextFrames(page, 2);
      }

      // Turn both ways in one task. Chrome can hide the box before delivering
      // selectionchange, or clear the range before it blurs the hidden box.
      await field(page).evaluate(async (box, change) => {
        const turn = (code: string) =>
          window.dispatchEvent(
            new KeyboardEvent("keydown", { code, altKey: true }),
          );
        const selection = document.getSelection();
        if (!selection) throw new Error("No comment selection");
        if (change === "clear") selection.removeAllRanges();
        else selection.modify(change, "backward", "character");
        turn("Digit2");
        await Promise.resolve();
        if (box.getClientRects().length !== 0)
          throw new Error("Comment still visible");
        selection.removeAllRanges();
        turn("Digit1");
      }, change);

      await expect(field(page)).toBeFocused();
      await page.keyboard.type("smith");
      await expect(field(page)).toHaveText(
        change === "extend" ? "wordsmith" : "wordsmiths",
      );
    });
  }

  for (const way of [
    { by: "its tab", back: (page: Page) => pressTab(page, "play-tile") },
    {
      by: "closing that pane",
      back: (page: Page) =>
        beside(page).getByRole("button", { name: "Close group" }).click(),
    },
  ])
    test(`is the box's again after a press on a page in the other pane, back by ${way.by}`, async ({
      page,
    }) => {
      const asked = questions(page);
      await open(page, "");
      const pressPage = await playBeside(page);
      await comment(page);

      await pressPage();
      await way.back(page);

      await expectKeyboardBack(page);
      expect(asked).toEqual([]);
    });

  for (const put of [
    { on: "a board's title", put: pressBoardTitle },
    { on: "a button over the canvas", put: useZoomMenu },
  ])
    test(`stays away when it was put on ${put.on} before leaving`, async ({
      page,
    }) => {
      const asked = questions(page);
      await open(page, "");
      await comment(page);
      await put.put(page);
      await expect(field(page)).not.toBeFocused();

      const back = await otherTab.leave(page);
      await back();

      await expectKeyboardAway(page);
      expect(asked).toEqual([]);
    });

  test("stays away when a press on nothing took it before leaving", async ({
    page,
  }) => {
    await open(page, "");
    await comment(page);
    // Beside the buttons over the task, where nothing takes the keyboard.
    await page.mouse.click(600, 8);
    await expect(field(page)).not.toBeFocused();

    const back = await otherTab.leave(page);
    await back();

    await expectKeyboardAway(page);
  });

  // A page's press is told to the app only after the page has the keyboard, so
  // what counts is where the keyboard was when that press was made.
  test("stays away when it was put on a board's title, and a page in the other pane was pressed", async ({
    page,
  }) => {
    await open(page, "");
    const pressPage = await playBeside(page);
    await comment(page);
    await pressBoardTitle(page);
    await expect(field(page)).not.toBeFocused();

    await pressPage();
    await pressTab(page, "play-tile");

    await expectKeyboardAway(page);
  });

  test("is the box's again when it was brought back to the box, and a page in the other pane was pressed", async ({
    page,
  }) => {
    await open(page, "");
    const pressPage = await playBeside(page);
    await comment(page);
    await useZoomMenu(page);
    await field(page).click();
    await expect(field(page)).toBeFocused();

    await pressPage();
    await pressTab(page, "play-tile");

    await expectKeyboardBack(page);
  });

  for (const press of [
    {
      on: "a board's title",
      press: (page: Page) =>
        boardNode(page).locator("[data-canvas-board-handle]").click(),
      has: boardNode,
    },
    {
      on: "a comment's pin",
      press: (page: Page) =>
        first(page).getByRole("button", { name: "Open comment 1" }).click(),
      has: (page: Page) =>
        first(page).getByRole("button", { name: "Open comment 1" }),
    },
  ])
    test(`stays where a press on ${press.on} that brings the reader back puts it`, async ({
      page,
    }) => {
      const asked = questions(page);
      await open(page, "");
      await comment(page);
      await pressBlankBeside(page);
      await expect(field(page)).not.toBeFocused();

      await press.press(page);

      await expect(press.has(page)).toBeFocused();
      await expectKeyboardAway(page);
      await expect(press.has(page)).toBeFocused();
      expect(asked).toEqual([]);
    });

  test("is left alone for a box in a dock, which would raise a phone's keyboard", async ({
    page,
  }) => {
    await open(page, "&dock");
    await comment(page);
    await expect(page.locator(`[data-fixture-dock] ${BOX}`)).toBeVisible();

    await pressTab(page, "play-tile-behind");
    await expect(field(page)).not.toBeFocused();
    await pressTab(page, "play-tile");

    await expectKeyboardAway(page);
  });
});

/** The bell over the task, with its notifications. */
function bell(page: Page): Locator {
  return page.getByRole("button", { name: /^Notifications/ });
}

/** Presses the bell, and waits until its notifications are open, or shut. */
async function pressBell(page: Page, opens: boolean): Promise<void> {
  await bell(page).click();
  await expect(bell(page)).toHaveAttribute("aria-expanded", String(opens));
}

// What covers the task and then closes is not a return to the comment: the
// keyboard stays on the control it was put on, and only where it is on nothing
// does the box take it back.
test.describe("the keyboard through what covers the task", () => {
  for (const cover of [
    {
      over: "the notifications, shut by the bell",
      openAndShut: async (page: Page) => {
        await pressBell(page, true);
        await pressBell(page, false);
      },
      control: bell,
    },
    {
      over: "the notifications, shut by Escape",
      openAndShut: async (page: Page) => {
        await pressBell(page, true);
        await page.keyboard.press("Escape");
        await expect(bell(page)).toHaveAttribute("aria-expanded", "false");
      },
      control: bell,
    },
    {
      over: "the notifications, shut by a press on another control",
      openAndShut: async (page: Page) => {
        await pressBell(page, true);
        await page.getByRole("button", { name: "This task" }).click();
        await expect(bell(page)).toHaveAttribute("aria-expanded", "false");
      },
      control: (page: Page) => page.getByRole("button", { name: "This task" }),
    },
    {
      over: "a dialog opened from outside the tile",
      openAndShut: async (page: Page) => {
        await page.getByRole("button", { name: "Open dialog" }).click();
        const dialog = page.getByRole("dialog", { name: "Over the task" });
        await dialog.getByRole("button", { name: "Close" }).click();
        await expect(dialog).toHaveCount(0);
      },
      control: (page: Page) =>
        page.getByRole("button", { name: "Open dialog" }),
    },
  ])
    test(`stays on the control that shut ${cover.over}`, async ({ page }) => {
      const asked = questions(page);
      await open(page, "&overlays");
      await comment(page);

      await cover.openAndShut(page);

      await expect(cover.control(page)).toBeFocused();
      await expectKeyboardAway(page);
      await expect(cover.control(page)).toBeFocused();
      expect(asked).toEqual([]);
    });

  test("is the box's again once what covered the task is shut with the keyboard on nothing", async ({
    page,
  }) => {
    const asked = questions(page);
    await open(page, "&overlays");
    await comment(page);
    await pressBell(page, true);

    // Beside the buttons over the task, where nothing takes the keyboard.
    await page.mouse.click(900, 8);

    await expect(bell(page)).toHaveAttribute("aria-expanded", "false");
    await expectKeyboardBack(page);
    expect(asked).toEqual([]);
  });

  // The settings page takes the task's place, so leaving it is a return.
  test("is the box's again, back from the settings by a press that keeps the keyboard", async ({
    page,
  }) => {
    await open(page, "&overlays");
    await comment(page);
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(field(page)).not.toBeFocused();

    await page.getByRole("button", { name: "This task" }).click();

    await expectKeyboardBack(page);
  });
});

test.describe("the keyboard through a drag of the canvas", () => {
  for (const button of ["middle", "right"] as const) {
    test(`is the box's again after a ${button} drag, and after another`, async ({
      page,
    }) => {
      const asked = questions(page);
      await open(page, "");
      await comment(page);

      await drag(page, button);

      await expectKeyboardBack(page);
      await drag(page, button);
      await expect(field(page)).toBeFocused();
      await page.keyboard.type("!");
      await expect(field(page)).toHaveText(`${WORDS} more!`);
      expect(asked).toEqual([]);
    });

    test(`stays on a button it was put on, through a ${button} drag`, async ({
      page,
    }) => {
      await open(page, "");
      await comment(page);
      await useZoomMenu(page);

      await drag(page, button);

      await expectKeyboardAway(page);
    });
  }

  // The canvas goes with the pointer, so a drag let go over a board's page began
  // on that page.
  test("is the box's again after a drag begun and let go over a board's page", async ({
    page,
  }) => {
    await open(page, "");
    await comment(page);
    const drawn = await boxOf(first(page).locator('iframe[title="A"]'));

    await dragFrom(
      page,
      { x: drawn.x + 30, y: drawn.y + drawn.height - 30 },
      "middle",
    );

    await expectKeyboardBack(page);
  });

  // Outside comment mode a press on the canvas asks about the comment, and only
  // the left button's is a wish to leave it. Each drag is one that moves the
  // canvas under its tool.
  for (const { button, tool } of [
    { button: "middle", tool: "Hand (H)" },
    { button: "right", tool: "Select (V)" },
  ] as const)
    test(`asks nothing at a ${button} drag with the ${tool} tool, and keeps the box as it was`, async ({
      page,
    }) => {
      const asked = questions(page);
      await open(page, "");
      await commentBesideTools(page);
      await first(page).getByRole("button", { name: tool }).click();
      await field(page).click();

      await drag(page, button);

      await expectKeyboardBack(page);
      expect(asked).toEqual([]);
    });

  // The keyboard is on the canvas already, where the drag leaves it too.
  test("stays on the canvas where it was put, through a drag", async ({
    page,
  }) => {
    await open(page, "");
    await comment(page);
    await pressBoardTitle(page);

    await drag(page, "middle");

    await expectKeyboardAway(page);
  });

  test("is not given to the box by a right press on a tab, whose menu has it", async ({
    page,
  }) => {
    await open(page, "");
    await comment(page);

    await page.getByTestId("tab-item-play-tile").click({ button: "right" });

    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await nextFrames(page, 3);
    await expect(field(page)).not.toBeFocused();
    expect(
      await menu.evaluate((list) => list.contains(document.activeElement)),
    ).toBe(true);
  });

  // A middle release pastes what was last selected where the keyboard is, so
  // the box must not have it back by then. Panning cancels that paste, so the
  // press is with a drawing tool, which moves nothing.
  test("has nothing pasted into it by a middle press with a drawing tool", async ({
    page,
  }) => {
    await open(page, "");
    await commentBesideTools(page);
    await first(page).getByRole("button", { name: "Rectangle (R)" }).click();
    await field(page).click();
    // Selected and then left, so that a paste would show.
    await page.keyboard.press("Control+a");
    await page.keyboard.press("End");

    const at = await blankOf(first(page));
    await page.mouse.move(at.x, at.y);
    await page.mouse.down({ button: "middle" });
    await expect(field(page)).not.toBeFocused();
    await page.mouse.up({ button: "middle" });

    await expect(field(page)).toBeFocused();
    await nextFrames(page, 3);
    await expect(field(page)).toHaveText(WORDS);
  });
});

test.describe("the keyboard as the view is expanded and closed", () => {
  test("is the box's again after each", async ({ page }) => {
    await open(page, "");
    await comment(page);

    const close = await expand(page);

    await expectKeyboardBack(page);
    await close.click();
    await expect(close).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("!");
    await expect(field(page)).toHaveText(`${WORDS} more!`);
  });

  test("stays away when it was put on a button before", async ({ page }) => {
    await open(page, "");
    await comment(page);
    await useZoomMenu(page);

    const close = await expand(page);

    await expectKeyboardAway(page);
    await close.click();
    await expect(close).toHaveCount(0);
    await expectKeyboardAway(page);
  });
});

/**
 * How far `outline`'s top is from that of an element of the first pane's board
 * A. Widths say nothing here: each pane's copy of a board has its own, and the
 * panes share the outline.
 */
async function topOff(
  page: Page,
  outline: Locator,
  selector: string,
): Promise<number> {
  const on = await boxOf(outline);
  const frame = await boxOf(first(page).locator('iframe[title="A"]'));
  const element = await board(first(page), "A")
    .locator(selector)
    .evaluate((found) => ({
      y: found.getBoundingClientRect().y,
      viewportWidth: innerWidth,
    }));
  return Math.abs(
    on.y - frame.y - (element.y * frame.width) / element.viewportWidth,
  );
}

test.describe("what the comment is on", () => {
  test("is outlined again, back from another task", async ({ page }) => {
    await open(page, "");
    await comment(page);
    const outline = first(page).locator(
      "[data-canvas-selection-outline].ring-1",
    );
    await expect(outline).toHaveCount(1);
    await page.getByRole("button", { name: "Other task" }).click();
    await expect(outline).toHaveCount(0);

    await page.getByRole("button", { name: "This task" }).click();

    await expect(outline).toHaveCount(1);
    await expect(outline).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as ProbeWindow).__playProbe?.draftAnchor() ?? null,
      ),
    ).not.toBeNull();
  });

  test("leaves the outline on another comment's element, back from another task", async ({
    page,
  }) => {
    await open(page, "");
    await first(page).getByRole("button", { name: "Comments" }).click();
    await pickOnBoard(page, first(page), "A", '[data-tid="link"]');
    await expect(field(page)).toBeFocused();
    await page.keyboard.type(WORDS);
    // A comment on the name, opened meanwhile, has the name outlined.
    await first(page).getByRole("button", { name: "Open comment 1" }).click();
    const outline = first(page).locator(
      "[data-canvas-selection-outline].ring-1",
    );
    const offName = (): Promise<number> =>
      topOff(page, outline, '[data-tid="name"]');
    await expect.poll(offName).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "Other task" }).click();
    await expect(outline).toHaveCount(0);

    await page.getByRole("button", { name: "This task" }).click();

    // Drawn again, it has been through the moment it could be moved in; where
    // it comes to rest is read, as the canvas settles.
    await expect(outline).toHaveCount(1);
    await expect.poll(offName).toBeLessThanOrEqual(1);
  });
});

/** Turns that pane's canvas to a page of `?twoPages`. */
async function turnTo(
  page: Page,
  pane: Locator,
  name: "Page" | "Page 2",
): Promise<void> {
  await pane.getByRole("button", { name: "Pages", exact: true }).click();
  await page.getByRole("button", { name, exact: true }).click();
  const itsBoard = name === "Page" ? "A" : "B";
  await expect(pane.locator(`iframe[title="${itsBoard}"]`)).toBeVisible();
}

/** Plays board A and stops it: the canvas then keeps it loaded, out of sight too. */
async function keepBoardA(pane: Locator): Promise<void> {
  const play = pane.getByRole("button", { name: "Play A on canvas" });
  await play.click();
  await pane.getByRole("button", { name: "Stop A (Escape)" }).click();
  await expect(play).toHaveCount(1);
}

/** Puts the keyboard on the first pane's canvas with a press that picks nothing. */
async function takeKeyboardToCanvas(page: Page): Promise<void> {
  const blank = await blankOf(first(page));
  await page.mouse.click(blank.x, blank.y, { button: "middle" });
}

type CopyWindow = Window & { __copied?: string | null };

/**
 * Presses Copy. Answers what the app put on the clipboard for it, "" for
 * nothing, or `null` if the press asked for no copy at all.
 */
async function pressCopy(page: Page): Promise<string | null> {
  await page.evaluate(() => {
    const copies = window as CopyWindow;
    copies.__copied = null;
    window.addEventListener(
      "copy",
      (event) => {
        copies.__copied = event.clipboardData?.getData("text/plain") ?? null;
      },
      { once: true },
    );
  });
  await page.keyboard.press("ControlOrMeta+c");
  return page.evaluate(() => (window as CopyWindow).__copied ?? null);
}

/** The outline of what is commented on, as the first pane draws it. */
function outlines(page: Page): Locator {
  return first(page)
    .locator("[data-canvas-selection-outline].ring-1")
    .filter({ visible: true });
}

/**
 * Comments on board A, then tries out board B of the canvas's other page.
 * Returns the button that stops it.
 */
async function tryBoardOfAnotherPage(page: Page): Promise<Locator> {
  await open(page, "&twoPages");
  await commentBesideTools(page);
  await turnTo(page, first(page), "Page 2");
  await first(page).getByRole("button", { name: "Play B on canvas" }).click();
  const stop = first(page).getByRole("button", { name: "Stop B (Escape)" });
  await expect(stop).toHaveCount(1);
  return stop;
}

// The press on the tab leaves the keyboard there, where the canvas hears no key.
test("stops a board being tried out at the first Escape once the reader is back by the tile's tab, and asks about the comment at the next", async ({
  page,
}) => {
  const asked = questions(page);
  const stop = await tryBoardOfAnotherPage(page);
  await pressBlankBeside(page);
  await pressTab(page, "play-tile");
  await nextFrames(page, 2);

  await page.keyboard.press("Escape");

  await expect(stop).toHaveCount(0);
  await expect(field(page)).toHaveText(WORDS);
  expect(asked).toEqual([]);

  await page.keyboard.press("Escape");

  await expect.poll(() => asked).toEqual([DISCARD_QUESTION]);
  await expect(field(page)).toHaveText(WORDS);
});

// The canvas is offered an Escape from outside the box only: on a button of the
// box, the reader is at the box.
for (const control of [
  {
    name: "Cancel",
    of: (box: Locator) => box.getByRole("button", { name: "Cancel" }),
  },
  {
    name: "the line's button",
    of: (box: Locator) => box.locator(":scope > button").first(),
  },
])
  test(`asks about the comment at an Escape on ${control.name}, and leaves the board being tried out`, async ({
    page,
  }) => {
    const asked = questions(page);
    const stop = await tryBoardOfAnotherPage(page);
    const button = control.of(page.locator(BOX));
    await button.focus();
    await expect(button).toBeFocused();

    await page.keyboard.press("Escape");

    await expect.poll(() => asked).toEqual([DISCARD_QUESTION]);
    await expect(stop).toHaveCount(1);
    await expect(field(page)).toHaveText(WORDS);
  });

// A menu that has closed stays in the page while it fades, on top of the rest,
// with nothing left to dismiss.
test("asks about the comment at an Escape on Cancel while the Pages menu that turned the canvas still fades out", async ({
  page,
}) => {
  const asked = questions(page);
  await open(page, "&twoPages");
  const closingMenu = '[data-slot="popover-content"][data-state="closed"]';
  // Held in its fade, so that it is still in the page at the key.
  await page.addStyleTag({
    content: `${closingMenu} { animation-duration: 600s !important; }`,
  });
  await commentBesideTools(page);
  await turnTo(page, first(page), "Page 2");
  const cancel = page.locator(BOX).getByRole("button", { name: "Cancel" });
  await cancel.focus();
  await expect(cancel).toBeFocused();
  await expect(page.locator(closingMenu)).toHaveCount(1);

  await page.keyboard.press("Escape");

  await expect.poll(() => asked).toEqual([DISCARD_QUESTION]);
});

// Placed by itself, so that both panes' copies of the board have it at one
// spot: the outline that takes a drag is the same for both.
const ANIMATED = '[data-tid="animated"]';

/**
 * Drags over words of the outlined element of board A, and waits until Copy has
 * them: the page says what was selected a while after the drag.
 */
async function selectWords(page: Page): Promise<void> {
  const words = await boxOnBoard(first(page), "A", ANIMATED);
  const middle = words.y + words.height / 2;
  await page.mouse.move(words.x + 2, middle);
  await page.mouse.down();
  await page.mouse.move(words.x + words.width / 2, middle, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => pressCopy(page)).toMatch(/^Ani/);
}

/**
 * As a press on the chip of a comment attached to the animated element of board
 * A. The chip is in a chat, which the fixture does not draw.
 */
async function openAttachedComment(page: Page, tile: string): Promise<void> {
  await page.evaluate(`(async () => {
    const { requestAttachedCommentReveal } = await import("/src/lib/comments/comment-editor-registry.ts");
    requestAttachedCommentReveal(
      { epicId: "play-epic", artifactId: "play-artifact", viewTabId: "play-view", tileInstanceId: "${tile}" },
      {
        boardPath: "boards/a.html",
        servedSha256: null,
        element: { tid: "animated", selector: "", tagName: "div", elementId: null, classNames: [], ariaRole: null, accessibleName: null, textPreview: "Animated", sourceRange: null },
      },
    );
  })()`);
}

// Board A stays loaded behind the other page, and its page knows of no turn.
test("copies no words selected on a page the canvas has turned from, and outlines their element once turned back", async ({
  page,
}) => {
  await open(page, "&twoPages");
  await keepBoardA(first(page));
  await pickOnBoard(page, first(page), "A", ANIMATED);
  await expect(outlines(page)).toHaveCount(1);
  await selectWords(page);
  await first(page)
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(WORDS);
  // Out of the box, whose field copies its own text, the words still copy.
  await first(page).getByRole("button", { name: "Pages", exact: true }).focus();
  expect(await pressCopy(page)).toMatch(/^Ani/);

  await turnTo(page, first(page), "Page 2");
  await takeKeyboardToCanvas(page);

  expect(await pressCopy(page)).toBe("");

  await turnTo(page, first(page), "Page");
  await expect(outlines(page)).toHaveCount(1);
});

// What a chip selects belongs to no view, so no turn lets go of it.
test("copies no words of an attached comment's element once the canvas has turned from its board", async ({
  page,
}) => {
  await open(page, "&twoPages");
  await keepBoardA(first(page));
  await openAttachedComment(page, "play-tile");
  await expect(outlines(page)).toHaveCount(1);
  // The chip glides the canvas to the board, which a drag has to wait out.
  await waitForViewportSteady(first(page));
  await selectWords(page);

  await turnTo(page, first(page), "Page 2");
  await takeKeyboardToCanvas(page);

  expect(await pressCopy(page)).toBe("");
});

/** What stands over a pane's canvas for what is selected on it. */
function actionBar(pane: Locator): Locator {
  return pane
    .locator("[data-canvas-selection-action]")
    .filter({ visible: true });
}

// The selection is one for every view of the canvas, and a view acts on it only
// where the view has its board on show.
test("takes the action bar of an attached comment's element away with its board, and outlines it again once turned back", async ({
  page,
}) => {
  await open(page, "&twoPages");
  await keepBoardA(first(page));
  await openAttachedComment(page, "play-tile");
  await expect(actionBar(first(page))).toHaveCount(1);

  await turnTo(page, first(page), "Page 2");

  await expect(actionBar(first(page))).toHaveCount(0);
  // Nor is it there for Tab or a screen reader.
  await expect(
    first(page).getByRole("button", { name: "Comment", exact: true }),
  ).toHaveCount(0);
  await turnTo(page, first(page), "Page");
  await expect(outlines(page)).toHaveCount(1);
});

// A press selects the board it lands on, and its page says later which element.
// Escape is for that pick, which is on show, whatever page the element selected
// before it is on.
test("ends at the first Escape a pick its page has not answered, and keeps its board selected, with an attached comment's element on another page", async ({
  page,
}) => {
  await installAnswerHold(page);
  await open(page, "&twoPages");
  await keepBoardA(first(page));
  await openAttachedComment(page, "play-tile");
  await expect(outlines(page)).toHaveCount(1);
  await turnTo(page, first(page), "Page 2");
  await waitForViewportSteady(first(page));
  await holdBoardAnswers(page, "element", "B");
  const name = await pointOnBoard(first(page), "B", '[data-tid="name"]');
  await page.mouse.click(name.x, name.y);
  await waitForHeldAnswer(page);

  await page.keyboard.press("Escape");
  await releaseAnswers(page);

  // A board answers in turn, so the app is done with the held answer by the
  // time it outlines an element of B for the pointer.
  await hoverUntilOutlined(page, first(page), () =>
    boxOnBoard(first(page), "B", '[data-tid="name"]'),
  );
  await expect(outlines(page)).toHaveCount(0);
  await expect(
    first(page).locator(".react-flow__node.selected"),
  ).toHaveAttribute("data-id", "board:boards/b.html");
});

// Comment asks the page about the element before it opens a box, and nothing
// lets go of a chip's selection as the canvas turns meanwhile.
test("opens no box for an attached comment's element once the canvas has turned from its board while its page described it", async ({
  page,
}) => {
  await installAnswerHold(page);
  await open(page, "&twoPages");
  await keepBoardA(first(page));
  await openAttachedComment(page, "play-tile");
  await expect(actionBar(first(page))).toHaveCount(1);
  await waitForViewportSteady(first(page));
  await holdBoardAnswers(page, "element", "A");
  await first(page)
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  await waitForHeldAnswer(page);
  await turnTo(page, first(page), "Page 2");

  await releaseAnswers(page);

  // A board answers in turn, so the app is done with A's answer by the time it
  // outlines an element of B.
  await hoverUntilOutlined(page, first(page), () =>
    boxOnBoard(first(page), "B", '[data-tid="name"]'),
  );
  await expect(page.locator(BOX)).toHaveCount(0);
});

test("stands no action bar over a view that has the picked element's board behind another page", async ({
  page,
}) => {
  await open(page, "&twoPages");
  await keepBoardA(beside(page));
  await turnTo(page, beside(page), "Page 2");

  await pickOnBoard(page, first(page), "A", ANIMATED);

  await expect(actionBar(first(page))).toHaveCount(1);
  await nextFrames(page, 2);
  await expect(actionBar(beside(page))).toHaveCount(0);
  await expect(actionBar(first(page))).toHaveCount(1);
});

// A board whose file is gone is on no page.
test("copies no words of an element whose board's file has gone", async ({
  page,
}) => {
  await open(page, "");
  await openAttachedComment(page, "play-tile");
  await expect(outlines(page)).toHaveCount(1);
  await waitForViewportSteady(first(page));
  await selectWords(page);

  await page.evaluate(() =>
    (window as ProbeWindow).__playProbe?.removeBoardAFile(),
  );
  await expect(first(page).locator('iframe[title="A"]')).toHaveCount(0);
  await takeKeyboardToCanvas(page);

  expect(await pressCopy(page)).toBe("");
});

// Playing a board lets go of what is selected, so the selection here is one made
// since, and in the pane beside.
test("stops a board being tried out at the first Escape, with an element of another page's board selected from the pane beside", async ({
  page,
}) => {
  await open(page, "&twoPages");
  await turnTo(page, first(page), "Page 2");
  await first(page).getByRole("button", { name: "Play B on canvas" }).click();
  await expect(first(page).locator('iframe[title="B"]')).toBeFocused();
  await openAttachedComment(page, "play-tile-beside");
  await expect(actionBar(beside(page))).toHaveCount(1);
  // To the canvas: the played board's own Escape stops it whatever is selected.
  await takeKeyboardToCanvas(page);

  await page.keyboard.press("Escape");

  await expect(
    first(page).getByRole("button", { name: "Stop B (Escape)" }),
  ).toHaveCount(0);
});

// What another view shows is not for the pane beside to let go of.
test("keeps an attached comment's outline while the pane beside turns its page", async ({
  page,
}) => {
  await open(page, "&twoPages");
  await openAttachedComment(page, "play-tile");
  await expect(outlines(page)).toHaveCount(1);

  await turnTo(page, beside(page), "Page 2");

  await nextFrames(page, 2);
  await expect(outlines(page)).toHaveCount(1);
});

// A board kept loaded says nothing new of its element as it comes back on show.
test("outlines the commented element again once another board's full view is closed", async ({
  page,
}) => {
  await open(page, "");
  await keepBoardA(first(page));
  await commentBesideTools(page);
  await expect(outlines(page)).toHaveCount(1);
  await first(page).getByRole("button", { name: "Play B fullscreen" }).click();
  await expect(outlines(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Back to canvas" }).click();

  await expect(outlines(page)).toHaveCount(1);
});

test.describe("what a returning reader is not given an outline of", () => {
  test("an element off show while they try a board of another page, which Escape then stops", async ({
    page,
  }) => {
    const asked = questions(page);
    const stop = await tryBoardOfAnotherPage(page);
    // Both panes of this task count as focused, so that leaving it is what
    // takes the pane from the reader.
    await page.getByRole("button", { name: "Other task" }).click();
    await expect(field(page)).toBeHidden();
    await page.getByRole("button", { name: "This task" }).click();
    await nextFrames(page, 2);
    await takeKeyboardToCanvas(page);

    await page.keyboard.press("Escape");

    await expect(stop).toHaveCount(0);
    await expect(field(page)).toHaveText(WORDS);
    expect(asked).toEqual([]);
  });

  test("an element its page has lost", async ({ page }) => {
    await open(page, "");
    await comment(page);
    await board(first(page), "A")
      .locator('[data-tid="name"]')
      .evaluate((name) => name.remove());
    await expect.poll(() => lineSays(page.locator(BOX))).toEqual(NOT_FOUND);
    await page.getByRole("button", { name: "Other task" }).click();
    await expect(field(page)).toBeHidden();

    await page.getByRole("button", { name: "This task" }).click();

    // The box has its keyboard back a frame after an outline would have been.
    await expect(field(page)).toBeFocused();
    await expect(
      first(page).locator("[data-canvas-selection-outline].ring-1"),
    ).toHaveCount(0);
  });
});
