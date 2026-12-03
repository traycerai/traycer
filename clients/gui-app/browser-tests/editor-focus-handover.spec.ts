import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Browser regression: a document's editor that is replaced, or made
// unwritable for a moment, while the person has the focus in it hands the
// focus and the caret to the next writable editor of the document, and the
// next real key goes in at the same place. jsdom does not take the focus away
// from an editor that cannot be written to, nor decide where a key lands, so
// only Chrome can tell.
//
// Drives `src/__tests__/browser/editor-focus-handover.html`: the production
// editor hook inside the production `EditorFocusBoundary`, a text box outside
// the document, and the tile's native scroll restoration hook.

test.use({ viewport: { width: 900, height: 700 }, actionTimeout: 10_000 });

const FIRST = "alpha beta gamma delta";
const UNWRITABLE_MS = 300;
const INERT_MS = 700;

interface FixtureState {
  readonly editorFocused: boolean;
  readonly from: number;
  readonly to: number;
  readonly paragraphs: readonly string[];
  readonly scrollTop: number;
  readonly scrollTopWithoutEditor: number | null;
  readonly editable: boolean;
}

async function load(page: Page, long: boolean): Promise<void> {
  await page.goto(`${fixture("editor-focus-handover")}${long ? "?long" : ""}`);
  await page.waitForFunction((first: string) => {
    try {
      return window.__focusFixture?.state().paragraphs[0] === first;
    } catch {
      return false;
    }
  }, FIRST);
}

function state(page: Page): Promise<FixtureState> {
  return page.evaluate(() => {
    const api = window.__focusFixture;
    if (api === undefined) throw new Error("no fixture");
    return api.state();
  });
}

async function paragraphs(page: Page): Promise<readonly string[]> {
  return (await state(page)).paragraphs;
}

function editorCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__focusFixture?.editors() ?? 0);
}

async function placeAfter(page: Page, text: string): Promise<void> {
  await page.evaluate((after: string) => {
    window.__focusFixture?.placeAfter(after);
  }, text);
  await expect.poll(() => state(page).then((s) => s.editorFocused)).toBe(true);
}

async function suspend(page: Page, suspended: boolean): Promise<void> {
  await page.evaluate((on: boolean) => {
    window.__focusFixture?.suspend(on);
  }, suspended);
}

/** A new editor on a new document: waits until the page has built it. */
async function swap(page: Page, before: readonly string[]): Promise<void> {
  const built = await editorCount(page);
  await page.evaluate((lines: readonly string[]) => {
    window.__focusFixture?.swap(lines);
  }, before);
  await expect.poll(() => editorCount(page)).toBeGreaterThan(built);
  await nextFrames(page, 2);
}

declare global {
  interface Window {
    __focusFixture?: {
      readonly placeAfter: (text: string) => void;
      readonly scrollTo: (top: number) => void;
      readonly setEstablishing: (value: boolean) => void;
      readonly suspend: (suspended: boolean) => void;
      readonly swap: (before: readonly string[]) => void;
      readonly state: () => FixtureState;
      readonly editors: () => number;
    };
  }
}

test("an editor made unwritable and writable again gets the focus back with the caret in place, and the next key goes in there", async ({
  page,
}) => {
  await load(page, false);
  await placeAfter(page, "alpha");
  const before = await state(page);

  await suspend(page, true);
  // Model the time spent unwritable and observe native focus before restoring.
  await page.waitForTimeout(UNWRITABLE_MS);
  const during = await state(page);
  expect(during.editable).toBe(false);
  expect(during.editorFocused, "Chrome takes the focus away").toBe(false);

  await suspend(page, false);
  await expect.poll(async () => (await state(page)).editorFocused).toBe(true);
  const after = await state(page);
  expect(after.editable).toBe(true);
  expect([after.from, after.to]).toEqual([before.from, before.to]);

  await page.keyboard.type("X");
  expect(await paragraphs(page)).toEqual(["alphaX beta gamma delta"]);
});

test("a replaced editor on a new document gets the focus and the caret, and the next key goes in at the same place", async ({
  page,
}) => {
  await load(page, false);
  await placeAfter(page, "alpha");

  await swap(page, []);
  const after = await state(page);
  expect(after.editorFocused, "the new editor has the focus").toBe(true);

  await page.keyboard.type("Q");
  expect(await paragraphs(page)).toEqual(["alphaQ beta gamma delta"]);
});

test("another person's words before the caret in the new document do not move the caret in the text", async ({
  page,
}) => {
  await load(page, false);
  await placeAfter(page, "alpha");

  await swap(page, ["Words the other person wrote first."]);
  expect((await state(page)).editorFocused).toBe(true);

  await page.keyboard.type("Q");
  expect(await paragraphs(page)).toEqual([
    "Words the other person wrote first.",
    "alphaQ beta gamma delta",
  ]);
});

test("a keyboard selection still replaces exactly the selected word after a new document arrives", async ({
  page,
}) => {
  await load(page, false);
  await page.locator(".ProseMirror p").click();
  await page.keyboard.press("End");
  for (let index = 0; index < "delta".length; index += 1)
    await page.keyboard.press("Shift+ArrowLeft");
  const selectedText = () =>
    page.evaluate(() => window.getSelection()?.toString());
  await expect.poll(selectedText).toBe("delta");

  await swap(page, ["Words the other person wrote first."]);
  await expect.poll(selectedText).toBe("delta");
  await page.keyboard.type("X");
  expect(await paragraphs(page)).toEqual([
    "Words the other person wrote first.",
    "alpha beta gamma X",
  ]);
});

test("a key pressed before the replacement and keys pressed after it all land, in order, once", async ({
  page,
}) => {
  await load(page, false);
  await placeAfter(page, "alpha");

  await page.keyboard.press("a");
  await swap(page, []);
  await page.keyboard.press("b");
  await page.keyboard.press("c");
  expect(await paragraphs(page)).toEqual(["alphaabc beta gamma delta"]);
});

test("a text box outside the document keeps the focus and what is typed in it, through both changes", async ({
  page,
}) => {
  await load(page, false);
  await placeAfter(page, "alpha");
  await suspend(page, true);

  const field = page.getByTestId("outside-field");
  await field.click();
  await page.keyboard.type("hi");
  await suspend(page, false);
  await swap(page, []);
  await nextFrames(page, 2);

  expect((await state(page)).editorFocused).toBe(false);
  await expect(field).toBeFocused();
  await page.keyboard.type("!");
  await expect(field).toHaveValue("hi!");
  expect(await paragraphs(page)).toEqual([FIRST]);
});

test("after the canvas enters establishing for 700 ms, the next key lands at the original caret", async ({
  page,
}) => {
  await load(page, false);
  await placeAfter(page, "alpha");
  const canvas = page.getByTestId("canvas");
  await page.evaluate(() => window.__focusFixture?.setEstablishing(true));
  await expect(canvas).toHaveAttribute("inert", "");
  // This is the length of the interruption, independent of the focus assertion.
  await page.waitForTimeout(INERT_MS);
  expect(
    (await state(page)).editorFocused,
    "Chrome blurs the inert editor",
  ).toBe(false);
  await page.evaluate(() => window.__focusFixture?.setEstablishing(false));
  await expect(canvas).not.toHaveAttribute("inert", "");

  await expect.poll(async () => (await state(page)).editorFocused).toBe(true);
  await page.keyboard.type("X");
  expect(await paragraphs(page)).toEqual(["alphaX beta gamma delta"]);
});

test("the scroll place of a long document stays through a replacement, with the caret in view", async ({
  page,
}) => {
  await load(page, true);
  await placeAfter(page, "Paragraph 30 of");
  await page.evaluate(() => {
    const api = window.__focusFixture;
    if (api === undefined) throw new Error("no fixture");
    api.scrollTo(api.state().scrollTop + 1);
  });
  await nextFrames(page, 2);
  const before = (await state(page)).scrollTop;
  expect(before, "scrolled to the middle").toBeGreaterThan(200);

  const originalScroller = await page.getByTestId("scroller").elementHandle();
  await swap(page, []);
  expect(
    await originalScroller.evaluate((element) => element.isConnected),
  ).toBe(true);
  const after = await state(page);
  expect(after.editorFocused).toBe(true);
  expect(
    after.scrollTop,
    `scrollTop in the editor-null commit: ${String(after.scrollTopWithoutEditor)}`,
  ).toBe(before);
});

test("the scroll place of a long document stays through a replacement, with the caret out of view", async ({
  page,
}) => {
  await load(page, true);
  await placeAfter(page, "Paragraph 30 of");
  await page.evaluate(() => window.__focusFixture?.scrollTo(0));
  await nextFrames(page, 2);
  const before = (await state(page)).scrollTop;
  expect(before).toBe(0);

  await swap(page, []);
  const after = await state(page);
  expect(after.editorFocused, "the new editor has the focus").toBe(true);
  expect(after.scrollTop).toBe(before);
});
