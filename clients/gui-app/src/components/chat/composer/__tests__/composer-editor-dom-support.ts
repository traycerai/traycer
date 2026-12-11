/**
 * Driving a composer's Tiptap editor in jsdom. Tiptap leaves the live editor
 * on its DOM node, which is how a test reaches the real one. Text goes in
 * through ProseMirror transactions and keys go through the real keymap as DOM
 * key events.
 */
import { act, fireEvent } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";

/** The editable element inside a composer's wrapper. */
export function editableIn(wrapper: HTMLElement): HTMLElement {
  const input = wrapper.querySelector<HTMLElement>("[data-composer-editor]");
  if (input === null) throw new Error("the composer has no editor");
  return input;
}

export function editorOf(input: HTMLElement): Editor {
  if ("editor" in input && input.editor instanceof Editor) return input.editor;
  throw new Error("the element carries no Tiptap editor");
}

/** Puts `text` after what the editor holds, as typing does. */
function insertText(input: HTMLElement, text: string): void {
  const editor = editorOf(input);
  act(() => {
    const { state, view } = editor;
    view.dispatch(
      state.tr.setSelection(Selection.atEnd(state.doc)).insertText(text),
    );
  });
}

/**
 * A sequence as `userEvent.keyboard` writes one: plain text is typed, `{Key}`
 * is a key press, and `{Shift>}` holds Shift until `{/Shift}`.
 */
export function typeInto(input: HTMLElement, sequence: string): void {
  let shiftKey = false;
  for (const part of sequence.split(/(\{[A-Za-z/>]+\})/)) {
    if (part.length === 0) continue;
    if (part === "{Shift>}") shiftKey = true;
    else if (part === "{/Shift}") shiftKey = false;
    else {
      const key = /^\{([A-Za-z]+)\}$/.exec(part)?.[1];
      if (key === undefined) insertText(input, part);
      else fireEvent.keyDown(input, { key, shiftKey });
    }
  }
}
