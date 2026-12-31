import { expect, type Locator, type Page } from "@playwright/test";
import type { TiptapEditorHTMLElement } from "@tiptap/core";

/**
 * Types into the comment box just opened, leaving the caret before the last
 * letter.
 */
export async function typeAndStepBack(
  page: Page,
  field: Locator,
): Promise<void> {
  await expect(field).toBeFocused();
  // The editor's focus on mount moves the caret to the end. The field can have
  // the focus before that: a box opened by a pick is also given it by the app.
  await expect
    .poll(() =>
      field.evaluate(
        (box: TiptapEditorHTMLElement) => box.editor?.isInitialized,
      ),
    )
    .toBe(true);
  await page.keyboard.type("clk");
  await expect(field).toHaveText("clk");
  // The editor places the caret, before the "k", as an arrow key can be undone:
  // a timer it starts 20ms after the focus puts its caret back over one it has
  // not heard of yet, and the page shows nothing once that timer has run.
  await field.evaluate((box: TiptapEditorHTMLElement) =>
    box.editor?.commands.setTextSelection(3),
  );
  await page.keyboard.type("i");
  await expect(field).toHaveText("clik");
}

/** The letter typed now goes where `typeAndStepBack` left the caret. */
export async function expectTypingAtCaret(
  page: Page,
  field: Locator,
): Promise<void> {
  await expect(field).toBeFocused();
  await page.keyboard.type("c");
  await expect(field).toHaveText("click");
}
