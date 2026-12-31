import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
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

/**
 * Hides attached pull request quotes from the text: `AttachmentStrip` draws
 * them. They stay in the document, so positions in it are those of the draft.
 */
export const AttachedPrQuoteExtension = Extension.create({
  name: "attachedPrQuote",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("attachedPrQuote"),
        props: {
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
