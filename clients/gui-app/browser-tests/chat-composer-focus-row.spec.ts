import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The composer's one row on the keyboard focus layout: on the iPhone 17 in
// landscape 194 is left above the keyboard, so an empty row has to be its 44 for
// Send to clear it, and a long draft may take a third of what is left. Only a layout engine can read that off the real `ChatComposer`.
// Which composer draws the row is decided in jsdom next to the composer.

const COMPOSER = "[data-chat-composer]";
const EDITOR = "[data-composer-editor]";
// By its name: the phone's toolbar draws the row, and the desktop's draws
// the composer without it.
const SEND = '[data-chat-composer] button[aria-label="Send"]';
const GRABBER = "[data-composer-grabber]";
const DRAFT_GRABBER = "[data-composer-draft-grabber]";
const EXPANDED = "[data-composer-expanded]";
const SHEET = "[data-composer-shell]";
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

// The phone toolbar's controls beside Send: two before the draft and, with
// dictation available, two after it.
const ATTACH = '[data-chat-composer] button[aria-label="Attach"]';
const PERMISSIONS = '[data-testid="composer-mobile-options-trigger"]';
const MODEL = '[data-chat-composer] button[aria-label="Select model"]';
const MICROPHONE =
  '[data-chat-composer] button[aria-label="Start voice input"]';
const ROW_IN_ORDER = [ATTACH, PERMISSIONS, EDITOR, MODEL, MICROPHONE, SEND];

async function openComposer(page: Page, search: string): Promise<void> {
  await page.goto(`${fixture("chat-send-follow")}${search}`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => {
    window.__followDriver?.open("idle");
  });
  await expect(page.locator(EDITOR)).toBeVisible();
  await nextFrames(page, 2);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("no box");
  return box;
}

/**
 * Each of `parts` shows inside the card, and ends where the next one starts or
 * before it: one line, in this order, with nothing over anything else.
 */
async function expectOneLine(
  page: Page,
  parts: readonly string[],
): Promise<void> {
  const composer = await boxOf(page.locator(COMPOSER));
  let previousEnd = composer.x;
  for (const part of parts) {
    await expect(page.locator(part), part).toBeVisible();
    const box = await boxOf(page.locator(part));
    expect(box.x, part).toBeGreaterThanOrEqual(previousEnd - 0.5);
    expect(box.y, part).toBeGreaterThanOrEqual(composer.y - 0.5);
    expect(box.y + box.height, part).toBeLessThanOrEqual(
      composer.y + composer.height + 0.5,
    );
    previousEnd = box.x + box.width;
  }
  expect(previousEnd).toBeLessThanOrEqual(composer.x + composer.width + 0.5);
}

/** Attaches an image to the draft, as a paste does. */
async function pasteImage(page: Page): Promise<void> {
  await page.locator(EDITOR).evaluate((editor, png) => {
    const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "probe.png", { type: "image/png" }));
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, ONE_PIXEL_PNG);
}

/** A press at (x, y), dragged `travel` down (negative is up), then released. */
async function pullFrom(
  page: Page,
  x: number,
  y: number,
  travel: number,
): Promise<void> {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + travel, { steps: 4 });
  await page.mouse.up();
}

test.use({ viewport: { width: 874, height: 402 }, hasTouch: true });

test("draws the card as one 44 row", async ({ page }) => {
  await openComposer(page, "?focus-row&dictation");
  const composer = await boxOf(page.locator(COMPOSER));
  expect(composer.height).toBeLessThanOrEqual(44.5);
});

test("puts Send inside the row, beside the editor", async ({ page }) => {
  await openComposer(page, "?focus-row");
  const composer = await boxOf(page.locator(COMPOSER));
  const editor = await boxOf(page.locator(EDITOR));
  const send = await boxOf(page.locator(SEND));

  expect(send.y).toBeGreaterThanOrEqual(composer.y);
  expect(send.y + send.height).toBeLessThanOrEqual(
    composer.y + composer.height + 0.5,
  );
  expect(send.x).toBeGreaterThanOrEqual(editor.x + editor.width);
});

test.describe("a long draft", () => {
  async function typeLongDraft(page: Page, search: string): Promise<void> {
    await openComposer(page, search);
    await page.locator(EDITOR).click();
    await page.keyboard.insertText(
      Array.from({ length: 160 }, (_, index) => `word${String(index)}`).join(
        " ",
      ),
    );
    await nextFrames(page, 2);
  }

  test("takes about a third of what an iPhone 17's keyboard leaves", async ({
    page,
  }) => {
    await typeLongDraft(page, "?focus-row&dictation&keyboard=208");
    const composer = await boxOf(page.locator(COMPOSER));
    expect(composer.height).toBeGreaterThan(44.5);
    expect(composer.height).toBeLessThanOrEqual(194 * 0.35 + 4.5);
  });

  test("shows whole beside an image over the open Duo's keyboard", async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 952, height: 669 });
    await openComposer(page, "?focus-row&dictation&keyboard=264");
    await page.locator(EDITOR).click();
    await pasteImage(page);
    const chip = page.getByRole("button", { name: /^Open / });
    await expect(chip).toBeVisible();
    await page.keyboard.insertText(
      Array.from({ length: 30 }, (_, index) => `word${String(index)}`).join(
        " ",
      ),
    );
    await nextFrames(page, 2);
    await page.screenshot({ path: testInfo.outputPath("draft.png") });

    const hidden = await page
      .locator(EDITOR)
      .evaluate((editor) => editor.scrollHeight - editor.clientHeight);
    expect(hidden).toBeLessThanOrEqual(0);
    const composer = await boxOf(page.locator(COMPOSER));
    const editor = await boxOf(page.locator(EDITOR));
    expect(editor.height).toBeGreaterThan(60);
    expect(editor.y + editor.height).toBeLessThanOrEqual(
      composer.y + composer.height + 0.5,
    );
    expect(composer.y + composer.height).toBeLessThanOrEqual(405.5);
    expect((await boxOf(chip)).y).toBeGreaterThanOrEqual(composer.y + 6);
  });

  test("scrolls inside the editor", async ({ page }) => {
    await typeLongDraft(page, "?focus-row&dictation");
    const moved = await page.locator(EDITOR).evaluate((editor) => {
      editor.scrollTop = 0;
      editor.scrollTop = editor.scrollHeight;
      return editor.scrollTop;
    });
    expect(moved).toBeGreaterThan(0);
  });
});

test.describe("the phone toolbar's controls", () => {
  test("stand in the row, around the draft", async ({ page }) => {
    await openComposer(page, "?focus-row&dictation");
    await expectOneLine(page, ROW_IN_ORDER);
  });

  test("leave the draft two fifths of a 384 row, cutting a long model name off", async ({
    page,
  }) => {
    // The narrowest pane a phone on its side can show.
    await page.setViewportSize({ width: 384, height: 402 });
    await openComposer(page, "?focus-row&dictation");
    const longName = "A model with a far longer name than any row has room for";
    const model = page.locator(MODEL);
    await model.getByText("Select model").evaluate((label, text) => {
      label.textContent = text;
    }, longName);
    await nextFrames(page, 2);

    await expectOneLine(page, ROW_IN_ORDER);
    const row = await boxOf(page.locator("[data-composer-focus-row]"));
    const draft = await boxOf(
      page.locator("[data-composer-focus-row] > [data-layout-passive]"),
    );
    expect(draft.width).toBeGreaterThanOrEqual(row.width * 0.4 - 0.5);
    const name = model.getByText(longName);
    const [shown, whole] = await name.evaluate((label) => [
      label.clientWidth,
      label.scrollWidth,
    ]);
    expect(shown).toBeLessThan(whole);
    const nameBox = await boxOf(name);
    const modelBox = await boxOf(model);
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(
      modelBox.x + modelBox.width + 0.5,
    );
  });

  test("give way to the recording strip, which leaves the row its height", async ({
    page,
  }) => {
    // A runner has no microphone: a silent stream stands for one.
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.resolve(
          new AudioContext().createMediaStreamDestination().stream,
        );
    });
    await openComposer(page, "?focus-row&dictation");
    const idle = await boxOf(page.locator(COMPOSER));
    await page.locator(MICROPHONE).click();
    const stop = '[aria-label="Stop and insert transcript"]';
    await expect(page.locator(stop)).toBeVisible();
    await nextFrames(page, 2);

    await expectOneLine(page, [
      EDITOR,
      '[aria-label="Cancel voice input"]',
      stop,
    ]);
    const recording = await boxOf(page.locator(COMPOSER));
    expect(recording.height).toBeLessThanOrEqual(idle.height + 0.5);
  });

  test("are drawn in the opened sheet too", async ({ page }) => {
    await openComposer(page, "?focus-row&dictation");
    const zone = await boxOf(page.locator(GRABBER));
    await pullFrom(
      page,
      zone.x + zone.width / 2,
      zone.y + zone.height / 2,
      -60,
    );
    await expect(page.locator(EXPANDED)).toBeVisible();
    for (const control of [MODEL, MICROPHONE]) {
      await expect(page.locator(control), control).toBeVisible();
    }
  });
});

test.describe("the pull zone on the row", () => {
  async function typeDraft(page: Page): Promise<number> {
    await openComposer(page, "?focus-row");
    await page.locator(EDITOR).click();
    await page.keyboard.insertText("a draft");
    await nextFrames(page, 2);
    return page.locator(EDITOR).evaluate((editor) => {
      const range = document.createRange();
      range.selectNodeContents(editor);
      return range.getBoundingClientRect().top;
    });
  }

  test("ends above Send and the draft's first line", async ({ page }) => {
    const firstLineTop = await typeDraft(page);
    const zone = await boxOf(page.locator(GRABBER));
    const send = await boxOf(page.locator(SEND));
    expect(zone.y + zone.height).toBeLessThanOrEqual(send.y + 0.5);
    expect(zone.y + zone.height).toBeLessThanOrEqual(firstLineTop + 0.5);
  });

  test("goes on down to the draft's first line beside Send, never over it", async ({
    page,
  }) => {
    const firstLineTop = await typeDraft(page);
    const zone = await boxOf(page.locator(GRABBER));
    const draftZone = await boxOf(page.locator(DRAFT_GRABBER));
    const send = await boxOf(page.locator(SEND));
    // Below Send's top, so deeper than the edge's zone, and meeting it.
    expect(draftZone.y + draftZone.height).toBeGreaterThan(send.y + 2);
    expect(draftZone.y).toBeLessThanOrEqual(zone.y + zone.height);
    expect(draftZone.y + draftZone.height).toBeLessThanOrEqual(
      firstLineTop + 0.5,
    );
    expect(draftZone.x + draftZone.width).toBeLessThanOrEqual(send.x + 0.5);
  });

  test("leaves every edge of Send to Send", async ({ page }) => {
    await openComposer(page, "?focus-row");
    // A disabled button takes no hits of its own.
    await page.locator(EDITOR).click();
    await page.keyboard.insertText("a draft");
    await nextFrames(page, 2);
    const hits = await page.locator(SEND).evaluate((button) => {
      const { top, bottom, left, right } = button.getBoundingClientRect();
      const inset = 2;
      return [
        [(left + right) / 2, top + inset],
        [(left + right) / 2, bottom - inset],
        [left + inset, (top + bottom) / 2],
        [right - inset, (top + bottom) / 2],
      ].map(([x, y]) => button.contains(document.elementFromPoint(x, y)));
    });
    expect(hits).toEqual([true, true, true, true]);
  });

  test("lets a touch at Send's upper edge send the draft", async ({ page }) => {
    await openComposer(page, "?focus-row");
    await page.locator(EDITOR).click();
    await page.keyboard.insertText("a draft");
    await nextFrames(page, 2);
    const send = await boxOf(page.locator(SEND));
    await page.touchscreen.tap(send.x + send.width / 2, send.y + 3);
    await expect
      .poll(() => page.evaluate(() => window.__followDriver?.lastMessageId()))
      .not.toBeNull();
  });

  test("still opens the sheet on a pull from the edge, over Send's column", async ({
    page,
  }) => {
    await openComposer(page, "?focus-row");
    const zone = await boxOf(page.locator(GRABBER));
    const send = await boxOf(page.locator(SEND));
    await pullFrom(
      page,
      send.x + send.width / 2,
      zone.y + zone.height / 2,
      -60,
    );
    await expect(page.locator(EXPANDED)).toBeVisible();
    await expect(page.locator("[data-composer-focus-row]")).toHaveCount(0);
  });

  test("opens the sheet on a pull from just above the draft's first line, across the edge's zone, and lets it go on release", async ({
    page,
  }) => {
    // One pull: it starts in the draft's zone and crosses the edge's on the
    // way up. Opening the sheet takes the row, and the draft's zone with it,
    // away mid-pull: the release still has to end the pull.
    const firstLineTop = await typeDraft(page);
    const editor = await boxOf(page.locator(EDITOR));
    await pullFrom(page, editor.x + editor.width / 2, firstLineTop - 1, -60);
    await expect(page.locator(EXPANDED)).toBeVisible();
    await page.waitForFunction("document.getAnimations().length === 0");

    await expect(page.locator(SHEET)).not.toHaveAttribute(
      "data-composer-pulling",
    );
    const sheet = await boxOf(page.locator(SHEET));
    const slot = await boxOf(page.locator("[data-composer-sheet-slot]"));
    expect(Math.abs(sheet.y - slot.y)).toBeLessThan(0.5);

    const zone = await boxOf(page.locator(GRABBER));
    await pullFrom(page, zone.x + zone.width / 2, zone.y + zone.height / 2, 40);
    await expect(page.locator(EXPANDED)).toHaveCount(0);
  });

  test("leaves an attachment's thumbnail to the thumbnail, to its top edge", async ({
    page,
  }) => {
    await openComposer(page, "?focus-row");
    await page.locator(EDITOR).click();
    await pasteImage(page);
    const open = page.getByRole("button", { name: /^Open / });
    await expect(open).toBeVisible();
    await nextFrames(page, 2);

    const hits = await open.evaluate((button) => {
      const { top, left, right } = button.getBoundingClientRect();
      return [left + 4, (left + right) / 2, right - 4].flatMap((x) =>
        [top + 0.5, top + 1.5].map((y) =>
          button.contains(document.elementFromPoint(x, y)),
        ),
      );
    });
    expect(hits).toEqual([true, true, true, true, true, true]);
  });

  test("keeps the sheet open across a blur and the next focus, and closes it on a pull down", async ({
    page,
  }) => {
    await openComposer(page, "?focus-row");
    const zone = await boxOf(page.locator(GRABBER));
    await pullFrom(
      page,
      zone.x + zone.width / 2,
      zone.y + zone.height / 2,
      -60,
    );
    await expect(page.locator(EXPANDED)).toBeVisible();
    // The sheet eases to its top; read its zone once it is there.
    await page.waitForFunction("document.getAnimations().length === 0");

    await page.locator(EDITOR).evaluate((editor) => {
      if (editor instanceof HTMLElement) editor.blur();
    });
    await nextFrames(page, 2);
    await expect(page.locator(EXPANDED)).toBeVisible();
    await page.locator(EDITOR).focus();
    await nextFrames(page, 2);
    await expect(page.locator(EXPANDED)).toBeVisible();

    const open = await boxOf(page.locator(GRABBER));
    await pullFrom(page, open.x + open.width / 2, open.y + open.height / 2, 40);
    await expect(page.locator(EXPANDED)).toHaveCount(0);
  });
});

test.describe("the mention and slash menus over the row", () => {
  // The installed app's keyboard over a window that keeps its height, as the
  // Pro Max in landscape draws it: 440 tall, so `vh` is the window's.
  test.use({ viewport: { width: 956, height: 440 }, hasTouch: true });
  const MENU = '[data-slot="composer-menu"]';
  const ROW = "[data-composer-focus-row]";

  async function openMenu(
    page: Page,
    keyboard: number,
    trigger: string,
  ): Promise<void> {
    await openComposer(page, `?focus-row&keyboard=${String(keyboard)}`);
    await page.locator(EDITOR).click();
    await page.keyboard.type(trigger);
    await expect(page.locator(MENU)).toBeVisible();
    await nextFrames(page, 2);
  }

  for (const trigger of ["@", "/"]) {
    test(`the ${trigger} menu ends above the row while two result rows fit above it, leaving the query in view`, async ({
      page,
    }) => {
      // The Pro Max's 208 keyboard leaves 232.
      await openMenu(page, 208, trigger);
      const menu = await boxOf(page.locator(MENU));
      const row = await boxOf(page.locator(ROW));
      expect(menu.y + menu.height).toBeLessThanOrEqual(row.y + 0.5);
    });
  }

  test("the @ menu runs over the row, down to the keyboard, where fewer than two result rows fit above it", async ({
    page,
  }) => {
    // A 298 keyboard leaves 142: under 90 above the row.
    await openMenu(page, 298, "@");
    const menu = await boxOf(page.locator(MENU));
    const row = await boxOf(page.locator(ROW));
    expect(menu.y + menu.height).toBeGreaterThan(row.y);
    expect(menu.y + menu.height).toBeLessThanOrEqual(440 - 298 + 0.5);
    const list = await boxOf(page.locator(`${MENU} [role="listbox"]`));
    const second = await boxOf(page.locator(`${MENU} [role="option"]`).nth(1));
    expect(second.y + second.height).toBeLessThanOrEqual(
      list.y + list.height + 0.5,
    );
  });

  test.describe("on the iPhone 17", () => {
    test.use({ viewport: { width: 874, height: 402 } });

    test("the @ menu ends above the row with two rows of 44 in view", async ({
      page,
    }) => {
      // Its 208 keyboard leaves 194: two rows fit above the row, not three.
      await openMenu(page, 208, "@");
      const menu = await boxOf(page.locator(MENU));
      const row = await boxOf(page.locator(ROW));
      expect(menu.y + menu.height).toBeLessThanOrEqual(row.y + 0.5);
      const list = await boxOf(page.locator(`${MENU} [role="listbox"]`));
      const options = page.locator(`${MENU} [role="option"]`);
      for (const index of [0, 1]) {
        const option = await boxOf(options.nth(index));
        expect(option.height).toBeGreaterThanOrEqual(44);
        expect(option.y + option.height).toBeLessThanOrEqual(
          list.y + list.height + 0.5,
        );
      }
    });
  });
});

// Off the one row the typed line is in the card, under a list that opens above.
test.describe("the @ menu over the line being typed", () => {
  const MENU = '[data-slot="composer-menu"]';

  /** Types "@" and reads where the list ends and the typed line begins. */
  async function typeMention(
    page: Page,
  ): Promise<{ readonly menuEnd: number; readonly lineTop: number }> {
    await openComposer(page, "");
    await page.locator(EDITOR).click();
    await page.keyboard.type("@");
    // The three categories this fixture has to list.
    await expect(page.locator(`${MENU} [role="option"]`)).toHaveCount(3);
    await nextFrames(page, 2);
    const menu = await boxOf(page.locator(MENU));
    const line = await boxOf(page.locator(`${EDITOR} p`));
    return { menuEnd: menu.y + menu.height, lineTop: line.y };
  }

  test.describe("on a phone", () => {
    // 250 leaves about 135 above the typed line, between the gutters: room for
    // the header and two rows of 44, not for all three.
    test.use({ viewport: { width: 412, height: 250 }, isMobile: true });

    test("ends above the line, with two rows in view", async ({ page }) => {
      const { menuEnd, lineTop } = await typeMention(page);
      expect(menuEnd).toBeLessThanOrEqual(lineTop + 0.5);
      const list = await boxOf(page.locator(`${MENU} [role="listbox"]`));
      const second = await boxOf(
        page.locator(`${MENU} [role="option"]`).nth(1),
      );
      expect(second.y + second.height).toBeLessThanOrEqual(
        list.y + list.height + 0.5,
      );
    });
  });

  test.describe("on a desktop", () => {
    // 210 leaves about 95 there: room for the header and two of its shorter
    // rows, not for all three.
    test.use({ viewport: { width: 900, height: 210 }, hasTouch: false });

    test("keeps its place, over the line", async ({ page }) => {
      const { menuEnd, lineTop } = await typeMention(page);
      expect(menuEnd).toBeGreaterThan(lineTop);
    });
  });
});

test.describe("the transcript's jump pill over the row", () => {
  // The iPhone 17's 194 above the keyboard, with the transcript scrolled back.
  test.use({ viewport: { width: 874, height: 194 }, hasTouch: true });

  async function showPill(page: Page): Promise<Locator> {
    await openComposer(page, "?focus-row");
    await page.mouse.move(300, 70);
    await page.mouse.wheel(0, -200);
    const pill = page.getByRole("button", { name: "Scroll to end" });
    await expect(pill).toBeVisible();
    await nextFrames(page, 2);
    return pill;
  }

  test("is clear of the pull zone", async ({ page }) => {
    const pill = await showPill(page);
    const zone = await boxOf(page.locator(GRABBER));
    const box = await boxOf(pill);
    expect(box.y + box.height).toBeLessThanOrEqual(zone.y + 0.5);
  });

  test("takes a touch at its bottom edge", async ({ page }) => {
    const pill = await showPill(page);
    const box = await boxOf(pill);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - 3);
    await expect
      .poll(() => page.evaluate(() => window.__followDriver?.probe().distance))
      .toBeLessThan(2);
  });
});
