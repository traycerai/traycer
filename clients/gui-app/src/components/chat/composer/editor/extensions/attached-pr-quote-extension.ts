import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  AllSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { attachedPrQuote } from "@/lib/composer/attached-pr-quotes";
import { isJsonContent } from "@/lib/editor/prosemirror-json";

/** The quotes the document starts with that stand on cards above the text. */
export function attachedPrQuoteNodes(
  doc: ProseMirrorNode,
): ReadonlyArray<ProseMirrorNode> {
  const quotes: ProseMirrorNode[] = [];
  for (let index = 0; index < doc.childCount; index += 1) {
    const node = doc.child(index);
    if (node.type.name !== "blockquote") break;
    const json: unknown = node.toJSON();
    if (!isJsonContent(json, 0) || attachedPrQuote(json) === null) break;
    quotes.push(node);
  }
  return quotes;
}

function textStart(doc: ProseMirrorNode): number {
  return attachedPrQuoteNodes(doc).reduce(
    (size, quote) => size + quote.nodeSize,
    0,
  );
}

/**
 * Whether a step changes a hidden quote from within, which joins the first
 * line of the text into it. Quotes are put in and taken off whole.
 */
function editsAttachedQuote(tr: Transaction): boolean {
  return tr.steps.some((step, index) => {
    const before = tr.docs[index];
    const start = textStart(before);
    if (start === 0) return false;
    let edits = false;
    step.getMap().forEach((from) => {
      edits ||= from < start && before.resolve(from).depth > 0;
    });
    return edits;
  });
}

/** The selection without the hidden quotes, where typing would not be seen. */
function selectionInText(
  selection: Selection,
  doc: ProseMirrorNode,
  start: number,
): Selection {
  const first = Selection.near(doc.resolve(start), 1);
  const inText = (position: number) =>
    doc.resolve(Math.max(position, first.from));
  return TextSelection.between(
    inText(selection.anchor),
    inText(selection.head),
  );
}

/**
 * Hides attached pull request quotes from the text: `AttachmentStrip` draws
 * them. They stay in the document, so positions in it are those of the draft,
 * and what is typed or deleted in the text leaves them be.
 */
export const AttachedPrQuoteExtension = Extension.create({
  name: "attachedPrQuote",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("attachedPrQuote"),
        filterTransaction: (tr) =>
          !tr.docChanged || isHistoryTransaction(tr) || !editsAttachedQuote(tr),
        appendTransaction: (_transactions, _before, { doc, selection, tr }) => {
          // With all of it selected, what is attached goes with the text.
          if (selection instanceof AllSelection) return null;
          const start = textStart(doc);
          if (start === 0) return null;
          const needsLine = start === doc.content.size;
          if (!needsLine && selection.from > start) return null;
          if (needsLine)
            tr.insert(start, doc.type.schema.nodes.paragraph.create());
          const next = selectionInText(selection, tr.doc, start);
          return needsLine || !next.eq(selection)
            ? tr.setSelection(next)
            : null;
        },
        props: {
          handleDOMEvents: {
            // The browser would delete in the page first and lose the caret
            // when the text is put back.
            beforeinput: ({ state }, event) => {
              if (!/^delete.*Backward$/.test(event.inputType)) return false;
              const { doc, selection } = state;
              const start = textStart(doc);
              const atStart =
                start > 0 &&
                selection.empty &&
                selection.from <= Selection.near(doc.resolve(start), 1).from;
              if (atStart) event.preventDefault();
              return atStart;
            },
          },
          decorations: ({ doc }) => {
            let from = 0;
            const hidden = attachedPrQuoteNodes(doc).map((node) => {
              const to = from + node.nodeSize;
              const decoration = Decoration.node(from, to, {
                "data-composer-attached-quote": "",
              });
              from = to;
              return decoration;
            });
            return DecorationSet.create(doc, hidden);
          },
        },
      }),
    ];
  },
});
