import {
  applyComposerAttachmentResult,
  authorComposerCommand,
} from "@/lib/composer/composer-authored-edit";
import { mergeAttributes, type Editor } from "@tiptap/core";
import Mention from "@tiptap/extension-mention";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { PluginKey } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";

import {
  mentionAttrsFromAttachment,
  mentionPlainTextFromAttrs,
} from "@/lib/composer/tiptap-json-content";
import type {
  BrowserTabMentionEntry,
  MentionAttachment,
} from "@/lib/composer/types";
import { composerDraftGeneration } from "@/lib/composer/composer-draft-generation";
import { COMPOSER_CHIP_HTML_MARKERS } from "@/lib/composer/composer-chip-html";
import {
  browserTabPreviewText,
  fetchBrowserTabPreviewImage,
} from "@/lib/composer/mentions/browser-tab-preview";

import { MentionNodeView } from "../nodes/mention-node-view";
import { createComposerSuggestionRender } from "../../picker/suggestion-render";
import type {
  ComposerPickerItem,
  ComposerPickerStore,
} from "../../picker/composer-picker-store";
import { dataAttributeMap, MENTION_ATTRIBUTE_NAMES } from "./attribute-helpers";

export interface MentionExtensionDeps {
  readonly pickerStore: ComposerPickerStore;
}

/**
 * Stable key for the `@` mention suggestion plugin. Exported (and pinned via the
 * suggestion config below, overriding extension-mention's auto-generated key) so
 * code outside the editor can imperatively exit an open suggestion by
 * dispatching `setMeta(mentionSuggestionPluginKey, { exit: true })` - see the
 * editor's `dismissActiveSuggestion` handle.
 */
export const mentionSuggestionPluginKey = new PluginKey(
  "composer-mention-suggestion",
);

export function createMentionExtension(deps: MentionExtensionDeps) {
  const ChatMention = Mention.extend({
    name: "mention",
    inline: true,
    group: "inline",
    atom: true,
    // Not selectable on its own, like every chip: an arrow key passes it in one
    // press and a click puts the caret beside it (`ChipPointerExtension`),
    // where a mention selected by itself is replaced by the next key typed.
    selectable: false,
    draggable: false,

    addAttributes() {
      const parentAttributes = this.parent?.() ?? {};
      return {
        ...parentAttributes,
        ...dataAttributeMap(MENTION_ATTRIBUTE_NAMES),
      };
    },

    parseHTML() {
      return [{ tag: `span[${COMPOSER_CHIP_HTML_MARKERS.mention}]` }];
    },

    renderText({ node }) {
      return mentionPlainTextFromAttrs(node.attrs);
    },

    renderHTML({ node, HTMLAttributes }) {
      return [
        "span",
        mergeAttributes(HTMLAttributes, {
          [COMPOSER_CHIP_HTML_MARKERS.mention]: "",
        }),
        mentionPlainTextFromAttrs(node.attrs),
      ];
    },

    addNodeView() {
      return ReactNodeViewRenderer(MentionNodeView);
    },
  }).configure({
    deleteTriggerWithBackspace: true,
    HTMLAttributes: { [COMPOSER_CHIP_HTML_MARKERS.mention]: "" },
    suggestion: {
      pluginKey: mentionSuggestionPluginKey,
      char: "@",
      allow: () => !deps.pickerStore.getState().textOnly,
      allowSpaces: true,
      // Word-boundary trigger only: `@` opens the menu at the start of a
      // block or after a space, never mid-word - typing an email
      // (`user@host.com`) must not pop the menu at `@host`. (`null` here
      // means "trigger anywhere".)
      allowedPrefixes: [" "],
      decorationTag: "span",
      decorationClass: "",
      items: () => [],
      render: createComposerSuggestionRender({
        pickerStore: deps.pickerStore,
        kind: "mention",
        slashTrigger: null,
        slashScopeForProps: null,
        suggestionPluginKey: mentionSuggestionPluginKey,
      }),
      command: ({ editor, range, props }) => {
        const item = props as ComposerPickerItem;
        if (item.kind !== "mention") return;
        const action = item.entry.action;
        if (action.kind === "back") {
          deps.pickerStore.getState().setStep({ kind: "root" });
          return;
        }
        if (action.kind === "run") {
          action.run();
          return;
        }
        if (action.kind === "navigate") {
          deps.pickerStore.getState().setStep(action.step);
          if (action.clearQuery === true && range.to > range.from + 1) {
            authorComposerCommand(editor, () =>
              editor
                .chain()
                .focus()
                .deleteRange({ from: range.from + 1, to: range.to })
                .run(),
            );
          }
          return;
        }
        if (action.kind === "attach-tab-preview") {
          commitBrowserTabPreviewInsertion(editor, range, action.entry);
          return;
        }
        commitMentionInsertion(
          editor,
          range,
          action.kind === "mention-user"
            ? { contextType: "user", id: action.userId, label: action.label }
            : mentionAttrsFromAttachment(action.mention),
        );
      },
    },
  });

  return ChatMention;
}

/**
 * A cross-host tab commits its text line synchronously - the pick must feel
 * immediate, and the line is the part that always exists - then appends the
 * screenshot when the owning host answers. A capture that fails or is refused
 * (a dormant tab is never woken for a preview) simply appends nothing.
 */
export function commitBrowserTabPreviewInsertion(
  editor: Editor,
  range: { from: number; to: number },
  entry: BrowserTabMentionEntry,
): void {
  const overrideSpace =
    editor.state.doc.textBetween(range.to, range.to + 1) === " ";
  authorComposerCommand(editor, () =>
    editor
      .chain()
      .focus()
      .insertContentAt(
        { from: range.from, to: overrideSpace ? range.to + 1 : range.to },
        [{ type: "text", text: `${browserTabPreviewText(entry)} ` }],
      )
      .run(),
  );
  const draftGeneration = composerDraftGeneration(editor);
  void fetchBrowserTabPreviewImage(entry).then((image) => {
    if (image === null || editor.isDestroyed) return;
    // The draft this pick belonged to is gone (the user sent it, or it was
    // replaced): the editor is still alive, so without this the screenshot
    // would land in the NEXT message. No `.focus()` either - a late insert
    // must not steal the caret from whatever the user is doing now.
    if (composerDraftGeneration(editor) !== draftGeneration) return;
    applyComposerAttachmentResult(editor, () =>
      editor.chain().insertImageAttachment(image).run(),
    );
  });
}

function commitMentionInsertion(
  editor: Editor,
  range: { from: number; to: number },
  attrs: Record<string, unknown>,
): boolean {
  const overrideSpace =
    editor.state.doc.textBetween(range.to, range.to + 1) === " ";
  return authorComposerCommand(editor, () =>
    editor
      .chain()
      .focus()
      .insertContentAt(
        { from: range.from, to: overrideSpace ? range.to + 1 : range.to },
        [
          { type: "mention", attrs },
          { type: "text", text: " " },
        ],
      )
      .run(),
  );
}

export function insertMentionAttachmentCommand(
  editor: Editor,
  mention: MentionAttachment,
): boolean {
  const { from, to } = editor.state.selection;
  return commitMentionInsertion(
    editor,
    { from, to },
    mentionAttrsFromAttachment(mention),
  );
}

/**
 * `mention` at the end of the document as the person's own edit, with a space
 * after it and the caret there: in the last paragraph, a space apart from a
 * word that ends it, or in a new paragraph after a quote or a code block.
 * `false`, changing nothing, when the document already ends with the same
 * chat's chip.
 */
export function appendMentionAttachmentCommand(
  editor: Editor,
  mention: MentionAttachment,
): boolean {
  const attrs = mentionAttrsFromAttachment(mention);
  const { doc } = editor.state;
  const last = doc.lastChild;
  const chip = [
    { type: "mention", attrs },
    { type: "text", text: " " },
  ];
  if (last === null || last.type.name !== "paragraph") {
    return authorComposerCommand(editor, () =>
      editor
        .chain()
        .insertContentAt(doc.content.size, { type: "paragraph", content: chip })
        .run(),
    );
  }
  if (endsWithChatMention(last, attrs)) return false;
  const lastInline = last.lastChild;
  const gap =
    lastInline === null ||
    lastInline.type.name === "hardBreak" ||
    (lastInline.isText && /\s$/.test(lastInline.text ?? ""))
      ? []
      : [{ type: "text", text: " " }];
  return authorComposerCommand(editor, () =>
    editor
      .chain()
      .insertContentAt(doc.content.size - 1, [...gap, ...chip])
      .run(),
  );
}

/** Whether `paragraph` ends, past blank text, with a chip of the chat `attrs` names. */
function endsWithChatMention(
  paragraph: ProseMirrorNode,
  attrs: Record<string, unknown>,
): boolean {
  for (let index = paragraph.childCount - 1; index >= 0; index -= 1) {
    const child = paragraph.child(index);
    if (child.isText && (child.text ?? "").trim().length === 0) continue;
    return (
      child.type.name === "mention" &&
      child.attrs.contextType === attrs.contextType &&
      child.attrs.epicId === attrs.epicId &&
      child.attrs.chatId === attrs.chatId
    );
  }
  return false;
}
