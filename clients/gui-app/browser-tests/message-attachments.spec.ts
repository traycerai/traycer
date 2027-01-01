import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, type Point } from "./support/fixtures.ts";

// Browser regression: pictures and comments attached to a message take a small,
// steady amount of room, in the message box and in the sent message.
// How tall a row is and whether it fits a phone are decided by layout.

const PHONE = { width: 390, height: 740 };

interface SentCommentPoints {
  readonly firstWord: Point;
  readonly secondWord: Point;
  readonly message: Point;
  readonly messageEnd: Point;
}

async function openBox(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("message-attachments")}?where=box&${query}`);
  await expect(page.locator("[data-composer-editor]")).toBeVisible();
}

async function openSent(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("message-attachments")}?where=sent&${query}`);
  await expect(page.locator("[data-user-message-display]")).toBeVisible();
}

function group(page: Page) {
  return page.getByTestId("comment-group-card");
}

async function expectNoSidewaysOverflow(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

test("twelve comments take no more height than two, in the box and once sent", async ({
  page,
}) => {
  await openBox(page, "comments=2&pages=1");
  const two = await boxOf(page.locator("[data-composer-editor-frame]"));
  await openBox(page, "comments=12&pages=1");
  await expect(group(page)).toHaveCount(1);
  const twelve = await boxOf(page.locator("[data-composer-editor-frame]"));
  expect(twelve.height).toBeCloseTo(two.height, 0);

  await openSent(page, "comments=2&pages=1");
  const sentTwo = await boxOf(page.locator("[data-user-message-display]"));
  await openSent(page, "comments=12&pages=1");
  const sentTwelve = await boxOf(page.locator("[data-user-message-display]"));
  expect(sentTwelve.height).toBeCloseTo(sentTwo.height, 0);
});

test("a comment card stands as tall as the pictures beside it, above the words", async ({
  page,
}) => {
  await openSent(page, "images=2&comments=3&pages=1");
  const card = await boxOf(group(page));
  const picture = await boxOf(
    // The button lies inside its tile's border.
    page.locator("div:has(> [data-attachment-image-tile])").first(),
  );
  const words = await boxOf(page.getByText("Fix these, please"));

  expect(card.height).toBeCloseTo(picture.height, 0);
  expect(card.y + card.height).toBeLessThanOrEqual(words.y);
});

for (const width of [390, 860]) {
  for (const where of ["box", "sent"] as const) {
    test(`thirty pictures fill one row, then count the rest: ${where}, ${String(width)} wide`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 740 });
      const open = where === "box" ? openBox : openSent;
      await open(page, "images=30");
      const tiles = page.locator("[data-attachment-image-tile]");
      const more = page.getByRole("button", { name: /^Show \d+ more images$/ });
      await expect(more).toBeVisible();
      const shown = await tiles.count();
      await expect(more).toHaveText(`+${String(30 - shown)}`);

      const first = await boxOf(tiles.first());
      const last = await boxOf(more);
      const row = await boxOf(more.locator(".."));
      expect(last.y).toBeLessThan(first.y + first.height);
      expect(row.x + row.width - (last.x + last.width)).toBeLessThan(
        last.width + 8,
      );
      await expectNoSidewaysOverflow(page);

      await more.click();
      const opened =
        where === "box"
          ? page.getByText("30 images", { exact: true })
          : page.getByLabel(`Image ${String(shown + 1)} of 30`);
      await expect(opened).toBeVisible();
    });
  }
}

for (const where of ["box", "sent"] as const) {
  test(`nine pictures share one row: ${where}`, async ({ page }) => {
    const open = where === "box" ? openBox : openSent;
    await open(page, "images=9");
    const tiles = page.locator("[data-attachment-image-tile]");
    await expect(tiles).toHaveCount(9);

    expect((await boxOf(tiles.last())).y).toBeCloseTo(
      (await boxOf(tiles.first())).y,
      0,
    );
  });

  test(`one comment stands beside the picture: ${where}`, async ({ page }) => {
    const open = where === "box" ? openBox : openSent;
    await open(page, "images=1&comments=1&pages=1");
    const card = await boxOf(page.getByTestId("browser-annotation-card"));
    const picture = await boxOf(page.locator("[data-attachment-image-tile]"));

    expect(card.x).toBeGreaterThan(picture.x + picture.width);
    expect(card.y).toBeLessThan(picture.y + picture.height);
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true });

  for (const where of ["box", "sent"] as const) {
    test(`many attachments fit the width: ${where}`, async ({ page }) => {
      const open = where === "box" ? openBox : openSent;
      await open(page, "images=9&comments=12&pages=3");

      await expectNoSidewaysOverflow(page);
      const card = await boxOf(group(page).first());
      expect(card.x).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width).toBeLessThanOrEqual(PHONE.width);
    });
  }
});

test("one comment is removed from the open list and brought back", async ({
  page,
}) => {
  await openBox(page, "images=2&comments=3&pages=1");
  await group(page).click();
  const list = page.getByRole("group", { name: "Attachments" });
  const rows = list.getByTestId("browser-annotation-card");
  await expect(rows).toHaveCount(3);

  await rows.first().getByRole("button", { name: "Remove annotation" }).click();
  await expect(rows).toHaveCount(2);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(3);
});

test("a sent group opens every comment beside its picture", async ({
  page,
}) => {
  await openSent(page, "comments=3&pages=1");
  await group(page).click();

  const reader = page.getByRole("dialog");
  const picture = reader.locator("img").first();
  await expect(picture).toBeVisible();
  const entries = reader.getByLabel("Attachments").getByRole("button");
  await expect(entries).toHaveCount(3);
  for (const [index, words] of [
    "The petals should fade out softly at the edge, not stop dead",
    "Too much space above this heading",
    "Use the same green as the button",
  ].entries()) {
    const entry = entries.nth(index);
    await entry.click();
    await expect(entry).toHaveAttribute("aria-current", "true");
    await expect(entry).toContainText(words);
    await expect(picture).toHaveAttribute(
      "src",
      (await entry.locator("img").getAttribute("src")) ?? "",
    );
  }
});

function quotes(page: Page) {
  return page.getByTestId("pr-quote-card");
}

for (const where of ["box", "sent"] as const) {
  test(`pull request quotes stand on a card, other quotes in the text: ${where}`, async ({
    page,
  }) => {
    const open = where === "box" ? openBox : openSent;
    await open(page, "prquotes=1&written=1");
    await expect(quotes(page)).toContainText("Can we memoize it?");
    await expect(quotes(page)).toContainText("src/field.tsx:42");

    const text =
      where === "box"
        ? page.locator("[data-composer-editor]")
        : page.locator("[data-chat-find-unit$=':content']");
    const inText = text.locator("blockquote:visible");
    await expect(inText).toHaveText([
      "I moved the sun behind the hill.",
      "The petals now load with the field.",
      "The build is green.",
    ]);
    const card = await boxOf(quotes(page));
    expect(card.y + card.height).toBeLessThanOrEqual((await boxOf(text)).y);
  });
}

test("deleting past the start of the text keeps an attached quote", async ({
  page,
}) => {
  await openBox(page, "prquotes=1&text=ab");
  const editor = page.locator("[data-composer-editor]");
  await editor.click();
  await page.keyboard.press("End");
  for (let press = 0; press < 4; press += 1) {
    await page.keyboard.press("Backspace");
  }
  await expect(quotes(page)).toHaveCount(1);
  await expect(editor.locator("p.is-empty")).toBeVisible();
  for (const chord of ["Control", "Shift", "Alt"]) {
    await page.keyboard.type("cd");
    await page.keyboard.press("Home");
    await page.keyboard.press(`${chord}+Backspace`);
    await expect(editor.locator("p:visible")).toHaveText(["cd"]);
    await page.keyboard.type("b");
    await expect(editor.locator("p:visible")).toHaveText(["bcd"]);
    await page.keyboard.press("Delete");
    await page.keyboard.press("Delete");
    await page.keyboard.press("Backspace");
  }
  expect(
    await editor
      .locator("p.is-empty")
      .evaluate((line) => getComputedStyle(line, "::before").content),
  ).toBe('"Ask anything"');

  await page.keyboard.type("ok");
  await expect(editor.locator("p:visible")).toHaveText(["ok"]);

  await quotes(page).getByRole("button", { name: "Remove quote" }).click();
  await expect(quotes(page)).toHaveCount(0);
  await expect(editor.locator("p:visible")).toHaveText(["ok"]);
});

for (const erase of [false, true]) {
  test(`replacing everything takes quotes with it, and undo brings them back: ${erase ? "erased" : "typed over"}`, async ({
    page,
  }) => {
    await openBox(page, "prquotes=2&terminal=1");
    const editor = page.locator("[data-composer-editor]");
    const blocks = editor.locator(":scope > *");
    const card = page.getByTestId("quote-group-card");
    await expect(card).toBeVisible();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+a");
    if (erase) await page.keyboard.press("Backspace");
    await page.keyboard.type("mine");
    await expect(blocks).toHaveText(["mine"]);
    await expect(card).toHaveCount(0);

    await expect(async () => {
      await page.keyboard.press("ControlOrMeta+z");
      await expect(card).toBeVisible({ timeout: 200 });
    }).toPass();
  });
}

test("closing a picture opened from the list goes back to the list", async ({
  page,
}) => {
  await openBox(page, "images=2&comments=2");
  await group(page).click();
  const list = page.getByRole("group", { name: "Attachments" });
  await list.getByRole("button", { name: /^Open Image#1/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(list).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(page.locator("[data-composer-editor]")).toBeFocused();
});

test("a reply's quote takes a row of its own above the attachments", async ({
  page,
}) => {
  await openBox(page, "reply=1&images=2&comments=2&prquotes=1");
  const reply = await boxOf(page.getByTestId("reply-quote-edit-card"));
  const card = await boxOf(group(page));
  expect(card.y).toBeGreaterThanOrEqual(reply.y + reply.height);
  expect(card.width).toBeGreaterThan(200);
  await expectNoSidewaysOverflow(page);
});

test("every kind of attachment is removed at once and brought back", async ({
  page,
}) => {
  await openBox(page, "images=2&comments=3&pages=1&prquotes=3");
  await page.getByTestId("quote-group-card").click();
  await expect(quotes(page)).toHaveCount(3);
  await quotes(page)
    .nth(1)
    .getByRole("button", { name: "Remove quote" })
    .click();
  await expect(quotes(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(quotes(page)).toHaveCount(3);
  await expect(quotes(page).nth(1)).toContainText("Name this");

  await page.getByRole("button", { name: "Remove all" }).click();
  await expect(page.getByText("No attachments")).toBeVisible();
  await expect(page.locator("[data-composer-editor]")).toHaveText(
    "Fix these, please",
  );

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(
    page.getByText("2 images, 3 comments, 3 quotes", { exact: true }),
  ).toBeVisible();
});

test("a long quote opens in place, and several open from their card once sent", async ({
  page,
}) => {
  await openSent(page, "prquotes=3&long=1");
  await page.getByTestId("quote-group-card").click();
  await expect(quotes(page)).toHaveCount(3);
  const first = quotes(page).first();
  const folded = await boxOf(first);
  await first.getByRole("button", { name: "Show more" }).click();
  expect((await boxOf(first)).height).toBeGreaterThan(folded.height * 2);
});

test("a queued message's attachment is removed from the list and brought back", async ({
  page,
}) => {
  await openBox(page, "prquotes=2&comments=2&pages=1&queued=1");
  await page.getByTestId("quote-group-card").click();
  const list = page.locator("[data-attachment-list]");
  const quotes = list.getByTestId("pr-quote-card");
  await quotes.first().getByRole("button", { name: "Remove quote" }).click();
  await expect(quotes).toHaveCount(1);
  await list.getByRole("button", { name: "Undo" }).click();
  await expect(quotes).toHaveCount(2);
});

const COMMENT_WORDS =
  "The petals should fade out softly at the edge, not stop dead";
const COMMENT_BLOCKS = `<p>${COMMENT_WORDS}</p><p>Checkout redesign</p>`;

for (const { over, query, quotes, comment } of [
  {
    over: "a sent quote and a file",
    query: "prquotes=1&chip=1",
    quotes: 1,
    comment: false,
  },
  {
    over: "2 sent quotes and a file",
    query: "prquotes=2&chip=1",
    quotes: 2,
    comment: false,
  },
  {
    over: "a canvas comment, a sent quote and a file",
    query: "canvas=1&prquotes=1&chip=1",
    quotes: 1,
    comment: true,
  },
  {
    over: "a canvas comment and a file",
    query: "canvas=1&chip=1",
    quotes: 0,
    comment: true,
  },
]) {
  test(`a selection over ${over} copies all of it`, async ({ page }) => {
    await openSent(page, query);
    const html = await page.evaluate(() => {
      const message = document.querySelector("[data-courier-bubble-box]");
      const end = [...(message?.querySelectorAll("p") ?? [])].at(-1);
      if (!message || !end) throw new Error("the sent message did not draw");
      const range = document.createRange();
      range.setStart(message, 0);
      range.setEnd(end, end.childNodes.length);
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const clipboardData = new DataTransfer();
      end.dispatchEvent(
        new ClipboardEvent("copy", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }),
      );
      return clipboardData.getData("text/html");
    });
    expect(html.match(/<blockquote /g) ?? []).toHaveLength(quotes);
    if (quotes > 0) expect(html).toContain("<p>PR acme/garden#482</p>");
    expect(html).toContain("data-composer-mention");
    // The comment's words and place come first, and nothing that only its
    // card says: the counts and the names of its controls.
    if (comment) {
      expect(html.startsWith(COMMENT_BLOCKS)).toBe(true);
      expect(html).not.toMatch(/1 element|Open /);
    }

    await openBox(page, "text=");
    const editor = page.locator("[data-composer-editor]");
    await editor.click();
    await editor.evaluate((element, copied) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/html", copied);
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }),
      );
    }, html);
    // A quote behind a comment's words stays among the lines of the text.
    if (comment) {
      await expect(editor).toContainText(COMMENT_WORDS);
      await expect(
        editor.locator("blockquote", { hasText: "PR acme/garden#482" }),
      ).toHaveCount(quotes);
    } else {
      await expect(
        page.getByTestId(quotes === 1 ? "pr-quote-card" : "quote-group-card"),
      ).toBeVisible();
    }
    await expect(editor.locator("[data-composer-chip]")).toHaveCount(1);
  });
}

const PLACE = "Checkout redesign";
const MESSAGE = "Fix these, please";

/** The point on screen before the letter at `offset` of the sent words `text`. */
function pointIn(page: Page, text: string, offset: number): Promise<Point> {
  return page.getByText(text, { exact: true }).evaluate((element, at) => {
    const node = element.firstChild;
    if (node === null) throw new Error("the words did not draw");
    const range = document.createRange();
    range.setStart(node, at);
    const box = range.getBoundingClientRect();
    return { x: box.x + 0.5, y: box.y + box.height / 2 };
  }, offset);
}

/** Where in a sent canvas comment and its message a gesture goes. */
async function openSentComment(page: Page): Promise<SentCommentPoints> {
  await openSent(page, "canvas=1");
  await page.evaluate(() => document.fonts.ready);
  return {
    firstWord: await pointIn(page, COMMENT_WORDS, 0),
    secondWord: await pointIn(page, COMMENT_WORDS, "The ".length),
    message: await pointIn(page, MESSAGE, "Fix ".length),
    messageEnd: await pointIn(page, MESSAGE, MESSAGE.length),
  };
}

async function drag(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/** Copies with the keys, and reads the clipboard's plain text. */
async function copiedText(page: Page): Promise<string> {
  await page.keyboard.press("ControlOrMeta+c");
  return page.evaluate(() => navigator.clipboard.readText());
}

const FROM_SECOND_WORD = COMMENT_WORDS.slice("The ".length);

test.describe("selecting a sent canvas comment's words", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("a drag from them into the message copies both, and pastes", async ({
    page,
  }) => {
    const at = await openSentComment(page);
    await drag(page, at.secondWord, at.messageEnd);

    expect(await copiedText(page)).toBe(
      `${FROM_SECOND_WORD}\n${PLACE}\n${MESSAGE}`,
    );
    const html = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      return (await item.getType("text/html")).text();
    });
    expect(html).not.toContain("<button");

    await openBox(page, "text=");
    const editor = page.locator("[data-composer-editor]");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(editor).toContainText(FROM_SECOND_WORD);
    await expect(editor).toContainText(MESSAGE);
  });

  for (const { gesture, select, copies } of [
    {
      gesture: "a drag from the message back into them",
      select: (page: Page, at: SentCommentPoints) =>
        drag(page, at.messageEnd, at.secondWord),
      copies: `${FROM_SECOND_WORD}\n${PLACE}\n${MESSAGE}`,
    },
    {
      gesture: "a double click",
      select: (page: Page, at: SentCommentPoints) =>
        page.mouse.dblclick(at.secondWord.x + 5, at.secondWord.y),
      copies: "petals",
    },
    {
      gesture: "a triple click",
      select: (page: Page, at: SentCommentPoints) =>
        page.mouse.click(at.secondWord.x, at.secondWord.y, { clickCount: 3 }),
      copies: `${COMMENT_WORDS}\n`,
    },
    {
      gesture: "a click in the message, then Shift+click",
      select: async (page: Page, at: SentCommentPoints) => {
        await page.mouse.click(at.message.x, at.message.y);
        await page.keyboard.down("Shift");
        await page.mouse.click(at.secondWord.x, at.secondWord.y);
        await page.keyboard.up("Shift");
      },
      copies: `${FROM_SECOND_WORD}\n${PLACE}\nFix `,
    },
    {
      gesture: "a drag from the card's edge above them",
      select: (page: Page, at: SentCommentPoints) =>
        drag(
          page,
          { x: at.firstWord.x + 20, y: at.firstWord.y - 15 },
          at.messageEnd,
        ),
      copies: `${COMMENT_WORDS}\n${PLACE}\n${MESSAGE}`,
    },
  ]) {
    test(`${gesture} copies what it selects`, async ({ page }) => {
      await select(page, await openSentComment(page));

      expect(await copiedText(page)).toBe(copies);
    });
  }
});

test.describe("on a touch screen", () => {
  test.use({
    viewport: PHONE,
    hasTouch: true,
    isMobile: true,
    permissions: ["clipboard-read", "clipboard-write"],
  });

  test("a whole sent message with a comment and a file copies the comment's words", async ({
    page,
  }) => {
    await openSent(page, "canvas=1&chip=1");
    // As the selection handles leave it.
    await page.evaluate(() => {
      const message = document.querySelector("[data-courier-bubble-box]");
      const end = [...(message?.querySelectorAll("p") ?? [])].at(-1);
      if (!message || !end) throw new Error("the sent message did not draw");
      const range = document.createRange();
      range.setStart(message, 0);
      range.setEnd(end, end.childNodes.length);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
    });

    expect(await copiedText(page)).toBe(
      `${COMMENT_WORDS}\n${PLACE}\n${MESSAGE}@src/petal.tsx`,
    );
  });
});

for (const where of ["box", "sent"] as const) {
  test(`a card is as wide as its words, not the room: ${where}`, async ({
    page,
  }) => {
    await (where === "box" ? openBox : openSent)(
      page,
      "images=1&comments=2&pages=1&words=none",
    );
    const card = await boxOf(group(page));
    const title = await boxOf(group(page).getByText("2 marked places on"));
    expect(card.width).toBeLessThan(400);
    expect(title.x + title.width).toBeLessThanOrEqual(card.x + card.width);
  });
}

test("a selection from the middle of a sent group of quotes copies its words", async ({
  page,
}) => {
  await openSent(page, "prquotes=2&chip=1");
  const html = await page.evaluate(() => {
    const message = document.querySelector("[data-user-message-display]");
    const card = message?.querySelector("[data-copied-pr-quotes]");
    const title = [...(card?.querySelectorAll("span") ?? [])].find(
      (span) => span.firstChild instanceof Text,
    )?.firstChild;
    const end = [...(message?.querySelectorAll("p") ?? [])].at(-1);
    if (!card || !title || !end) throw new Error("the message did not draw");
    const range = document.createRange();
    range.setStart(title, "2 ".length);
    range.setEnd(end, end.childNodes.length);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const clipboardData = new DataTransfer();
    card.dispatchEvent(
      new ClipboardEvent("copy", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
    return clipboardData.getData("text/html");
  });
  expect(html).toContain("<p>quotes from acme/garden#482</p>");
  expect(html).not.toContain("<blockquote");
  expect(html).toContain("data-composer-mention");
});
