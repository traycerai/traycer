import { Extension } from "@tiptap/core";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Selection,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { COMPOSER_CHIP_SELECTOR } from "@/lib/composer/composer-chip-selection";

/**
 * A chip in the prompt box behaves like one character under the pointer: a
 * click puts the caret on the side that was clicked, Shift+click extends the
 * selection through the chip, a double-click selects the chip and a
 * triple-click selects its line, as a triple-click on text does.
 *
 * ProseMirror never sees these presses on its own: Tiptap's node view stops a
 * press on a node that cannot be selected by itself, which every chip is, so
 * that an arrow key passes it in one press. The editor's element is therefore
 * listened to directly, in the capture phase, ahead of the node view.
 */
export const ChipPointerExtension = Extension.create({
  name: "composerChipPointer",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("composerChipPointer"),
        view: (view) => {
          const onMouseDown = (event: MouseEvent) => pressChip(view, event);
          view.dom.addEventListener("mousedown", onMouseDown, true);
          return {
            destroy: () =>
              view.dom.removeEventListener("mousedown", onMouseDown, true),
          };
        },
      }),
    ];
  },
});

function pressChip(view: EditorView, event: MouseEvent): void {
  if (event.button !== 0 || !view.editable) return;
  if (!(event.target instanceof Element)) return;
  // A control inside a chip (the file chip's remove button) keeps its own press.
  if (event.target.closest("button") !== null) return;
  const chip = event.target.closest(COMPOSER_CHIP_SELECTOR);
  if (chip === null || !view.dom.contains(chip)) return;
  const from = view.posAtDOM(chip, 0);
  const node = view.state.doc.nodeAt(from);
  if (node === null || !node.isInline || !node.isAtom) return;
  if (view.nodeDOM(from)?.contains(chip) !== true) return;
  const to = from + node.nodeSize;
  const rect = chip.getBoundingClientRect();
  const clickedSide = event.clientX < rect.left + rect.width / 2 ? from : to;
  event.preventDefault();
  view.dispatch(
    view.state.tr.setSelection(
      chipPressSelection(view.state, event, { from, to, clickedSide }),
    ),
  );
  view.focus();
}

function chipPressSelection(
  state: EditorState,
  event: MouseEvent,
  chip: {
    readonly from: number;
    readonly to: number;
    readonly clickedSide: number;
  },
): Selection {
  const { doc, selection } = state;
  if (event.detail >= 3) {
    const $chip = doc.resolve(chip.from);
    return TextSelection.create(doc, $chip.start(), $chip.end());
  }
  if (event.detail === 2) return TextSelection.create(doc, chip.from, chip.to);
  if (event.shiftKey) {
    const head = selection.anchor <= chip.from ? chip.to : chip.from;
    // `between` keeps an anchor that sits outside any text block (Select All
    // leaves it at the document's start) from making a selection that typing
    // would unwrap a list with.
    return TextSelection.between(selection.$anchor, doc.resolve(head));
  }
  return TextSelection.create(doc, chip.clickedSide);
}
