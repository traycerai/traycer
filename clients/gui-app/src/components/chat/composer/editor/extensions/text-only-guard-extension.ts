import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";

import type { ComposerPickerStore } from "../../picker/composer-picker-store";

/** What a box that takes text only may hold: lines of unmarked text. */
const PLAIN_NODE_TYPES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "text",
  "hardBreak",
]);

/**
 * While the box takes text only (`ComposerPickerStore.textOnly`), what is
 * typed goes in as typed, ahead of every input rule, and no change of any
 * kind may leave the document holding more than lines of unmarked text: an
 * input rule, an autolink, a mark's shortcut or a node's command is refused
 * whole. So whatever the person types is what Enter queues.
 */
export function createTextOnlyGuardExtension(args: {
  readonly pickerStore: ComposerPickerStore;
}) {
  const textOnly = (): boolean => args.pickerStore.getState().textOnly;
  return Extension.create({
    name: "composerTextOnlyGuard",
    // Ahead of every extension's input rules, which also read typed text.
    priority: 10_000,
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("composerTextOnlyGuard"),
          props: {
            handleTextInput(view, from, to, text) {
              if (!textOnly()) return false;
              view.dispatch(view.state.tr.insertText(text, from, to));
              return true;
            },
          },
          filterTransaction: (tr) => !textOnly() || keepsTextOnly(tr),
        }),
      ];
    },
  });
}

function keepsTextOnly(tr: Transaction): boolean {
  if (tr.storedMarksSet && (tr.storedMarks ?? []).length > 0) return false;
  return !tr.docChanged || isPlainDoc(tr.doc);
}

function isPlainDoc(doc: ProseMirrorNode): boolean {
  let plain = true;
  doc.descendants((node) => {
    if (node.marks.length > 0 || !PLAIN_NODE_TYPES.has(node.type.name))
      plain = false;
    return plain;
  });
  return plain;
}
