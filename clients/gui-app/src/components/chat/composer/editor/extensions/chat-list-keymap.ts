import { Extension, InputRule } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isPhoneLayoutOnly } from "@/lib/mobile-app";
import type { ChatComposerSubmitSource } from "@/lib/chats/resolve-steer-submit";
import {
  commitHighlightedByKey,
  heldAfterPickerAction,
  type ComposerPickerStore,
} from "../../picker/composer-picker-store";

export interface ChatListKeymapOptions {
  readonly onSubmit: {
    readonly current: (source: ChatComposerSubmitSource) => void;
  };
  readonly pickerStore: ComposerPickerStore | null;
}

export const ChatListKeymap = Extension.create<ChatListKeymapOptions>({
  name: "chatListKeymap",

  addOptions() {
    return {
      onSubmit: { current: () => {} },
      pickerStore: null,
    };
  },

  addKeyboardShortcuts() {
    const { onSubmit, pickerStore } = this.options;
    return {
      // Undo automatic Markdown formatting before falling through to the
      // ordinary history keymap. For the fence input rule this restores ```.
      "Mod-z": ({ editor }) => editor.commands.undoInputRule(),
      "Mod-Enter": () => {
        // Steer chord (decision 12): with an open @mention/slash picker, commit
        // the highlighted item and then submit-as-steer in one press, rather
        // than sending the half-typed trigger. With no picker it is a plain
        // submit-as-steer. A highlighted row that legally refuses to commit
        // (disabled/loading) absorbs the chord exactly like Enter does, instead
        // of falling through to submit the half-typed trigger.
        if (commitPickerRefused(pickerStore)) return true;
        onSubmit.current("mod-enter");
        return true;
      },
      "Shift-Enter": ({ editor }) => {
        if (takesTextOnly(pickerStore)) return insertPlainLine(editor);
        if (handleOpeningCodeFence(editor)) return true;
        return insertSoftNewline(editor);
      },
      Backspace: ({ editor }) => handleQuoteBackspaceUnwrap(editor),
      Enter: ({ editor }) => {
        // A line is only ever a line in a box that takes text only: no fence,
        // list or quote is made of it.
        if (takesTextOnly(pickerStore)) {
          if (enterInsertsNewline()) return insertPlainLine(editor);
          onSubmit.current("enter");
          return true;
        }
        if (handlePickerEnter(pickerStore)) return true;
        if (handleOpeningCodeFence(editor)) return true;
        // On a phone the return key is the only way to break a line — there
        // is no Shift to chord with — so Enter writes a newline and only the
        // send button submits. A phone is a narrow viewport driven by a touch
        // pointer, or the installed app: width alone is not enough, because
        // zooming a desktop window under the breakpoint narrows it without
        // taking its keyboard away. Read imperatively per keypress; the
        // keymap is built once at editor creation and must not go stale
        // across resizes.
        if (enterInsertsNewline()) {
          return insertSoftNewline(editor);
        }
        onSubmit.current("enter");
        return true;
      },
    };
  },

  addInputRules() {
    const codeBlockType = this.editor.schema.nodes.codeBlock;
    const paragraphType = this.editor.schema.nodes.paragraph;

    return [
      new InputRule({
        find: /^```$/,
        handler: ({ state, range }) => {
          const $start = state.doc.resolve(range.from);
          const caretOffset = range.to - $start.start();
          if (!hasOnlyWhitespaceTextAfter($start.parent, caretOffset)) {
            return null;
          }

          const parent = $start.node(-1);
          if (
            !parent.canReplaceWith(
              $start.index(-1),
              $start.indexAfter(-1),
              codeBlockType,
            )
          ) {
            return null;
          }

          // Delete through the textblock end so trailing whitespace after the
          // caret is dropped rather than becoming the code block's first line.
          const tr = state.tr
            .delete(range.from, $start.end())
            .setBlockType(range.from, range.from, codeBlockType);
          // Keep StarterKit's trailing-paragraph invariant inside the same
          // undoable input-rule transaction. If TrailingNode appended it in a
          // follow-up transaction, Tiptap would discard the rule state before
          // Mod-z had a chance to restore the literal fence.
          if (tr.doc.lastChild?.type !== paragraphType) {
            tr.insert(tr.doc.content.size, paragraphType.create());
          }
        },
      }),
    ];
  },

  addProseMirrorPlugins() {
    const { pickerStore } = this.options;
    return [
      new Plugin({
        props: {
          handleTextInput: (view, from, to, text) =>
            handleClosingCodeFence(view, from, to, text),
          // Seen before any key binding, with or without a modifier, and
          // before the picker's own keys: an Enter or Tab held since it ran a
          // picker action does nothing at all, even once Shift joins it or
          // the picker has closed under it.
          handleDOMEvents: {
            keydown: (_view, event) => {
              if (pickerStore === null) return false;
              if (!heldAfterPickerAction(pickerStore, event)) return false;
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});

/**
 * Whether plain Enter breaks the line instead of submitting: the installed
 * phone-only app at any width, or a phone-width viewport on a touch-primary
 * device (the web app opened on a phone). A narrow window under a fine pointer
 * - a zoomed desktop app - keeps Enter-to-send.
 */
function enterInsertsNewline(): boolean {
  if (isPhoneLayoutOnly()) return true;
  return isMobileViewport() && isCoarsePointer();
}

function takesTextOnly(pickerStore: ComposerPickerStore | null): boolean {
  return pickerStore?.getState().textOnly === true;
}

/** A new line in a box that takes text only. */
function insertPlainLine(editor: Editor): boolean {
  return editor.chain().splitBlock().scrollIntoView().run();
}

/**
 * The soft-newline path shared by Shift-Enter everywhere and plain Enter where
 * `enterInsertsNewline` holds.
 */
function insertSoftNewline(editor: Editor): boolean {
  moveCaretPastTrailingWhitespace(editor);
  if (handleListEnter(editor)) return true;
  if (editor.isActive("codeBlock")) {
    // `splitBlock` would fragment one code block into two; `newlineInCode`
    // inserts a real in-code newline. A bare `return false` would insert
    // nothing here, because `Enter` is globally bound to submit and
    // nothing else binds `Shift-Enter`.
    return editor.chain().newlineInCode().scrollIntoView().run();
  }
  // Must run before the `splitBlock` fallback: an empty trailing quote
  // line means the user already added one blank line via the ordinary
  // path below and is now signalling "done quoting" rather than "add
  // another quote line".
  if (handleQuoteExit(editor)) return true;
  // A soft newline is a paragraph boundary: `splitBlock` makes each visual
  // line its own textblock, so native list/heading input rules fire on
  // every line. `scrollIntoView` keeps the caret visible when the new line
  // pushes past the editor's max-height. Inside a blockquote this simply
  // adds another quote line, since `splitBlock` keeps the same ancestor.
  return editor.chain().splitBlock().scrollIntoView().run();
}

// A caret followed only by whitespace sits before trailing padding - chiefly
// the space `stabilizeTerminalImageAttachmentCaret` leaves after an image chip.
// Splitting there carries the padding onto the new line, which is then not
// empty: a blank list item or quote line no longer exits, and a fence typed on
// it is not alone on its line. Split after the padding instead. Code blocks are
// exempt: their whitespace is content.
function moveCaretPastTrailingWhitespace(editor: Editor): void {
  const { $from, empty } = editor.state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) {
    return;
  }
  if ($from.parentOffset === $from.parent.content.size) return;
  if (!hasOnlyWhitespaceTextAfter($from.parent, $from.parentOffset)) return;
  editor.commands.setTextSelection($from.end());
}

// The composer owns both Enter (submit) and Shift-Enter (paragraph split), so
// Tiptap never sees the newline that completes its native fenced-code input
// rule. Recognize the opening fence before either shortcut: a paragraph
// containing only ``` (optionally with Tiptap's supported lowercase language
// suffix) becomes an empty code block.
function handleOpeningCodeFence(editor: Editor): boolean {
  const { $from, empty } = editor.state.selection;
  if (!empty || $from.parent.type.name !== "paragraph") return false;
  if (!hasOnlyTextChildren($from.parent)) return false;
  if (!hasOnlyWhitespaceTextAfter($from.parent, $from.parentOffset)) {
    return false;
  }

  const fenceText = $from.parent.textBetween(0, $from.parentOffset);
  if (!/^```(?:[a-z]+)?$/.test(fenceText)) return false;

  const fenceRange = { from: $from.start(), to: $from.end() };
  const language = fenceText.slice(3);
  const codeBlockAttrs = language.length === 0 ? undefined : { language };
  if (!editor.can().setCodeBlock(codeBlockAttrs)) return false;

  return editor
    .chain()
    .setCodeBlock(codeBlockAttrs)
    .deleteRange(fenceRange)
    .scrollIntoView()
    .run();
}

function hasOnlyTextChildren(node: ProseMirrorNode): boolean {
  for (let index = 0; index < node.childCount; index += 1) {
    if (!node.child(index).isText) return false;
  }
  return true;
}

// True when nothing but whitespace text follows `offset`: the caret is at the
// end of the line as far as anyone can see. Opening fences treat that trailing
// whitespace as absent (and drop it) rather than as content to preserve.
function hasOnlyWhitespaceTextAfter(
  textblock: ProseMirrorNode,
  offset: number,
): boolean {
  let whitespaceOnly = true;
  textblock.nodesBetween(offset, textblock.content.size, (node, pos) => {
    const textAfterCaret = node.textContent.slice(Math.max(0, offset - pos));
    if (!node.isText || textAfterCaret.trim() !== "") {
      whitespaceOnly = false;
    }
    return false;
  });
  return whitespaceOnly;
}

// A closing fence typed on its own line exits the rich code block immediately:
// the full fence (and preceding newline on later lines) is removed, and the
// caret moves into the following paragraph.
function handleClosingCodeFence(
  view: EditorView,
  from: number,
  to: number,
  text: string,
): boolean {
  if (text !== "`" || from !== to) return false;

  const { selection } = view.state;
  if (!selection.empty || selection.from !== from) return false;
  const { $from } = selection;
  if ($from.parent.type.name !== "codeBlock") return false;
  const textBeforeCaret = $from.parent.textContent.slice(0, $from.parentOffset);
  const isAtCodeBlockEnd = $from.parentOffset === $from.parent.content.size;
  const isFirstLineFence =
    isAtCodeBlockEnd && $from.parentOffset === 2 && textBeforeCaret === "``";
  const isLaterLineFence = isAtCodeBlockEnd && textBeforeCaret.endsWith("\n``");
  if (!isFirstLineFence && !isLaterLineFence) return false;

  const closingFenceFrom = from - (isFirstLineFence ? 2 : 3);
  // Record the incoming third backtick before closing the block. Isolating the
  // close in its own history event means undo restores the complete literal
  // fence, even when the first two backticks belong to an older history group.
  view.dispatch(view.state.tr.insertText(text, from, to));
  const closingFenceTo = from + text.length;
  const codeBlockEnd = view.state.selection.$from.after();
  const paragraphType = view.state.schema.nodes.paragraph;
  const tr = closeHistory(view.state.tr);

  tr.delete(closingFenceFrom, closingFenceTo);
  const afterCodeBlock = tr.mapping.map(codeBlockEnd);
  const nextNode = tr.doc.nodeAt(afterCodeBlock);
  if (nextNode?.type !== paragraphType) {
    tr.insert(afterCodeBlock, paragraphType.create());
  }
  tr.setSelection(TextSelection.create(tr.doc, afterCodeBlock + 1));
  tr.scrollIntoView();
  view.dispatch(tr);
  return true;
}

function handlePickerEnter(pickerStore: ComposerPickerStore | null): boolean {
  if (pickerStore === null) return false;
  // An open picker owns Enter outright - whether it can commit (a highlighted,
  // enabled row) or not (empty results, still loading, or the active row
  // legally refusing). `commitActiveItem()` commits when it can and no-ops
  // (returns false) otherwise; either way we absorb the keypress so a
  // half-typed trigger is never submitted with the picker still on screen.
  // Returning `commitActiveItem()` directly would fall through to `onSubmit`
  // in exactly those can't-commit states. This binding wins over the
  // suggestion plugin's own key handling, so the absorb must happen here too.
  return commitHighlightedByKey(pickerStore, "Enter") !== "closed";
}

// Mod-Enter's picker handling differs from Enter's only on a SUCCESSFUL commit:
// it does NOT absorb the keypress, so the same chord proceeds to submit as a
// steer (commit + steer in one press). Whenever the OPEN picker cannot commit -
// empty results, still loading, or the active row legally refusing (all of which
// make `commitActiveItem` return false) - it absorbs the chord exactly like
// Enter, so the half-typed trigger is never sent with the picker still open.
// With no open picker nothing is committed and the submit runs. A row that
// acts in the picker absorbs the chord too: there is nothing to steer with.
// Returns true when the caller must NOT submit.
function commitPickerRefused(pickerStore: ComposerPickerStore | null): boolean {
  if (pickerStore === null) return false;
  const result = commitHighlightedByKey(pickerStore, "Enter");
  return result !== "committed" && result !== "closed";
}

// Shift-Enter on an empty final line inside a blockquote lifts the caret out
// below the quote instead of adding yet another empty quote line, mirroring
// the "blank list item exits the list" idiom in `handleListEnter` below.
function handleQuoteExit(editor: Editor): boolean {
  const { $from, empty } = editor.state.selection;
  if (!empty) return false;
  if (!$from.parent.isTextblock || $from.parent.content.size !== 0) {
    return false;
  }

  const depth = $from.depth;
  if (depth < 1) return false;
  const blockquoteDepth = depth - 1;
  const blockquote = $from.node(blockquoteDepth);
  if (blockquote.type.name !== "blockquote") return false;
  // A lone empty line has no earlier quoted content to leave behind, so this
  // contrived state falls through to the ordinary `splitBlock` path instead.
  if (blockquote.childCount <= 1) return false;
  if ($from.index(blockquoteDepth) !== blockquote.childCount - 1) return false;

  // Lifting the (empty) last line out of the blockquote - rather than
  // deleting it and inserting a fresh paragraph - reuses ProseMirror's own
  // range-lift machinery (the same primitive `unsetBlockquote` below builds
  // on) and keeps selection mapping correct for free.
  return editor.commands.lift("blockquote");
}

// Backspace unwraps the blockquote only when the caret sits at the very start
// of its first line. Deliberately narrow: the composer does not also join a
// following paragraph backward into a preceding blockquote (Tiptap's default
// Blockquote keymap does), since that would surprise a user backspacing at
// the start of their typed reply just below a quote.
function handleQuoteBackspaceUnwrap(editor: Editor): boolean {
  const { selection } = editor.state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if ($from.parentOffset !== 0) return false;

  const depth = $from.depth;
  if (depth < 1) return false;
  const blockquoteDepth = depth - 1;
  const blockquote = $from.node(blockquoteDepth);
  if (blockquote.type.name !== "blockquote") return false;
  if ($from.index(blockquoteDepth) !== 0) return false;

  if ($from.parent.type.name !== "paragraph") {
    // A non-prose first line (e.g. a quoted code block, per the future
    // fence-quote path) is not unwrapped here - it stops instead of falling
    // through, because ProseMirror's default Backspace-at-start-of-sole-child
    // behavior would otherwise silently lift it out of the blockquote too,
    // just via a different mechanism than this handler.
    return true;
  }

  return editor.commands.unsetBlockquote();
}

function handleListEnter(editor: Editor): boolean {
  if (editor.isActive("listItem")) {
    if (editor.can().splitListItem("listItem")) {
      return editor.chain().splitListItem("listItem").run();
    }
    // `splitListItem` cannot run on an empty list item, so its failure is the
    // signal that the caret sits on a blank list item - the moment the user
    // wants to leave the list. Lift that item out instead of breaking the line.
    if (editor.can().liftListItem("listItem")) {
      return editor.chain().liftListItem("listItem").run();
    }
  }
  return false;
}
