import { Extension, type Editor } from "@tiptap/core";
import { readEditorOverlayAnchor } from "../editor-overlay-scope";

export interface CommentShortcutExtensionOptions {
  /**
   * Fires on `Cmd/Ctrl + Alt + M`. Receives the live editor so the host
   * can read the current selection and call `startCommentDraft`. Returning
   * `true` swallows the keystroke; returning `false` lets ProseMirror fall
   * through (which the host should do when the selection is collapsed so
   * the toast / no-op behavior is consistent with the toolbar button).
   */
  readonly onTrigger: ((editor: Editor) => boolean) | null;
}

/**
 * Viewers and editors share the toolbar’s start-comment-draft logic.
 * A null trigger leaves the shortcut unhandled on unsupported tiles.
 */
export const CommentShortcutExtension =
  Extension.create<CommentShortcutExtensionOptions>({
    name: "commentShortcut",

    addOptions() {
      return { onTrigger: null };
    },

    addKeyboardShortcuts() {
      return {
        "Mod-Alt-m": () => {
          const handler = this.options.onTrigger;
          if (handler === null) return false;
          return (
            readEditorOverlayAnchor(this.editor, () => handler(this.editor)) ??
            false
          );
        },
      };
    },
  });
