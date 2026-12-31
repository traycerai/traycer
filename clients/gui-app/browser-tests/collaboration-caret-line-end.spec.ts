import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Real-browser regression for `pb2`: when a peer's collaboration caret sits at
// column 0 of a line (`side: 10`), pressing `End`, `Shift+End`, or running
// `Selection.modify("extend", "forward", "lineboundary")` must advance to the
// end of the line instead of stalling at column 0 before the caret widget, and
// must keep U+2060 word joiners out of the DOM selection text.

interface SelectionSnapshot {
  readonly from: number;
  readonly to: number;
  readonly headBlock: number;
  readonly headOffset: number;
  readonly anchorOffset: number;
  readonly domSelectionText: string;
}

declare global {
  interface Window {
    __collabCaretLineEndFixture?: {
      setPeerCursor: (
        peerIndex: number,
        blockIndex: number,
        offset: number | null,
      ) => void;
      rebind: () => void;
      selection: () => SelectionSnapshot;
      paragraphText: (blockIndex: number) => string;
      extendToLineEnd: () => {
        readonly text: string;
        readonly collapsed: boolean;
      };
    };
  }
}

const LINE_ONE = "mitte zwei one";

async function setPeer(
  page: Page,
  peerIndex: number,
  blockIndex: number,
  offset: number | null,
): Promise<void> {
  await page.evaluate(
    ([index, block, col]) => {
      window.__collabCaretLineEndFixture?.setPeerCursor(index, block, col);
    },
    [peerIndex, blockIndex, offset] as const,
  );
}

async function readSelection(page: Page): Promise<SelectionSnapshot> {
  return page.evaluate(() => {
    const api = window.__collabCaretLineEndFixture;
    if (api === undefined) throw new Error("Missing fixture");
    return api.selection();
  });
}

test("End, Shift+End, and line-boundary selection work when peer carets sit at column 0", async ({
  page,
}) => {
  await page.goto(fixture("collaboration-caret-line-end"));
  await page.waitForFunction(
    () => window.__collabCaretLineEndFixture !== undefined,
  );

  const editor = page.locator("#editor-host .ProseMirror");
  const paragraphs = editor.locator("p");
  const target = paragraphs.nth(1);
  const carets = target.locator(".collaboration-carets__caret");

  // ProseMirror reconciles selection after first focus. Give the editor focus
  // before the peer arrives so that reconciliation cannot undo End.
  await editor.focus();

  // 1. Single peer caret at column 0: click start -> End reaches line end.
  await setPeer(page, 0, 1, 0);
  await expect(carets).toHaveCount(1);
  await target.click({ position: { x: 5, y: 8 } });
  await expect
    .poll(() => readSelection(page))
    .toMatchObject({ headBlock: 1, headOffset: 0 });
  await page.keyboard.press("End");
  await expect
    .poll(() => readSelection(page))
    .toMatchObject({ headBlock: 1, headOffset: LINE_ONE.length });

  // 2. Click middle -> Home -> End, and Home -> Shift+End (no U+2060 in selection).
  await target.click({ position: { x: 60, y: 8 } });
  await page.keyboard.press("Home");
  await expect.poll(async () => (await readSelection(page)).headOffset).toBe(0);
  await page.keyboard.press("End");
  await expect
    .poll(async () => (await readSelection(page)).headOffset)
    .toBe(LINE_ONE.length);

  await page.keyboard.press("Home");
  await expect.poll(async () => (await readSelection(page)).headOffset).toBe(0);
  await page.keyboard.press("Shift+End");
  await expect
    .poll(async () => readSelection(page))
    .toMatchObject({
      anchorOffset: 0,
      headOffset: LINE_ONE.length,
      domSelectionText: LINE_ONE,
    });

  // 3. Selection.modify (used by Cmd+Fn+Delete / line-end shortcuts) extends across col 0 caret.
  await page.keyboard.press("Home");
  await expect.poll(async () => (await readSelection(page)).headOffset).toBe(0);
  const modified = await page.evaluate(() => {
    const api = window.__collabCaretLineEndFixture;
    if (api === undefined) throw new Error("Missing fixture");
    return api.extendToLineEnd();
  });
  expect(modified).toEqual({ text: LINE_ONE, collapsed: false });

  // 4. Two peers stacked at column 0: End and Shift+End still reach line end cleanly.
  await setPeer(page, 1, 1, 0);
  await expect(carets).toHaveCount(2);
  await target.click({ position: { x: 5, y: 8 } });
  await page.keyboard.press("End");
  await expect
    .poll(async () => (await readSelection(page)).headOffset)
    .toBe(LINE_ONE.length);

  // 5. Wrapped paragraph with peer at column 0: capture the first visual line's
  // exact End offset without a peer, then verify adding the peer preserves it.
  await setPeer(page, 1, 1, null);
  await setPeer(page, 0, 1, null);
  const wrapped = paragraphs.nth(2);
  await expect(wrapped.locator(".collaboration-carets__caret")).toHaveCount(0);
  await wrapped.click({ position: { x: 5, y: 8 } });
  await expect.poll(async () => (await readSelection(page)).headOffset).toBe(0);
  await page.keyboard.press("End");
  await expect
    .poll(async () => (await readSelection(page)).headOffset)
    .toBeGreaterThan(0);
  const wrappedLineEnd = (await readSelection(page)).headOffset;
  const wrappedFullLength = await page.evaluate(
    () => window.__collabCaretLineEndFixture?.paragraphText(2).length ?? 0,
  );
  expect(wrappedLineEnd).toBeLessThan(wrappedFullLength);

  await setPeer(page, 0, 2, 0);
  await expect(wrapped.locator(".collaboration-carets__caret")).toHaveCount(1);
  await wrapped.click({ position: { x: 5, y: 8 } });
  await expect.poll(async () => (await readSelection(page)).headOffset).toBe(0);
  await page.keyboard.press("End");
  await expect
    .poll(async () => (await readSelection(page)).headOffset)
    .toBe(wrappedLineEnd);

  // 6. Crossing a mid-line peer caret with ArrowRight / ArrowLeft takes one step per key.
  await setPeer(page, 0, 1, 5);
  await expect(carets).toHaveCount(1);
  await target.click({ position: { x: 5, y: 8 } });
  await page.keyboard.press("Home");
  await expect.poll(async () => (await readSelection(page)).headOffset).toBe(0);
  for (let step = 1; step <= 7; step += 1) {
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(async () => (await readSelection(page)).headOffset)
      .toBe(step);
  }
  for (let step = 6; step >= 0; step -= 1) {
    await page.keyboard.press("ArrowLeft");
    await expect
      .poll(async () => (await readSelection(page)).headOffset)
      .toBe(step);
  }

  // 7. After a guarded collaboration rebind, a peer caret at column 0 still allows End.
  await page.evaluate(() => window.__collabCaretLineEndFixture?.rebind());
  await nextFrames(page, 2);
  await setPeer(page, 0, 1, 0);
  await expect(carets).toHaveCount(1);
  await target.click({ position: { x: 5, y: 8 } });
  await expect.poll(async () => (await readSelection(page)).headOffset).toBe(0);
  await page.keyboard.press("End");
  await expect
    .poll(async () => (await readSelection(page)).headOffset)
    .toBe(LINE_ONE.length);

  // 8. Peer caret at the end of the first word: Ctrl+Delete (Option+Delete on
  // macOS) from column 0 must remove only that word, not the next one too.
  await setPeer(page, 0, 1, 5);
  await expect(carets).toHaveCount(1);
  await target.click({ position: { x: 5, y: 8 } });
  await page.keyboard.press("Home");
  await expect.poll(async () => (await readSelection(page)).headOffset).toBe(0);
  const deleteWordShortcut =
    process.platform === "darwin" ? "Alt+Delete" : "Control+Delete";
  await page.keyboard.press(deleteWordShortcut);
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__collabCaretLineEndFixture?.paragraphText(1) ?? "",
      ),
    )
    .toBe(" zwei one");
});
