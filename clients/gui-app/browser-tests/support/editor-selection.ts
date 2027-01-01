import { expect, type Locator } from "@playwright/test";
import type { TiptapEditorHTMLElement } from "@tiptap/core";

/**
 * Waits until the editor in `box` itself has `selected`, behind the text
 * `before`. The browser moves the caret at the key and tells the editor
 * afterwards. No person leaves in between, a test does.
 */
export async function expectEditorSelection(
  box: Locator,
  before: string,
  selected: string,
): Promise<void> {
  await expect
    .poll(() =>
      box.evaluate((element: TiptapEditorHTMLElement) => {
        const state = element.editor?.state;
        if (state === undefined) return null;
        const { from, to } = state.selection;
        return {
          before: state.doc.textBetween(0, from),
          selected: state.doc.textBetween(from, to),
        };
      }),
    )
    .toEqual({ before, selected });
}
