import { Extension, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Blockquote from "@tiptap/extension-blockquote";
import { Markdown } from "@tiptap/markdown";
import { Placeholder } from "@tiptap/extensions/placeholder";
import Link from "@tiptap/extension-link";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ChatComposerSubmitSource } from "@/lib/chats/resolve-steer-submit";
import { SKILL_REVIEW_NODE_TYPE } from "@/lib/composer/skill-review";
import { createIsolatedMarked } from "@/lib/markdown/isolated-marked";

import type { ComposerPickerStore } from "../picker/composer-picker-store";

import { createMentionExtension } from "./extensions/mention-extension";
import {
  ChatSlashCommandNode,
  createSlashSuggestionExtension,
} from "./extensions/slash-command-extension";
import { AttachmentGroupNode } from "./extensions/attachment-group-extension";
import { ComposerSourcedQuote } from "./extensions/sourced-quote-extension";
import { ImageAttachmentNode } from "./extensions/image-attachment-extension";
import { FileAttachmentNode } from "./extensions/file-attachment-extension";
import { SkillReviewNode } from "./extensions/skill-review-extension";
import { DroppedPathExtension } from "./extensions/dropped-path-extension";
import { ChatListKeymap } from "./extensions/chat-list-keymap";
import {
  createChatPasteHandler,
  type PastedComposerImage,
  type PastedComposerImageOutcome,
} from "./extensions/chat-paste-handler";
import { ChatCopySerializer } from "./extensions/chat-copy-serializer";
import { ChipPointerExtension } from "./extensions/chip-pointer-extension";
import { createTextOnlyGuardExtension } from "./extensions/text-only-guard-extension";

export interface BuildComposerExtensionsArgs {
  readonly pickerStore: ComposerPickerStore;
  /**
   * Live placeholder source. Read through a stable getter (not a static string)
   * so the chat composer can swap the placeholder - e.g. to a mid-turn steer
   * hint - without rebuilding the Tiptap editor (which is created once). The
   * owner pokes a no-op transaction on change so the decoration re-reads it.
   */
  readonly getPlaceholder: () => string;
  readonly onSubmit: {
    readonly current: (source: ChatComposerSubmitSource) => void;
  };
  /** `null` for a box with no slash commands: `/` is then a character. */
  readonly slashProviderId: GuiHarnessId | null;
  readonly preserveMessagePaste?: boolean;
  readonly getHasPastedImageBytes: () => ((hash: string) => boolean) | null;
  readonly getIngestPastedComposerImages: () =>
    | ((
        images: ReadonlyArray<PastedComposerImage>,
      ) => ReadonlyArray<PastedComposerImageOutcome>)
    | null;
}

// Blockquote is button-only: the composer schema stays blockquote-valid
// (so quoted drafts and edited sent messages round-trip) but grants none of
// the extension's default authoring affordances - no `> ` wrapping input rule,
// no Cmd-Shift-B toggle. `addCommands` (setBlockquote/toggleBlockquote/
// unsetBlockquote) is left untouched; `unsetBlockquote` backs the composer's
// own narrow Backspace-unwrap keymap.
const ComposerBlockquote = Blockquote.extend({
  addInputRules() {
    return [];
  },
  addKeyboardShortcuts() {
    return {};
  },
});

// These blocks have no representation in the composer schema. Keep their
// source instead of dropping them or losing a task item's checked state.
const ComposerBlocksAsText = ["hr", "table", "list"].map((tokenName) =>
  Extension.create({
    name: `composer${tokenName}AsText`,
    priority: 1000,
    markdownTokenName: tokenName,
    parseMarkdown: (token) => {
      if (
        tokenName === "list" &&
        !token.items?.some((item) => item.task === true)
      ) {
        return [];
      }
      const text = (token.raw ?? "").replace(/\n+$/, "");
      return text.length === 0
        ? []
        : { type: "paragraph", content: [{ type: "text", text }] };
    },
  }),
);

const ComposerImageAsText = Extension.create({
  name: "composerImageAsText",
  markdownTokenName: "image",
  parseMarkdown: (token) =>
    token.raw ? { type: "text", text: token.raw } : [],
});

export function buildComposerExtensions(
  args: BuildComposerExtensionsArgs,
): Extensions {
  const marked = createIsolatedMarked();
  // Plain-text angle brackets are prompt content, including HTML comments
  // and custom elements. Returning undefined disables these tokenizers;
  // returning false would invoke marked's default HTML parsing instead.
  marked.use({
    tokenizer: {
      html: () => undefined,
      tag: () => undefined,
    },
  });

  return [
    StarterKit.configure({
      heading: false,
      horizontalRule: false,
      blockquote: false,
      link: false,
      dropcursor: false,
      gapcursor: false,
      // It shows nothing, so a line after it would be a blank one under the text.
      trailingNode: { notAfter: [SKILL_REVIEW_NODE_TYPE] },
    }),
    ComposerBlockquote,
    ComposerSourcedQuote,
    ...ComposerBlocksAsText,
    ComposerImageAsText,
    // One private `marked` per editor. Without it the extension registers
    // this editor's tokenizers into the module-level `marked` singleton and
    // never removes them, which pinned every composer ever mounted (and the
    // chat-messages render scope behind its callbacks) for the life of the
    // window - see `createIsolatedMarked`. This function runs once per editor,
    // so the instance is per editor.
    Markdown.configure({ marked }),
    Link.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
    }),
    Placeholder.configure({
      // An empty code block is still an empty editor to Tiptap. Returning the
      // composer hint there makes it render as monospaced code inside the new
      // block; placeholders belong only on ordinary prompt paragraphs.
      placeholder: ({ node }) =>
        node.type.name === "paragraph" ? args.getPlaceholder() : "",
      includeChildren: false,
      emptyEditorClass: "is-editor-empty",
    }),
    createMentionExtension({ pickerStore: args.pickerStore }),
    ChatSlashCommandNode,
    ...(args.slashProviderId === null
      ? []
      : [createSlashSuggestionExtension({ pickerStore: args.pickerStore })]),
    AttachmentGroupNode,
    ImageAttachmentNode,
    FileAttachmentNode,
    SkillReviewNode,
    DroppedPathExtension,
    ChatListKeymap.configure({
      onSubmit: args.onSubmit,
      pickerStore: args.pickerStore,
    }),
    createChatPasteHandler({
      pickerStore: args.pickerStore,
      preserveMessagePaste: args.preserveMessagePaste === true,
      preserveSlashAsText: args.slashProviderId === null,
      getHasPastedImageBytes: args.getHasPastedImageBytes,
      getIngestPastedComposerImages: args.getIngestPastedComposerImages,
    }),
    // Cmd+C / Cmd+X -> structured plain text (list markers, mentions, slash
    // commands) instead of ProseMirror's default blank-line-joined textContent.
    ChatCopySerializer,
    ChipPointerExtension,
    createTextOnlyGuardExtension({ pickerStore: args.pickerStore }),
  ];
}
