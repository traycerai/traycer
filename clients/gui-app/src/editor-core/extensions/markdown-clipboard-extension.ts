import { Extension } from "@tiptap/core";
import { isAllowedUri } from "@tiptap/extension-link";
import { DOMSerializer, type Fragment, type Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";

import {
  allowedClipboardLink,
  artifactImageClipboard,
} from "./artifact-image-clipboard";
import { sliceToDocJson } from "@/lib/editor/prosemirror-json";

/**
 * Makes Cmd+C / Cmd+X from an artifact editor copy Markdown instead of
 * ProseMirror's default `textContent` - which drops `#`, `-`, `1.`, fences and
 * double-spaces every block.
 *
 * The copied slice is wrapped into a doc and run through the same
 * `@tiptap/markdown` manager that backs `editor.getMarkdown()`, so headings,
 * lists, task lists, tables and mermaid / wireframe fences all serialize through
 * their registered renderers. Contributed as a ProseMirror plugin prop (read by
 * `view.someProp`) so the behavior travels with the extension bundle.
 *
 * Must be registered alongside the `Markdown` extension, whose storage owns the
 * manager.
 */
export const MarkdownClipboard = Extension.create<{ epicId: string | null }>({
  name: "markdownClipboard",
  addOptions() {
    return { epicId: null };
  },
  addProseMirrorPlugins() {
    const { editor } = this;
    const { nodes, marks } = DOMSerializer.fromSchema(editor.schema);
    const { image, clipboardParser } = artifactImageClipboard(
      editor.schema,
      this.options.epicId,
    );
    return [
      new Plugin({
        key: new PluginKey("markdownClipboard"),
        props: {
          clipboardParser,
          // The live page withholds href to control navigation. Other editors
          // need a standard anchor in the detached HTML of the copied slice.
          clipboardSerializer: new DOMSerializer(
            { ...nodes, image },
            {
              ...marks,
              link({ attrs }) {
                const href =
                  typeof attrs.href === "string" ? attrs.href.trim() : "";
                if (
                  !href ||
                  !allowedClipboardLink(href) ||
                  !isAllowedUri(href)
                ) {
                  return ["span", 0];
                }
                return ["a", { ...attrs, href }, 0];
              },
            },
          ),
          clipboardTextSerializer: (slice) => {
            const codeText = selectedCodeText(slice);
            if (codeText !== null) return codeText;
            const doc = sliceToDocJson(slice);
            if (doc === null) {
              return slice.content.textBetween(0, slice.content.size, "\n");
            }
            return editor.storage.markdown.manager.serialize(doc);
          },
        },
      }),
    ];
  },
});

function selectedCodeText(slice: Slice): string | null {
  let content: Fragment = slice.content;
  let depth = 0;
  while (content.childCount === 1) {
    const onlyChild = content.firstChild;
    if (onlyChild === null) return null;
    if (onlyChild.type.name === "codeBlock") {
      const codeBlockIsOpen = depth < slice.openStart && depth < slice.openEnd;
      return codeBlockIsOpen ? onlyChild.textContent : null;
    }
    content = onlyChild.content;
    depth += 1;
  }
  return null;
}
