import { isChangeOrigin } from "@tiptap/extension-collaboration";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  Plugin,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";

function richBlock(block: PMNode): PMNode | null {
  if (block.type.name !== "codeBlock" || block.content.size === 0) return null;
  const { nodes } = block.type.schema;
  switch (block.attrs.language) {
    case "mermaid":
      return nodes.mermaidBlock.create({ code: block.textContent });
    case "wireframe":
      return nodes.uiPreviewBlock.create({
        htmlContent: block.textContent,
        title: "UI Preview",
      });
    default:
      return null;
  }
}

// Convert only blocks inserted in full by the paste, before the collaboration
// binding can share a raw text node with another editor.
function pastedFences(
  transactions: readonly Transaction[],
  state: EditorState,
): Transaction | null {
  const paste = transactions[0];
  if (paste.getMeta("paste") !== true || isChangeOrigin(paste)) return null;
  const step = paste.steps[0];
  if (paste.steps.length !== 1 || !(step instanceof ReplaceStep)) return null;
  const tr = state.tr;
  const end = step.from + step.slice.size;
  paste.doc.nodesBetween(step.from, end, (block, pos) => {
    if (pos < step.from || pos + block.nodeSize > end) return;
    const replacement = richBlock(block);
    if (!replacement) return;
    let current = pos;
    for (const later of transactions.slice(1))
      current = later.mapping.map(current);
    if (state.doc.nodeAt(current) !== block) return;
    const mapped = tr.mapping.map(current);
    tr.replaceWith(mapped, mapped + block.nodeSize, replacement);
  });
  return tr.docChanged ? tr : null;
}

function isVerticalArrow(event: KeyboardEvent): boolean {
  return (
    (event.key === "ArrowDown" || event.key === "ArrowUp") &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey
  );
}

export function fencePromotionPlugin(): Plugin {
  return new Plugin({
    props: {
      // Native vertical navigation skips the hidden source under a preview.
      handleKeyDown(view, event) {
        if (!isVerticalArrow(event) || !view.editable || view.composing)
          return false;
        const { selection, doc } = view.state;
        const { $head } = selection;
        if (!selection.empty || !$head.parent.isTextblock) return false;
        const down = event.key === "ArrowDown";
        const edge = down ? $head.after() : $head.before();
        const boundary = doc.resolve(edge);
        const next = down ? boundary.nodeAfter : boundary.nodeBefore;
        if (
          next?.type.name !== "codeBlock" ||
          (next.attrs.language !== "mermaid" &&
            next.attrs.language !== "wireframe") ||
          !view.endOfTextblock(down ? "down" : "up")
        )
          return false;
        view.dispatch(
          view.state.tr
            .setSelection(TextSelection.create(doc, down ? edge + 1 : edge - 1))
            .scrollIntoView(),
        );
        return true;
      },
    },
    appendTransaction: (transactions, _old, state) =>
      pastedFences(transactions, state),
  });
}
