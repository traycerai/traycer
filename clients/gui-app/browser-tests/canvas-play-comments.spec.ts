import { expect, type Locator, type Page, test } from "@playwright/test";
import { drag, draw, markNode } from "./support/canvas-draw.ts";
import {
  board,
  canvasStage,
  canvasSurface,
  commentsToggle,
  fullscreenBoardChoice,
  type LaggingSchedulerWindow,
  open,
  openTwoPanes,
  pointOnBoard,
  type ProbeWindow,
  readViewportTransform,
  runFramesAheadOfPassiveEffects,
  selectionDistanceFrom,
  tokenOf,
  viewportTransform,
  waitForSettle,
  waitForViewportSteady,
} from "./support/canvas-play.ts";
import { expectTypingAtCaret, typeAndStepBack } from "./support/comment-box.ts";
import { boxOf, centreOf, nextFrames, type Point } from "./support/fixtures.ts";

// Browser regressions for canvas comments and comment pins on the `canvas-play`
// fixture: comments mode and the shared sidebar, pin placement, numbering and
// reveal, draft outlines, and focus/selection around the comment box.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

interface PinWatchResult {
  readonly frames: number;
  readonly missingFrames: number;
}

interface PinWatcherWindow extends Window {
  __stopPinWatcher?: () => PinWatchResult;
}

// The fixture seeds one element thread on each of boards A and B
// (`data-tid="name"`), a local-homed epic (no cloud verdict needed) with an
// open records lane carrying both threads, and a negotiated
// `epic.createCommentThread@1.2` so `useFrameCommentsEnabled` admits the
// toolbar's Comments control.

function commentPin(page: Page, number: number) {
  return page.getByRole("button", { name: `Open comment ${number}` });
}

function commentsSidebar(page: Page) {
  return page.getByRole("complementary", { name: "Comments sidebar" });
}

function draftAnchor(page: Page): Promise<unknown> {
  return page.evaluate(
    () => (window as ProbeWindow).__playProbe?.draftAnchor() ?? null,
  );
}

/** How far a board's centre is from the stage's, across. */
async function boardOffCentre(page: Page, title: string): Promise<number> {
  const stageBox = await boxOf(canvasStage(page));
  const boardBox = await boxOf(page.locator(`iframe[title="${title}"]`));
  return Math.abs(
    boardBox.x + boardBox.width / 2 - (stageBox.x + stageBox.width / 2),
  );
}

/** How far a canvas-point pin's spot is from the stage's centre. */
async function pointOffCentre(page: Page, pin: Locator): Promise<number> {
  const stageBox = await boxOf(canvasStage(page));
  const pinBox = await boxOf(pin);
  // A canvas-point pin translates `-translate-x-full` from `(left, top)`, so
  // its top-right corner sits directly on the anchored flow point.
  return Math.max(
    Math.abs(pinBox.x + pinBox.width - (stageBox.x + stageBox.width / 2)),
    Math.abs(pinBox.y - (stageBox.y + stageBox.height / 2)),
  );
}

/**
 * Clicks a pin while the comments list is closed, and waits for the canvas to
 * rest with the pin's target centred beside the open list. The click can move
 * the canvas twice, first to the stage as it was and then to the one the
 * opening list leaves, and the canvas also holds still between the two. A
 * measurement taken there is of the wrong stop, and a press started there can
 * lose its pin before the button is released.
 */
async function clickPinAndWaitForReveal(
  page: Page,
  pin: Locator,
  offCentre: () => Promise<number>,
  limit: number,
): Promise<void> {
  await expect(commentsSidebar(page)).toBeHidden();
  const stageBefore = await boxOf(canvasStage(page));
  await pin.click();
  await expect(commentsSidebar(page)).toBeVisible();
  await expect
    .poll(async () => (await canvasStage(page).boundingBox())?.width ?? 0)
    .toBeLessThan(stageBefore.width);
  await expect(async () => {
    await waitForViewportSteady(page);
    expect(await offCentre()).toBeLessThan(limit);
  }).toPass({ timeout: 10_000 });
}

test.describe("comments mode and the shared sidebar", () => {
  // CanvasFullscreen renders `events.renderToolbarControls()` in its own
  // header, so the Comments toggle (`CanvasCommentsControl`) is reachable
  // both in edit mode and in fullscreen - the toggle and the pin/mode state
  // it drives are the same regardless of which surface the toggle is
  // clicked from. The shared sidebar is the app's rail panel, a SIBLING of
  // the canvas tile (the fixture mounts it as the app's left panel does), so
  // it stays visible while a board is fullscreen; a pin click brings it
  // forward through the left-panel store (`useActivateCommentThread`).
  test("comments mode shows the pin without touching the playing board", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    // Comment mode wins the pointer over the playing board, but never clears
    // play itself: the pin appears while A's stop control stays.
    await commentsToggle(page).click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(commentPin(page, 1)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    // Comments off: the pin goes; play was untouched throughout.
    await commentsToggle(page).click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(commentPin(page, 1)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    // A trip through fullscreen (its own play surface, orthogonal to the
    // in-place state) and back leaves the playing board exactly as it was.
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await page.getByRole("button", { name: "Back to canvas" }).click();
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();
  });

  test("the sidebar is reachable in fullscreen, and picking the other board's thread switches it without reloading either", async ({
    page,
  }) => {
    await open(page);
    const tokenA = await tokenOf(page, "A");
    const tokenB = await tokenOf(page, "B");

    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await expect(fullscreenBoardChoice(page)).toHaveText("A");

    // The toggle itself - not just the sidebar it feeds - is reachable from
    // fullscreen's own header (`CanvasFullscreen` renders the same
    // `renderToolbarControls()` the edit toolbar does).
    await expect(commentPin(page, 1)).toHaveCount(0);
    await commentsToggle(page).click();
    await expect(commentPin(page, 1)).toBeVisible();

    await commentPin(page, 1).click();
    await expect(commentsSidebar(page)).toBeVisible();

    // The sidebar lists every thread regardless of which board is on
    // screen; B's pin is off-screen while A fills the fullscreen viewport,
    // so its card in the sidebar - not its pin - is what picks it. A's card
    // is already expanded (it is the active thread), so B's is the second,
    // still-collapsed toggle.
    await commentsSidebar(page)
      .locator('[data-slot="comment-thread-toggle"]')
      .nth(1)
      .click();

    await expect(fullscreenBoardChoice(page)).toHaveText("B");
    // The sidebar survives the board switch it just drove.
    await expect(commentsSidebar(page)).toBeVisible();
    expect(await tokenOf(page, "A")).toBe(tokenA);
    expect(await tokenOf(page, "B")).toBe(tokenB);
  });
});

test.describe("comment pins without comment mode", () => {
  // A pin is the only sign that feedback is there, so the canvas shows them
  // always; a board being tried out hides its own until comment mode is on,
  // since they would cover it.
  test("the canvas shows every board's pins with comment mode off, and Escape keeps them", async ({
    page,
  }) => {
    await open(page);

    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(commentPin(page, 1)).toBeVisible();
    await expect(commentPin(page, 2)).toBeVisible();

    await canvasSurface(page).focus();
    await page.keyboard.press("Escape");
    await expect(commentPin(page, 1)).toBeVisible();
    await expect(commentPin(page, 2)).toBeVisible();
  });

  test("a board playing in place hides its own pins, not the other board's", async ({
    page,
  }) => {
    await open(page);

    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();
    await expect(commentPin(page, 1)).toHaveCount(0);
    await expect(commentPin(page, 2)).toBeVisible();

    await page.getByRole("button", { name: "Stop A (Escape)" }).click();
    await expect(commentPin(page, 1)).toBeVisible();
  });

  test("board full view hides the pins and counts the board's open threads on Comments, until comment mode is on", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(fullscreenBoardChoice(page)).toHaveText("A");

    await expect(commentPin(page, 1)).toHaveCount(0);
    const counted = page.getByRole("button", { name: "Comments, 1 open" });
    await expect(counted).toBeVisible();
    await expect(counted).toContainText("1");

    await counted.click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(commentPin(page, 1)).toBeVisible();
    await expect(commentsToggle(page)).not.toContainText("1");

    await commentsToggle(page).click();
    await expect(commentPin(page, 1)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Comments, 1 open" }),
    ).toBeVisible();
  });

  test("a pin clicked on the canvas opens its thread and leaves comment mode off", async ({
    page,
  }) => {
    await open(page);
    await expect(commentsSidebar(page)).toBeHidden();

    await commentPin(page, 2).click();

    await expect(commentsSidebar(page)).toBeVisible();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("the comment draft composer", () => {
  async function openArtifactDraft(page: Page): Promise<void> {
    // Focus the canvas and arm comments with its shortcut.
    const pane = page.getByRole("application", { name: "Canvas workspace" });
    const box = await pane.boundingBox();
    if (box === null) throw new Error("the canvas pane has no box");
    await page.mouse.click(box.x + 80, box.y + box.height - 40);
    await page.keyboard.press("c");
    // Empty canvas below both boards (laid out at y 0..420, 0.6 zoom).
    await page.mouse.click(box.x + 80, box.y + box.height - 40);
    await expect(
      page.getByRole("dialog", { name: "New comment" }),
    ).toBeVisible();
  }

  test("Cancel closes the draft and leaves comment mode exactly as it was", async ({
    page,
  }) => {
    await open(page);
    await openArtifactDraft(page);

    await page.getByRole("button", { name: "Cancel" }).click();

    await expect(page.getByRole("dialog", { name: "New comment" })).toHaveCount(
      0,
    );
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  });

  test("one press of Comments asks once whether to discard typed text, and keeps the box when declined", async ({
    page,
  }) => {
    const questions: string[] = [];
    let accept = false;
    page.on("dialog", (dialog) => {
      questions.push(dialog.message());
      return accept ? dialog.accept() : dialog.dismiss();
    });
    const question = "Discard this comment draft? Unsaved text will be lost.";
    const newComment = page.getByRole("dialog", { name: "New comment" });
    await open(page);
    await openArtifactDraft(page);
    const editor = page.locator('[contenteditable="true"]');
    await editor.fill("a few typed words");

    await commentsToggle(page).click();

    expect(questions).toEqual([question]);
    // A second question would come from the same press, after the first
    // answer, so look again once the page has had its frames.
    await nextFrames(page, 5);
    expect(questions).toEqual([question]);
    await expect(newComment).toBeVisible();
    await expect(editor).toHaveText("a few typed words");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");

    accept = true;
    await commentsToggle(page).click();

    await expect(newComment).toHaveCount(0);
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    expect(questions).toEqual([question, question]);
  });

  test("posting through the real create call leaves comment mode exactly as it was", async ({
    page,
  }) => {
    await open(page);
    await openArtifactDraft(page);

    // The TipTap editor root is a plain `contenteditable` div with an
    // `aria-label`, not an element with an implicit "textbox" role.
    await page
      .locator('[contenteditable="true"]')
      .fill("A new thread from the composer");
    await page.getByRole("button", { name: "Comment", exact: true }).click();

    await expect(page.getByRole("dialog", { name: "New comment" })).toHaveCount(
      0,
    );
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  });
});

async function openUnmarkedBoardADraft(
  page: Page,
  text: string,
): Promise<Locator> {
  await commentsToggle(page).click();
  await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");

  const unmarked = await pointOnBoard(page, "A", "#unmarked");
  await page.mouse.click(unmarked.x, unmarked.y);

  const dialog = page.getByRole("dialog", { name: "New comment" });
  await expect(dialog).toBeVisible();
  await dialog.locator('[contenteditable="true"]').fill(text);
  return dialog;
}

test.describe("the outline of the element a comment box is about", () => {
  /** The picked element's outline; the one without a ring follows the mouse. */
  function pickedOutline(page: Page): Locator {
    return page.locator("[data-canvas-selection-outline].ring-1");
  }

  for (const way of ["Escape", "Cancel"] as const) {
    test(`goes with the box discarded by ${way}, and Comments stays on`, async ({
      page,
    }) => {
      const questions: string[] = [];
      page.on("dialog", (dialog) => {
        questions.push(dialog.message());
        return dialog.accept();
      });
      await open(page);
      const box = await openUnmarkedBoardADraft(page, "a few typed words");
      await expect(pickedOutline(page)).toHaveCount(1);

      if (way === "Escape") await page.keyboard.press("Escape");
      else await box.getByRole("button", { name: "Cancel" }).click();

      await expect(box).toHaveCount(0);
      expect(questions).toEqual([
        "Discard this comment draft? Unsaved text will be lost.",
      ]);
      await expect(pickedOutline(page)).toHaveCount(0);
      await expect(commentsToggle(page)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });
  }

  test("stays with the element picked while an empty box is open", async ({
    page,
  }) => {
    await open(page);
    const box = await openUnmarkedBoardADraft(page, "");
    await expect(box).toContainText("Unmarked");
    const onB = await pointOnBoard(page, "B", '[data-tid="name"]');
    await page.mouse.click(onB.x, onB.y);

    // Once the box no longer names board A's element, the old one has closed.
    await expect(box).not.toContainText("Unmarked");
    await expect(box).toBeVisible();
    await expect.poll(() => selectionDistanceFrom(page, onB)).toBeLessThan(2);
  });

  test("stays through Comments on and off for an element picked before", async ({
    page,
  }) => {
    await open(page);
    const onA = await pointOnBoard(page, "A", "#unmarked");
    await page.mouse.click(onA.x, onA.y);
    // The picked element's own toolbar, with Comments still off.
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    const box = page.getByRole("dialog", { name: "New comment" });
    // The box takes the keyboard just after it shows. A key pressed on
    // Comments before that can end up in the box.
    await expect(box.locator('[contenteditable="true"]')).toBeFocused();

    // By keyboard: a pointer's press on Comments is a press outside the box,
    // which closes it before the mode is on.
    await commentsToggle(page).press("Enter");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(box).toBeVisible();
    await commentsToggle(page).press("Enter");

    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(box).toHaveCount(0);
    await expect.poll(() => selectionDistanceFrom(page, onA)).toBeLessThan(2);
  });
});

test.describe("existing pins while a board's text reloads", () => {
  test("existing pins on a board stay visible throughout a first comment's in-place adoption and text reload", async ({
    page,
  }) => {
    await open(page);
    const tokenBefore = await tokenOf(page, "A");
    const existingPin = page.locator('[data-comment-pin="thread-a"]');
    await expect(existingPin).toBeVisible();

    const dialog = await openUnmarkedBoardADraft(
      page,
      "First comment on an unmarked element",
    );

    // Watch every painted frame from before submit until the reloaded text is
    // in: both the gap after `adoptInsertedTid` advances the served hash and
    // the read of the new bytes must keep board A's existing pin on screen.
    await page.evaluate(() => {
      let running = true;
      let frames = 0;
      let missingFrames = 0;
      (window as PinWatcherWindow).__stopPinWatcher = () => {
        running = false;
        return { frames, missingFrames };
      };
      const sample = () => {
        const pin = document.querySelector('[data-comment-pin="thread-a"]');
        const rect = pin?.getBoundingClientRect();
        const visible = rect !== undefined && rect.width > 0 && rect.height > 0;
        frames += 1;
        if (!visible) missingFrames += 1;
        if (running) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });

    let watched: PinWatchResult | undefined;
    try {
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.holdBoardReloadRead(),
      );
      await dialog
        .getByRole("button", { name: "Comment", exact: true })
        .click();
      await expect(dialog).toHaveCount(0);

      // Phase 1: `adoptInsertedTid` stamped the id into the live page and moved
      // the served hash ahead, while the host has not reported the new file yet.
      await expect(board(page, "A").locator("#unmarked")).toHaveAttribute(
        "data-tid",
        /.+/,
      );
      await nextFrames(page, 6);

      // Phase 2: the host reports the new file and the board's text read runs
      // while held open so the loading window spans several frames.
      const published = await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.publishStampedBoardA(),
      );
      expect(published).toBe(true);
      await page.waitForFunction(
        () =>
          (window as ProbeWindow).__playProbe?.isBoardReloadReadHeld() === true,
      );
      await nextFrames(page, 6);

      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.releaseBoardReloadRead(),
      );
      await page.waitForFunction(
        () =>
          (window as ProbeWindow).__playProbe?.isBoardReloadReadComplete() ===
          true,
      );
      await expect(
        page.locator('[data-comment-pin="thread-posted"]'),
      ).toBeVisible();
      await nextFrames(page, 2);

      watched = await page.evaluate(() =>
        (window as PinWatcherWindow).__stopPinWatcher?.(),
      );
    } finally {
      await page.evaluate(() => {
        (window as ProbeWindow).__playProbe?.releaseBoardReloadRead();
        (window as PinWatcherWindow).__stopPinWatcher?.();
      });
    }

    if (watched === undefined) throw new Error("pin watcher did not report");
    expect(watched.frames).toBeGreaterThanOrEqual(12);
    expect(
      watched.missingFrames,
      "existing board A pin disappeared while board text reloaded",
    ).toBe(0);
    await expect(existingPin).toBeVisible();
    expect(await tokenOf(page, "A")).toBe(tokenBefore);
  });

  test("a first comment's new pin shows as soon as the comment box closes, before the host reports the new file", async ({
    page,
  }) => {
    await open(page);
    const tokenBefore = await tokenOf(page, "A");
    const existingPin = page.locator('[data-comment-pin="thread-a"]');
    await expect(existingPin).toBeVisible();

    const dialog = await openUnmarkedBoardADraft(
      page,
      "Show this pin before the host reports the file",
    );
    await dialog.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await expect(board(page, "A").locator("#unmarked")).toHaveAttribute(
      "data-tid",
      /.+/,
    );
    // `publishStampedBoardA` has not been called: the host has not reported the
    // rewritten file yet, so only the locally adopted text carries the new id.
    await expect(
      page.locator('[data-comment-pin="thread-posted"]'),
    ).toBeVisible();
    await expect(existingPin).toBeVisible();
    expect(await tokenOf(page, "A")).toBe(tokenBefore);
  });
});

test.describe("the C keyboard shortcut toggles comment mode", () => {
  test("a second C exits comment mode, and another tool key cannot steal it first", async ({
    page,
  }) => {
    await open(page);
    const pane = page.getByRole("application", { name: "Canvas workspace" });
    const box = await pane.boundingBox();
    if (box === null) throw new Error("the canvas pane has no box");

    await page.mouse.click(box.x + 80, box.y + box.height - 40);
    await page.keyboard.press("c");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.press("n");
    await page.mouse.click(box.x + 80, box.y + box.height - 40);
    await expect(
      page.getByRole("dialog", { name: "New comment" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    // Return focus without planting another comment.
    await canvasSurface(page).focus();
    await page.keyboard.press("c");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("the sidebar's draft across a fullscreen exit and reenter", () => {
  test("a reply typed in fullscreen survives Back to canvas and reentering, and Edit's menu is reachable there too", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await commentsToggle(page).click();
    await commentPin(page, 1).click();
    await expect(commentsSidebar(page)).toBeVisible();

    const reply = commentsSidebar(page).locator('[contenteditable="true"]');
    await reply.fill("in progress reply");

    await page.getByRole("button", { name: "Back to canvas" }).click();
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );

    // The rail sidebar is a sibling of the tile, so leaving fullscreen must
    // not unmount it or drop the left-panel selection the pin click made -
    // the typed reply has to still be there after a round trip.
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await expect(commentsSidebar(page)).toBeVisible();
    await expect(reply).toHaveText("in progress reply");

    // The actions menu (and the composer it opens) portal to
    // `document.body`; fullscreen is tile-scoped ordinary stacking, so the
    // menu must still be clickable while a board is fullscreen. A real click
    // through to a state change - the edit composer appearing, pre-filled
    // and typable - is what tells "exists in the DOM" apart from "actually
    // reachable" in that stack.
    await commentsSidebar(page)
      .getByRole("button", { name: "Comment actions" })
      .click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const editDraft = commentsSidebar(page)
      .locator('[contenteditable="true"]')
      .first();
    await expect(editDraft).toContainText("about boards/a.html");
    // Once the closing menu has had its turn with the focus, typing goes on
    // behind the text.
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(editDraft).toBeFocused();
    await page.keyboard.type(", typed");
    await expect(editDraft).toHaveText("about boards/a.html, typed");
    await editDraft.fill("about boards/a.html, edited in fullscreen");
    await expect(editDraft).toHaveText(
      "about boards/a.html, edited in fullscreen",
    );
  });
});

test.describe("pins for comments on one element", () => {
  // Threads on one element measure the same box; their pins must still be two
  // separate buttons, one under the other, each opening its own thread.
  test("two threads on one element get two pins, one below the other, each opening its own thread", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addSecondThreadOnBoardA(),
    );
    const first = page.locator('[data-comment-pin="thread-a"]');
    const second = page.locator('[data-comment-pin="thread-a-second"]');
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();

    const firstBox = await first.boundingBox();
    const secondBox = await second.boundingBox();
    if (!firstBox || !secondBox) throw new Error("a pin is not laid out");
    // The older thread has the lower number and stays at the element's corner.
    expect(firstBox.y).toBeLessThan(secondBox.y);
    expect(secondBox.x).toBeCloseTo(firstBox.x, 0);
    // Directly below, clear of the first: a pin's height plus a 0.25rem gap
    // (the pin is 1.5rem), measured in whatever scale the canvas is at.
    expect(secondBox.y - firstBox.y).toBeCloseTo(
      firstBox.height * (1.75 / 1.5),
      0,
    );

    await clickPinAndWaitForReveal(
      page,
      second,
      () => boardOffCentre(page, "A"),
      8,
    );
    await expect(second).toHaveClass(/ring-2/);
    await expect(first).not.toHaveClass(/ring-2/);
    await first.click();
    await expect(first).toHaveClass(/ring-2/);
    await expect(second).not.toHaveClass(/ring-2/);
  });
});

/** The board whose frame is nearer to a pin, by horizontal position. */
async function boardNearestPin(page: Page, number: number) {
  const pin = await commentPin(page, number).boundingBox();
  const boardA = await page.locator('iframe[title="A"]').boundingBox();
  const boardB = await page.locator('iframe[title="B"]').boundingBox();
  if (!pin || !boardA || !boardB)
    throw new Error("a pin or board is not laid out");
  return Math.abs(pin.x - boardA.x) < Math.abs(pin.x - boardB.x) ? "A" : "B";
}

test.describe("comment pin numbers", () => {
  // Numbers follow when each thread was created, not where its anchor sits, so
  // a comment made later never renumbers the pins already on the canvas.
  test("pins are numbered by creation, and a later comment takes the next number", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.makeBoardBThreadOlder(),
    );

    // Board A comes first in the page, but its thread is the newer one.
    expect(await boardNearestPin(page, 1)).toBe("B");
    expect(await boardNearestPin(page, 2)).toBe("A");

    // The empty-canvas thread sits before every board in the page but is the
    // newest, so it takes number 3 and the others keep theirs.
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addPointThread(),
    );
    await expect(commentPin(page, 3)).toBeVisible();
    expect(await boardNearestPin(page, 1)).toBe("B");
    expect(await boardNearestPin(page, 2)).toBe("A");
  });

  test("sidebar cards match the canvas pin numbers, stay circular for multi-digit pins, keep resolved pin opacity, and fit a narrow sidebar", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.seedSidebarPinLayout(),
    );

    // Canvas pins: B = 1, whole-canvas = slot 2 (no pin), A = 3, 8 resolved = 4..11, point = 12.
    const pinB = page.locator('[data-comment-pin="thread-b"]');
    const pinA = page.locator('[data-comment-pin="thread-a"]');
    const pinPoint = page.locator('[data-comment-pin="thread-point"]');
    await expect(pinB).toHaveText("1");
    await expect(pinA).toHaveText("3");
    await expect(pinPoint).toHaveText("12");

    await pinB.click();
    const sidebar = commentsSidebar(page);
    await expect(sidebar).toBeVisible();

    const cards = sidebar.locator('[data-slot="comment-thread-card"]');
    await expect(cards).toHaveCount(4);

    // Each anchored sidebar card carries the exact same numeral as its canvas pin;
    // the whole-canvas card carries none.
    const cardA = sidebar
      .getByRole("button", { name: /^Pin 3,/ })
      .locator("..");
    const cardB = sidebar
      .getByRole("button", { name: /^Pin 1,\s+Board B headline/ })
      .locator("..");
    const cardPoint = sidebar
      .getByRole("button", { name: /^Pin 12,\s+Canvas spacing/ })
      .locator("..");
    const cardWhole = sidebar
      .getByRole("button", { name: /^Whole canvas\b/ })
      .locator("..");

    await expect(cardA.locator('[data-slot="comment-thread-pin"]')).toHaveText(
      "3",
    );
    await expect(cardB.locator('[data-slot="comment-thread-pin"]')).toHaveText(
      "1",
    );
    await expect(
      cardPoint.locator('[data-slot="comment-thread-pin"]'),
    ).toHaveText("12");
    await expect(
      cardWhole.locator('[data-slot="comment-thread-pin"]'),
    ).toHaveCount(0);

    // Single-digit and double-digit badges both measure as circles, aligned
    // cleanly beside bare (centered) and quoted (top-aligned) headers.
    const geometry = await sidebar.evaluate((root) => {
      const measurePin = (selectorText: string) => {
        const pin = Array.from(
          root.querySelectorAll<HTMLElement>(
            '[data-slot="comment-thread-pin"]',
          ),
        ).find((node) => node.textContent === selectorText);
        if (pin === undefined) return null;
        const toggle = pin.closest<HTMLElement>(
          '[data-slot="comment-thread-toggle"]',
        );
        const textCol = pin.nextElementSibling;
        if (toggle === null || !(textCol instanceof HTMLElement)) return null;
        const pinRect = pin.getBoundingClientRect();
        const colRect = textCol.getBoundingClientRect();
        return {
          width: pinRect.width,
          height: pinRect.height,
          pinRight: pinRect.right,
          colLeft: colRect.left,
          pinTop: pinRect.top,
          colTop: colRect.top,
          pinCenterY: pinRect.top + pinRect.height / 2,
          colCenterY: colRect.top + colRect.height / 2,
        };
      };
      return {
        quoted: measurePin("1"),
        bare: measurePin("3"),
        doubleDigit: measurePin("12"),
      };
    });
    if (
      geometry.quoted === null ||
      geometry.bare === null ||
      geometry.doubleDigit === null
    )
      throw new Error("expected pin badges were not laid out");
    for (const badge of [
      geometry.quoted,
      geometry.bare,
      geometry.doubleDigit,
    ]) {
      expect(badge.width).toBeGreaterThanOrEqual(19);
      expect(Math.abs(badge.width - badge.height)).toBeLessThanOrEqual(1);
      expect(badge.pinRight).toBeLessThanOrEqual(badge.colLeft + 0.5);
    }
    expect(
      Math.abs(geometry.quoted.pinTop - geometry.quoted.colTop),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(geometry.bare.pinCenterY - geometry.bare.colCenterY),
    ).toBeLessThanOrEqual(2);

    // Narrow sidebar width: zero horizontal overflow and multi-digit badge stays circular.
    await sidebar.evaluate((el) => {
      el.style.width = "200px";
    });
    await nextFrames(page, 2);
    const narrowCheck = await sidebar.evaluate((root) => {
      const overflowing = Array.from(
        root.querySelectorAll<HTMLElement>('[data-slot="comment-thread-card"]'),
      ).filter((card) => card.scrollWidth > card.clientWidth + 1).length;
      const pin12 = Array.from(
        root.querySelectorAll<HTMLElement>('[data-slot="comment-thread-pin"]'),
      ).find((node) => node.textContent === "12");
      const rect = pin12?.getBoundingClientRect() ?? null;
      return {
        overflowing,
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
      };
    });
    expect(narrowCheck.overflowing).toBe(0);
    expect(narrowCheck.width).toBeGreaterThanOrEqual(19);
    expect(
      Math.abs(narrowCheck.width - narrowCheck.height),
    ).toBeLessThanOrEqual(1);

    // Resolved tab keeps original numbers (4..11) and keeps the pin badge opaque
    // (full contrast) while dimming the card's text column.
    await sidebar.getByRole("tab", { name: "Resolved" }).click();
    const resolvedPin = sidebar
      .locator('[data-slot="comment-thread-card"][data-resolved="true"]')
      .first()
      .locator('[data-slot="comment-thread-pin"]');
    await expect(resolvedPin).toHaveText("4");
    const opacities = await resolvedPin.evaluate((pin) => {
      let effectivePinOpacity = 1;
      for (
        let node: Element | null = pin;
        node !== null;
        node = node.parentElement
      ) {
        effectivePinOpacity *= Number.parseFloat(
          window.getComputedStyle(node).opacity,
        );
      }
      const textCol = pin.nextElementSibling;
      const textColOpacity =
        textCol instanceof HTMLElement
          ? Number.parseFloat(window.getComputedStyle(textCol).opacity)
          : 1;
      return { effectivePinOpacity, textColOpacity };
    });
    expect(opacities.effectivePinOpacity).toBeCloseTo(1, 2);
    expect(opacities.textColOpacity).toBeCloseTo(0.7, 2);
  });
});

test.describe("revealing a pin while the comments sidebar opens", () => {
  test("clicking a board pin with the sidebar closed fits the whole board inside the narrowed stage", async ({
    page,
  }) => {
    await open(page);
    // Fitted to the narrowed stage, not to the old width.
    await clickPinAndWaitForReveal(
      page,
      commentPin(page, 2),
      () => boardOffCentre(page, "B"),
      8,
    );

    const stageBox = await boxOf(canvasStage(page));
    const boardBox = await boxOf(page.locator('iframe[title="B"]'));
    expect(boardBox.x).toBeGreaterThanOrEqual(stageBox.x);
    expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(
      stageBox.x + stageBox.width,
    );
    expect(boardBox.y).toBeGreaterThanOrEqual(stageBox.y);
    expect(boardBox.y + boardBox.height).toBeLessThanOrEqual(
      stageBox.y + stageBox.height,
    );
  });

  test("clicking a canvas-point pin with the sidebar closed centres the point in the narrowed stage", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addPointThread(),
    );
    const pin = commentPin(page, 3);
    await clickPinAndWaitForReveal(
      page,
      pin,
      () => pointOffCentre(page, pin),
      4,
    );
  });

  test("after a reveal settles, a pan followed by a resize does not snap back to the board", async ({
    page,
  }) => {
    await open(page);
    await clickPinAndWaitForReveal(
      page,
      commentPin(page, 2),
      () => boardOffCentre(page, "B"),
      8,
    );

    const stageAfterOpen = await boxOf(canvasStage(page));
    const revealedBoard = await boxOf(page.locator('iframe[title="B"]'));
    // Wheel-pan on empty canvas below the board to move away from the fit.
    await page.mouse.move(
      stageAfterOpen.x + stageAfterOpen.width / 2,
      stageAfterOpen.y + stageAfterOpen.height - 20,
    );
    await page.mouse.wheel(400, 0);
    await expect
      .poll(
        async () =>
          (await page.locator('iframe[title="B"]').boundingBox())?.x ?? 0,
      )
      .toBeLessThan(revealedBoard.x - 50);
    await waitForSettle(page);
    const pannedBoard = await boxOf(page.locator('iframe[title="B"]'));

    // Resize the viewport: the sidebar stays 340px wide (`min(340px, 30vw)`),
    // so the stage narrows on the right without moving the panned board.
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect
      .poll(async () => (await canvasStage(page).boundingBox())?.width ?? 0)
      .toBeLessThan(stageAfterOpen.width);
    await waitForViewportSteady(page);

    const afterResizeBoard = await boxOf(page.locator('iframe[title="B"]'));
    expect(Math.abs(afterResizeBoard.x - pannedBoard.x)).toBeLessThan(4);
  });

  test("opening and leaving full view within the reveal window does not refit the canvas", async ({
    page,
  }) => {
    // Drive the 1s reveal window on a paused clock so a slow runner cannot
    // spend the second before Escape leaves full view and mask a regression.
    await page.clock.install();
    await open(page);
    await expect(commentsSidebar(page)).toBeHidden();
    const stageBefore = await boxOf(canvasStage(page));

    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 5_000);

    await commentPin(page, 2).click();
    await expect(commentsSidebar(page)).toBeVisible();
    await expect
      .poll(async () => (await canvasStage(page).boundingBox())?.width ?? 0)
      .toBeLessThan(stageBefore.width);
    const stageAfterOpen = await boxOf(canvasStage(page));
    // Advance past the sidebar refit's 200ms glide while staying inside the 1s window.
    await page.clock.runFor(400);

    const beforeFullscreen = readViewportTransform(
      await viewportTransform(page),
    );
    await page.getByRole("button", { name: "Play B fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );

    // Narrow the window while full view is up so leaving full view (still
    // inside the 1s reveal window) changes the pane size and would visibly
    // refit board B if openFullscreen had not cleared the pending reveal.
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.keyboard.press("Escape");
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await expect
      .poll(async () => (await canvasStage(page).boundingBox())?.width ?? 0)
      .toBeLessThan(stageAfterOpen.width);
    // Still under 1000ms total since the pin click, and long enough for any
    // wrongly re-fired 200ms refit glide to run to completion.
    await page.clock.runFor(400);

    const afterFullscreen = readViewportTransform(
      await viewportTransform(page),
    );
    await page.clock.resume();

    expect(afterFullscreen.scale).toBeCloseTo(beforeFullscreen.scale, 2);
    expect(Math.abs(afterFullscreen.x - beforeFullscreen.x)).toBeLessThan(4);
    expect(Math.abs(afterFullscreen.y - beforeFullscreen.y)).toBeLessThan(4);
  });

  test("clicking a board pin still refits when animation frames run ahead of React's passive viewport sync", async ({
    page,
  }) => {
    await runFramesAheadOfPassiveEffects(page);

    await open(page);

    await page.evaluate(() => {
      const target = document.querySelector('[aria-label="Canvas workspace"]');
      if (target === null) throw new Error("missing canvas workspace");
      const initial = target.getBoundingClientRect().width;
      const observer = new ResizeObserver((entries) => {
        if ((entries[0]?.contentRect.width ?? initial) < initial) {
          observer.disconnect();
          (window as LaggingSchedulerWindow).__lagNextPassiveTurns?.(8);
        }
      });
      observer.observe(target);
    });
    await clickPinAndWaitForReveal(
      page,
      commentPin(page, 2),
      () => boardOffCentre(page, "B"),
      8,
    );
    expect(
      await page.evaluate(
        () =>
          (window as LaggingSchedulerWindow).__deferredPassiveTurns?.() ?? 0,
      ),
    ).toBeGreaterThan(0);

    const stageBox = await boxOf(canvasStage(page));
    const boardBox = await boxOf(page.locator('iframe[title="B"]'));
    expect(boardBox.x).toBeGreaterThanOrEqual(stageBox.x);
    expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(
      stageBox.x + stageBox.width,
    );
  });
});

test.describe("comments on items drawn on the canvas", () => {
  async function idOfNode(node: Locator): Promise<string> {
    const id = await node.getAttribute("data-id");
    if (id === null) throw new Error("the node has no id");
    return id.replace(/^note:/, "");
  }

  async function addThread(
    page: Page,
    noteId: string,
    threadId: string,
  ): Promise<void> {
    await page.evaluate(
      ([note, thread]) =>
        (window as ProbeWindow).__playProbe?.addItemThread(note, thread),
      [noteId, threadId] as const,
    );
  }

  function pinOf(page: Page, threadId: string): Locator {
    return page.locator(`[data-comment-pin="${threadId}"]`);
  }

  /** A pin hangs to the left of its spot, so the spot is its top right. */
  async function spotOf(pin: Locator): Promise<Point> {
    const box = await boxOf(pin);
    return { x: box.x + box.width, y: box.y };
  }

  async function cornerOf(node: Locator): Promise<Point> {
    const box = await boxOf(node);
    return { x: box.x + box.width, y: box.y };
  }

  async function distance(pin: Locator, node: Locator): Promise<number> {
    const spot = await spotOf(pin);
    const corner = await cornerOf(node);
    return Math.hypot(spot.x - corner.x, spot.y - corner.y);
  }

  function expectAt(spot: Point, expected: Point): void {
    expect(Math.abs(spot.x - expected.x)).toBeLessThan(2);
    expect(Math.abs(spot.y - expected.y)).toBeLessThan(2);
  }

  /**
   * Whether the mark paints under a point of the screen, to a quarter pixel. A
   * pen stroke is a filled outline; the other marks paint only their line.
   */
  function paintsAt(node: Locator, point: Point): Promise<boolean> {
    return node
      .locator("svg > line, svg > path, svg > ellipse")
      .first()
      .evaluate((shape, { x, y }) => {
        if (!(shape instanceof SVGGeometryElement)) return false;
        const drawing = shape.ownerSVGElement;
        if (drawing === null) return false;
        const box = drawing.getBoundingClientRect();
        const units = drawing.viewBox.baseVal;
        const slack = [-0.25, 0, 0.25];
        return slack.some((across) =>
          slack.some((down) => {
            const inDrawing = {
              x: ((x + across - box.left) * units.width) / box.width,
              y: ((y + down - box.top) * units.height) / box.height,
            };
            return shape instanceof SVGPathElement
              ? shape.isPointInFill(inDrawing)
              : shape.isPointInStroke(inDrawing);
          }),
        );
      }, point);
  }

  test("in comment mode a rectangle is commented on by its line, and the board by a press inside it", async ({
    page,
  }) => {
    await open(page);
    const name = await pointOnBoard(page, "A", '[data-tid="name"]');
    await draw(page, "rect", [
      { x: name.x - 60, y: name.y - 25 },
      { x: name.x + 60, y: name.y + 25 },
    ]);
    const noteId = await idOfNode(markNode(page, "rect"));
    await page.keyboard.press("c");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");

    await page.mouse.click(name.x - 59, name.y);
    await expect
      .poll(() => draftAnchor(page))
      .toMatchObject({ kind: "canvas-point", noteId, label: "rectangle" });
    await page.getByRole("button", { name: "Cancel" }).click();

    await page.mouse.click(name.x, name.y);
    await expect
      .poll(() => draftAnchor(page))
      .toMatchObject({
        kind: "element",
        artboard: "boards/a.html",
        elementId: "name",
      });
  });

  test("a comment's pin sits on its item, where the item's kind has it", async ({
    page,
  }) => {
    await open(page);
    // All below the boards, on blank canvas.
    await draw(page, "rect", [
      { x: 100, y: 450 },
      { x: 220, y: 540 },
    ]);
    await draw(page, "oval", [
      { x: 280, y: 450 },
      { x: 420, y: 540 },
    ]);
    // Level, so the middle of its box is not on it.
    await draw(page, "line", [
      { x: 460, y: 500 },
      { x: 580, y: 500 },
    ]);
    // Let go in the middle of a fast sweep, which the painted stroke trails.
    const release = { x: 640, y: 470 };
    await draw(page, "pen", [{ x: 840, y: 450 }, { x: 780, y: 540 }, release]);
    for (const mark of ["rect", "oval", "line", "pen"] as const)
      await addThread(page, await idOfNode(markNode(page, mark)), mark);

    // The top right corner of a box.
    expectAt(
      await spotOf(pinOf(page, "rect")),
      await cornerOf(markNode(page, "rect")),
    );

    const middle = await spotOf(pinOf(page, "line"));
    expectAt(middle, { x: 520, y: 500 });
    expect(await paintsAt(markNode(page, "line"), middle)).toBe(true);

    const end = await spotOf(pinOf(page, "pen"));
    expect(await paintsAt(markNode(page, "pen"), end)).toBe(true);
    expect(Math.hypot(end.x - release.x, end.y - release.y)).toBeLessThan(30);

    // The top right of an oval's own curve.
    const curve = await spotOf(pinOf(page, "oval"));
    const box = await boxOf(markNode(page, "oval"));
    expect(curve.x).toBeGreaterThan(box.x + box.width * 0.75);
    expect(curve.y).toBeLessThan(box.y + box.height * 0.25);
    expect(await paintsAt(markNode(page, "oval"), curve)).toBe(true);
  });

  function outlineOf(node: Locator): Locator {
    return node.locator("[data-canvas-selection-outline]");
  }

  /** Adds a Text with the canvas's own tool, and ends its editing. */
  async function addText(
    page: Page,
    at: Point,
    words: string,
  ): Promise<Locator> {
    await page
      .getByRole("application", { name: "Canvas", exact: true })
      .focus();
    await page.keyboard.press("t");
    await page.mouse.click(at.x, at.y);
    const field = page.getByRole("textbox", { name: "Title text" });
    await field.fill(words);
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    return page.locator(".react-flow__node-title");
  }

  interface Box extends Point {
    readonly width: number;
    readonly height: number;
  }

  function expectSameBox(actual: Box, expected: Box): void {
    expectAt(actual, expected);
    expect(Math.abs(actual.width - expected.width)).toBeLessThan(2);
    expect(Math.abs(actual.height - expected.height)).toBeLessThan(2);
  }

  test("in comment mode a drawn item is outlined by name under the pointer on its ink, and while its box is open", async ({
    page,
  }) => {
    await open(page);
    // 200 by 150 of the canvas, which opens at 60%.
    await draw(page, "rect", [
      { x: 100, y: 450 },
      { x: 220, y: 540 },
    ]);
    const rect = markNode(page, "rect");
    const onLine = { x: 101, y: 495 };
    const inside = { x: 160, y: 495 };
    await page.keyboard.press("c");

    await page.mouse.move(inside.x, inside.y);
    await nextFrames(page, 2);
    await expect(outlineOf(rect)).toHaveCount(0);

    await page.mouse.move(onLine.x, onLine.y);
    await expect(outlineOf(rect)).toHaveText("rectangle · 200×150");
    expect(
      await page.evaluate(({ x, y }) => {
        const under = document.elementFromPoint(x, y);
        return under === null ? null : getComputedStyle(under).cursor;
      }, onLine),
    ).toBe("crosshair");

    await page.mouse.click(onLine.x, onLine.y);
    await page.mouse.move(inside.x, inside.y);
    // The picked outline has no name, and needs no pointer.
    await expect(outlineOf(rect)).toHaveText("");
    expectSameBox(await boxOf(outlineOf(rect)), await boxOf(rect));

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(outlineOf(rect)).toHaveCount(0);
  });

  test("a Text is commented on by its words, and the canvas beside them is the canvas", async ({
    page,
  }) => {
    await open(page);
    const text = await addText(page, { x: 100, y: 480 }, "Launch");
    const noteId = await idOfNode(text);
    const words = await boxOf(text.locator("[data-canvas-note-text]"));
    const whole = await boxOf(text);
    const beside = {
      x: (words.x + words.width + whole.x + whole.width) / 2,
      y: words.y + words.height / 2,
    };
    await page.keyboard.press("c");

    await page.mouse.click(beside.x, beside.y);
    await expect
      .poll(() => draftAnchor(page))
      .toMatchObject({ kind: "canvas-point", label: "Pinned on canvas" });
    await page.getByRole("button", { name: "Cancel" }).click();

    await page.mouse.click(words.x + words.width / 2, beside.y);
    await expect
      .poll(() => draftAnchor(page))
      .toMatchObject({ noteId, label: 'text "Launch"' });
    await page.getByRole("button", { name: "Cancel" }).click();

    // With the select tool the whole box is still the Text.
    await commentsToggle(page).click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await page.mouse.click(beside.x, beside.y);
    await expect(text).toContainClass("selected");
  });

  // Words wider than the Text's box are drawn smaller, to fit it. A Text's
  // padding is the canvas's own, whatever size the app's text is.
  for (const written of [
    { kind: "short", words: "Launch", uiText: "" },
    {
      kind: "shrunk",
      words: "Everything sign-up must do before it ships",
      uiText: "",
    },
    { kind: "tabbed", words: "Plan\tBuild\tShip", uiText: "" },
    { kind: "large-UI", words: "Launch", uiText: "48px" },
  ])
    test(`the outline and the pin of a ${written.kind} Text go by its words`, async ({
      page,
    }) => {
      await open(page);
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, written.uiText);
      const text = await addText(page, { x: 100, y: 480 }, written.words);
      await addThread(page, await idOfNode(text), "words");
      const words = await boxOf(text.locator("[data-canvas-note-text]"));

      // The pin stands after the last letter, not over it.
      const pin = await boxOf(pinOf(page, "words"));
      expectAt(pin, { x: words.x + words.width, y: words.y });

      await page.keyboard.press("c");
      // Onto the words from elsewhere, as a hover begins.
      await page.mouse.move(600, 600);
      await page.mouse.move(words.x + 4, words.y + words.height / 2);
      expectSameBox(await boxOf(outlineOf(text)), words);
    });

  test("the pin of a Text stays at the end of its words while it is being resized", async ({
    page,
  }) => {
    await open(page);
    // Wider than the box, so a wider box draws the words larger.
    const text = await addText(
      page,
      { x: 100, y: 480 },
      "Everything sign-up must do before it ships",
    );
    await addThread(page, await idOfNode(text), "words");
    const words = text.locator("[data-canvas-note-text]");
    const drawn = await boxOf(words);
    await page.mouse.click(drawn.x + 4, drawn.y + drawn.height / 2);
    const corner = await centreOf(
      text.locator(".react-flow__resize-control.handle.bottom.right"),
    );

    await page.mouse.move(corner.x, corner.y);
    await page.mouse.down();
    await page.mouse.move(corner.x + 120, corner.y, { steps: 5 });

    // Still held.
    await expect
      .poll(async () => (await boxOf(words)).width - drawn.width)
      .toBeGreaterThan(60);
    await expect
      .poll(async () => {
        const [pin, shown] = [
          await boxOf(pinOf(page, "words")),
          await boxOf(words),
        ];
        return Math.hypot(pin.x - (shown.x + shown.width), pin.y - shown.y);
      })
      .toBeLessThan(2);
    await page.mouse.up();
  });

  test("the pin of a Text follows its words into another font", async ({
    page,
  }) => {
    await open(page);
    const text = await addText(page, { x: 100, y: 480 }, "Launch plan");
    const noteId = await idOfNode(text);
    await addThread(page, noteId, "first");
    const words = text.locator("[data-canvas-note-text]");
    const before = await boxOf(words);

    await page.evaluate(() =>
      document.documentElement.style.setProperty(
        "--traycer-font-heading",
        "monospace",
      ),
    );
    await expect
      .poll(async () => Math.abs((await boxOf(words)).width - before.width))
      .toBeGreaterThan(4);
    // Nothing else on the canvas changes, to draw the pins again.
    const after = await boxOf(words);
    await expect
      .poll(async () => {
        const pin = await boxOf(pinOf(page, "first"));
        return Math.hypot(pin.x - (after.x + after.width), pin.y - after.y);
      })
      .toBeLessThan(2);
  });

  for (const outlined of ["under the mouse", "with its box open"] as const)
    test(`the outline of a Text ${outlined} follows its words into another font`, async ({
      page,
    }) => {
      await open(page);
      const text = await addText(page, { x: 100, y: 480 }, "Launch plan");
      const words = text.locator("[data-canvas-note-text]");
      const before = await boxOf(words);
      const on = { x: before.x + 6, y: before.y + before.height / 2 };
      await page.keyboard.press("c");
      // Onto the words from elsewhere, as a hover begins.
      await page.mouse.move(600, 600);
      if (outlined === "under the mouse") await page.mouse.move(on.x, on.y);
      else {
        await page.mouse.click(on.x, on.y);
        await page.mouse.move(600, 600);
      }
      await expect(outlineOf(text)).toBeVisible();

      await page.evaluate(() =>
        document.documentElement.style.setProperty(
          "--traycer-font-heading",
          "monospace",
        ),
      );
      await expect
        .poll(async () => Math.abs((await boxOf(words)).width - before.width))
        .toBeGreaterThan(4);

      // Nothing else on the canvas changes, to draw the outline again.
      await expect
        .poll(async () =>
          Math.abs(
            (await boxOf(outlineOf(text))).width - (await boxOf(words)).width,
          ),
        )
        .toBeLessThan(2);
    });

  test("a long flat oval drawn thick takes a press anywhere it is painted", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addNote("flat", {
        type: "oval",
        page: "page",
        x: 100,
        y: 520,
        w: 180,
        h: 12,
        size: 24,
      }),
    );
    const oval = page.locator('.react-flow__node[data-id="note:flat"]');
    await expect(oval).toBeVisible();

    const pressed = await oval.evaluate((node) => {
      const painted = node.querySelector("svg > ellipse");
      if (!(painted instanceof SVGGeometryElement)) return null;
      const drawing = painted.ownerSVGElement;
      if (drawing === null) return null;
      const box = drawing.getBoundingClientRect();
      const units = drawing.viewBox.baseVal;
      const paints = (x: number, y: number): boolean =>
        painted.isPointInStroke({
          x: ((x - box.left) * units.width) / box.width,
          y: ((y - box.top) * units.height) / box.height,
        });
      // The stroke reaches 12 canvas pixels out, 8 of the screen's here.
      let inPaint = 0;
      let missed = 0;
      for (let x = box.left - 10; x < box.right + 10; x += 1)
        for (let y = box.top - 10; y < box.bottom + 10; y += 1) {
          // Well inside the paint, clear of its soft edge.
          const within = [-0.5, 0.5].every(
            (step) => paints(x + step, y) && paints(x, y + step),
          );
          if (!within) continue;
          inPaint += 1;
          if (!node.contains(document.elementFromPoint(x, y))) missed += 1;
        }
      return { inPaint, missed };
    });

    expect(pressed?.inPaint).toBeGreaterThan(500);
    expect(pressed?.missed).toBe(0);
  });

  test("a comment being saved says so beside its pin, clear of a Text's words", async ({
    page,
  }) => {
    await open(page);
    const text = await addText(page, { x: 100, y: 480 }, "Launch");
    await draw(page, "rect", [
      { x: 320, y: 450 },
      { x: 440, y: 540 },
    ]);
    for (const [threadId, on] of [
      ["on-text", { noteId: await idOfNode(text) }],
      ["on-rect", { noteId: await idOfNode(markNode(page, "rect")) }],
      ["on-element", { elementId: "name" }],
    ] as const)
      await page.evaluate(
        ([thread, target]) =>
          (window as ProbeWindow).__playProbe?.addSavingComment(thread, target),
        [threadId, on] as const,
      );
    const labelOf = (threadId: string) =>
      pinOf(page, threadId).getByText("Saving");
    const words = await boxOf(text.locator("[data-canvas-note-text]"));

    const beside = await boxOf(labelOf("on-text"));
    const pin = await boxOf(pinOf(page, "on-text"));
    expect(beside.x).toBeGreaterThanOrEqual(pin.x + pin.width);
    expect(beside.x).toBeGreaterThanOrEqual(words.x + words.width);
    // Everything else keeps it on the left.
    for (const threadId of ["on-rect", "on-element"]) {
      const label = await boxOf(labelOf(threadId));
      expect(label.x + label.width).toBeLessThanOrEqual(
        (await boxOf(pinOf(page, threadId))).x,
      );
    }
  });

  // The bar and the corner handles are drawn over and beyond the item, and
  // close as comment mode starts.
  for (const rest of [
    { on: "its colour bar", outlines: 0 },
    { on: "a corner handle", outlines: 0 },
    { on: "the item itself", outlines: 1 },
  ] as const)
    test(`C outlines a note only under the mouse, resting on ${rest.on}`, async ({
      page,
    }) => {
      await open(page);
      // 120 by 60 of the screen, below the boards.
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.addNote("sticky", {
          type: "sticky",
          page: "page",
          x: 100,
          y: 520,
          w: 200,
          h: 100,
          text: "Ship it",
        }),
      );
      const note = page.locator('.react-flow__node[data-id="note:sticky"]');
      await note.click();
      const bar = page.getByRole("toolbar", { name: "Note formatting" });
      await expect(bar).toBeVisible();
      const corner = await centreOf(
        note.locator(".react-flow__resize-control.handle.bottom.right"),
      );
      const points = {
        "its colour bar": await centreOf(bar),
        // The handle's outer side, beyond the item.
        "a corner handle": { x: corner.x + 2, y: corner.y + 2 },
        "the item itself": await centreOf(note),
      };
      const at = points[rest.on];
      await page.mouse.move(at.x, at.y);

      await page.keyboard.press("c");

      await expect(commentsToggle(page)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(bar).toBeHidden();
      await expect(outlineOf(note)).toHaveCount(rest.outlines);
    });

  // The band over such a shape is wider than the shape itself.
  for (const mark of ["rect", "oval"] as const)
    test(`a very small ${mark} is still hit on its line, and just outside it`, async ({
      page,
    }) => {
      await open(page);
      await draw(page, mark, [
        { x: 200, y: 500 },
        { x: 207, y: 507 },
      ]);
      const node = markNode(page, mark);
      const noteId = await idOfNode(node);
      const box = await boxOf(node);
      await page.keyboard.press("c");

      for (const x of [box.x + 1, box.x - 4]) {
        await page.mouse.click(x, box.y + box.height / 2);
        await expect
          .poll(() => draftAnchor(page))
          .toMatchObject({ kind: "canvas-point", noteId });
        await page.getByRole("button", { name: "Cancel" }).click();
      }
    });

  // Zoomed in, the head is longer than such a line and wider than the band
  // along it. With no line to follow, the browser draws the head to the right.
  for (const arrow of [
    { called: "a very short arrow", drawn: { x: 0, y: -3 }, behind: "above" },
    { called: "an arrow of no length", drawn: null, behind: "left" },
  ] as const)
    test(`in comment mode the back of the head is still ${arrow.called}`, async ({
      page,
    }) => {
      await open(page);
      await page.getByRole("button", { name: /, zoom$/ }).click();
      await page.getByRole("menuitem", { name: "200%" }).click();
      await expect(
        page.getByRole("button", { name: "200%, zoom" }),
      ).toBeVisible();
      await waitForSettle(page);
      const tip = { x: 400, y: 560 };
      await draw(
        page,
        "arrow",
        arrow.drawn === null
          ? [tip]
          : [{ x: tip.x + arrow.drawn.x, y: tip.y + arrow.drawn.y }, tip],
      );
      const noteId = await idOfNode(markNode(page, "arrow"));
      await page.keyboard.press("c");

      // The head is 32px long here.
      await page.mouse.click(
        arrow.behind === "left" ? tip.x - 27 : tip.x,
        arrow.behind === "above" ? tip.y - 27 : tip.y,
      );

      await expect
        .poll(() => draftAnchor(page))
        .toMatchObject({ kind: "canvas-point", noteId });
    });

  test("a comment's pin follows its item while it is dragged and resized", async ({
    page,
  }) => {
    await open(page);
    await draw(page, "rect", [
      { x: 300, y: 450 },
      { x: 420, y: 540 },
    ]);
    const rect = markNode(page, "rect");
    await addThread(page, await idOfNode(rect), "rect");
    const pin = pinOf(page, "rect");
    const drawn = await boxOf(rect);

    // By its line, and still held.
    await page.mouse.move(301, 500);
    await page.mouse.down();
    await page.mouse.move(401, 560, { steps: 5 });
    await expect
      .poll(async () => (await boxOf(rect)).x - drawn.x)
      .toBeGreaterThan(60);
    await expect.poll(() => distance(pin, rect)).toBeLessThan(2);
    await page.mouse.up();

    const moved = await boxOf(rect);
    const corner = await centreOf(
      rect.locator(".react-flow__resize-control.handle.bottom.right"),
    );
    await page.mouse.move(corner.x, corner.y);
    await page.mouse.down();
    await page.mouse.move(corner.x + 70, corner.y + 30, { steps: 5 });
    await expect
      .poll(async () => (await boxOf(rect)).width - moved.width)
      .toBeGreaterThan(40);
    await expect.poll(() => distance(pin, rect)).toBeLessThan(2);
    await page.mouse.up();
  });

  test("a second comment on an item sits below the first, which stays put", async ({
    page,
  }) => {
    await open(page);
    await draw(page, "rect", [
      { x: 300, y: 450 },
      { x: 420, y: 540 },
    ]);
    const noteId = await idOfNode(markNode(page, "rect"));
    await addThread(page, noteId, "first");
    const alone = await boxOf(pinOf(page, "first"));

    await addThread(page, noteId, "second");

    const first = await boxOf(pinOf(page, "first"));
    const second = await boxOf(pinOf(page, "second"));
    expectAt(first, alone);
    expect(second.x).toBeCloseTo(first.x, 0);
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  });
});

test("a press on a board lets go of the words selected on it before", async ({
  page,
}) => {
  await open(page);
  const token = board(page, "A").locator('[data-tid="token"]');
  const selected = () => token.evaluate(() => String(getSelection()));
  const at = await pointOnBoard(page, "A", '[data-tid="token"]');
  // With the select tool: pick the element, then drag across its words.
  await page.mouse.click(at.x, at.y);
  await expect(page.locator("[data-canvas-selection-outline]")).toBeVisible();
  await page.mouse.move(at.x - 30, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 30, at.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(selected).not.toBe("");

  await commentsToggle(page).click();
  await page.mouse.click(at.x, at.y);

  await expect(page.getByRole("dialog", { name: "New comment" })).toBeVisible();
  // With nothing selected the page has no words to report at its next
  // scroll or resize, which would move the comment back onto them.
  await expect.poll(selected).toBe("");
  expect(await draftAnchor(page)).toMatchObject({
    kind: "element",
    elementId: "token",
  });
});

test.describe("a comment with words in it, and a press outside its box", () => {
  const WORDS = "half a thought";

  function commentField(page: Page): Locator {
    return page.locator(
      '[data-slot="anchored-draft-popover"] [contenteditable]',
    );
  }

  /** Every question the page asks from here on, each answered "Cancel". */
  function cancelQuestions(page: Page): string[] {
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      return dialog.dismiss();
    });
    return asked;
  }

  async function writeInBox(page: Page): Promise<void> {
    await commentField(page).fill(WORDS);
    await expect(commentField(page)).toHaveText(WORDS);
  }

  /** A rectangle and an oval below the boards, and a comment on the first. */
  async function writeOnRectangle(page: Page): Promise<void> {
    await open(page);
    await draw(page, "rect", [
      { x: 100, y: 450 },
      { x: 220, y: 540 },
    ]);
    await draw(page, "oval", [
      { x: 320, y: 450 },
      { x: 440, y: 540 },
    ]);
    await page.keyboard.press("c");
    await page.mouse.click(101, 495);
    await writeInBox(page);
  }

  test("on the canvas's own controls asks nothing, and the press acts", async ({
    page,
  }) => {
    await writeOnRectangle(page);
    const questions = cancelQuestions(page);
    const level = page.getByRole("button", { name: /%, zoom$/ });
    const before = await level.textContent();

    await level.click();
    await page.getByRole("menuitem", { name: /^Zoom in/ }).click();

    await expect(level).not.toHaveText(before ?? "");
    await expect(commentField(page)).toHaveText(WORDS);
    expect(questions).toEqual([]);
  });

  // In comment mode a pick asks for itself. Outside it the box asks at the
  // press, and the canvas must still count as the page.
  for (const outside of [
    {
      on: "another item",
      press: async (page: Page) => {
        const { x, y, height } = await boxOf(markNode(page, "rect"));
        await page.mouse.click(x + 1, y + height / 2);
      },
      untouched: (page: Page) =>
        expect(markNode(page, "rect")).not.toHaveClass(/\bselected\b/),
    },
    {
      on: "blank canvas",
      press: (page: Page) => page.mouse.click(600, 520),
      // A click there lets go of the element, had it got through.
      untouched: (page: Page, element: Point) =>
        expect.poll(() => selectionDistanceFrom(page, element)).toBeLessThan(2),
    },
    {
      on: "blank canvas with the rectangle tool",
      press: async (page: Page) => {
        await page.getByRole("button", { name: "Rectangle (R)" }).click();
        await drag(page, [
          { x: 600, y: 520 },
          { x: 660, y: 580 },
        ]);
      },
      untouched: (page: Page) => expect(markNode(page, "rect")).toHaveCount(1),
    },
  ])
    test(`asks once for a press on ${outside.on} outside comment mode, and Cancel stops it`, async ({
      page,
    }) => {
      await open(page);
      await draw(page, "rect", [
        { x: 100, y: 450 },
        { x: 220, y: 540 },
      ]);
      // The box of a comment opened from a picked element, with the select
      // tool still in hand.
      const element = await pointOnBoard(page, "A", '[data-tid="name"]');
      await page.mouse.click(element.x, element.y);
      await page.getByRole("button", { name: "Comment", exact: true }).click();
      await writeInBox(page);
      const questions = cancelQuestions(page);

      await outside.press(page);
      await nextFrames(page, 3);

      expect(questions).toHaveLength(1);
      await expect(commentField(page)).toHaveText(WORDS);
      await outside.untouched(page, element);
    });

  test("keeps no outline on a board element picked after a comment on a drawn item, once that is cancelled", async ({
    page,
  }) => {
    await writeOnRectangle(page);
    const questions = cancelQuestions(page);
    const element = await pointOnBoard(page, "A", '[data-tid="name"]');

    await page.mouse.click(element.x, element.y);

    await expect.poll(() => questions.length).toBe(1);
    // The item commented on draws its own.
    const outlines = page.locator("[data-canvas-selection-outline].ring-1");
    await expect(outlines).toHaveCount(1);
    await expect(
      markNode(page, "rect").locator("[data-canvas-selection-outline]"),
    ).toHaveCount(1);
  });

  for (const pick of [
    { where: "its own pane", picking: 0 },
    { where: "the other pane", picking: 1 },
  ])
    test(`puts the outline back after a cancelled pick in ${pick.where}, and takes it away with the box`, async ({
      page,
    }) => {
      const panes = await openTwoPanes(page);
      const writing = panes.nth(0);
      const picking = panes.nth(pick.picking);
      for (const pane of pick.picking === 0 ? [writing] : [writing, picking])
        await pane.getByRole("button", { name: "Comments" }).click();
      const element = await pointOnBoard(writing, "A", '[data-tid="name"]');
      await page.mouse.click(element.x, element.y);
      await writeInBox(page);
      const questions: string[] = [];
      let discard = false;
      page.on("dialog", (dialog) => {
        questions.push(dialog.message());
        return discard ? dialog.accept() : dialog.dismiss();
      });
      const commented = await pointOnBoard(picking, "A", '[data-tid="name"]');
      const other = await pointOnBoard(picking, "A", '[data-tid="token"]');

      await page.mouse.click(other.x, other.y);

      await expect.poll(() => questions.length).toBe(1);
      await expect
        .poll(() => selectionDistanceFrom(picking, commented))
        .toBeLessThan(2);

      discard = true;
      await page.getByRole("button", { name: "Cancel" }).click();

      await expect.poll(() => questions.length).toBe(2);
      await expect(commentField(page)).toHaveCount(0);
      await expect(
        page.locator("[data-canvas-selection-outline].ring-1"),
      ).toHaveCount(0);
    });

  test("asks nothing for a press in another pane that shows the canvas, and the press acts there", async ({
    page,
  }) => {
    const panes = await openTwoPanes(page);
    // Below the boards, in both panes.
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addNote("sticky", {
        type: "sticky",
        page: "page",
        x: 100,
        y: 620,
        w: 400,
        h: 300,
        text: "Ship it",
      }),
    );
    const noteIn = (pane: number) =>
      panes.nth(pane).locator('.react-flow__node[data-id="note:sticky"]');
    await panes.nth(0).getByRole("button", { name: "Comments" }).click();
    await noteIn(0).click();
    await writeInBox(page);
    const questions = cancelQuestions(page);

    // The note's lower right corner, clear of the box in the first pane.
    const other = await boxOf(noteIn(1));
    await page.mouse.click(
      other.x + other.width - 5,
      other.y + other.height - 5,
    );

    await expect(noteIn(1)).toHaveClass(/\bselected\b/);
    await expect(commentField(page)).toHaveText(WORDS);
    expect(questions).toEqual([]);
  });
});

test.describe("a press that leaves the comment box open keeps the keyboard in it", () => {
  const COMMENT_BOX = '[data-slot="anchored-draft-popover"] [contenteditable]';

  /** The letter typed after the press goes where the caret was left. */
  async function expectStillTyping(page: Page): Promise<void> {
    await expectTypingAtCaret(page, page.locator(COMMENT_BOX));
    // Outside the box, "c" is the shortcut that leaves comment mode.
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  }

  /** Two items below the boards, with a comment box open on the first. */
  async function commentOnRectangle(page: Page): Promise<void> {
    await open(page);
    await draw(page, "rect", [
      { x: 100, y: 450 },
      { x: 220, y: 540 },
    ]);
    await draw(page, "oval", [
      { x: 320, y: 450 },
      { x: 440, y: 540 },
    ]);
    await page.keyboard.press("c");
    await page.mouse.click(101, 495);
    await typeAndStepBack(page, page.locator(COMMENT_BOX));
  }

  test("after another click on the item commented on", async ({ page }) => {
    await commentOnRectangle(page);

    // Its top line; the box stands below the first click.
    await page.mouse.click(160, 451);

    await expectStillTyping(page);
  });

  for (const press of [
    { on: "another item", at: { x: 321, y: 495 } },
    { on: "blank canvas", at: { x: 600, y: 520 } },
  ])
    test(`after declining to discard it for a comment on ${press.on}`, async ({
      page,
    }) => {
      const questions: string[] = [];
      page.on("dialog", (dialog) => {
        questions.push(dialog.message());
        return dialog.dismiss();
      });
      await commentOnRectangle(page);

      await page.mouse.click(press.at.x, press.at.y);

      await expectStillTyping(page);
      expect(questions).toHaveLength(1);
    });

  test("after another press on the board element commented on", async ({
    page,
  }) => {
    await open(page);
    await commentsToggle(page).click();
    const element = await pointOnBoard(page, "A", '[data-tid="name"]');
    await page.mouse.click(element.x, element.y);
    await typeAndStepBack(page, page.locator(COMMENT_BOX));

    await page.mouse.click(element.x, element.y);

    await expectStillTyping(page);
  });

  // The box is a dialog: a press on a part of it that is no control focuses
  // the dialog itself.
  for (const part of [
    "its title",
    "its padding",
    "the space beside its buttons",
  ] as const)
    test(`after a press on ${part}`, async ({ page }) => {
      await commentOnRectangle(page);
      const dialog = page.getByRole("dialog", { name: "New comment" });
      const box = await boxOf(dialog);
      const title = await boxOf(dialog.getByText("rectangle", { exact: true }));
      const buttons = await boxOf(
        dialog.getByRole("button", { name: "Cancel" }),
      );
      const points = {
        "its title": { x: title.x + 4, y: title.y + title.height / 2 },
        "its padding": { x: box.x + 3, y: box.y + box.height / 2 },
        "the space beside its buttons": {
          x: box.x + 30,
          y: buttons.y + buttons.height / 2,
        },
      };

      await page.mouse.click(points[part].x, points[part].y);

      await expectStillTyping(page);
    });

  // Only the box's own focus is passed on to the field, never its buttons'.
  test("and Tab still goes from the field to its buttons", async ({ page }) => {
    await commentOnRectangle(page);

    await page.keyboard.press("Tab");

    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  });
});
