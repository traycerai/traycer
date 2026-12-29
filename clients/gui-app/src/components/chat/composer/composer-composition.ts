import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  createContext,
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { Editor } from "@tiptap/core";
import { flushEditorDOM } from "@/editor-core/flush-editor-dom";
import {
  createChatTileFlag,
  useChatTileFlag,
} from "@/lib/chats/chat-tile-flag";

/**
 * Told when the composer's editor starts and stops composing a word (a phone
 * keyboard's underlined word, an input method's candidate). `false` comes
 * only once the composed text is in the editor's document, and so in its
 * draft: until then, removing the editor drops the word. `null` when nothing
 * above the editor needs to know.
 */
export const ComposerCompositionContext = createContext<
  ((composing: boolean) => void) | null
>(null);

// The editor reports the end only after it has committed the word to its
// draft. Mirror updates must read that final snapshot before replacing it.
const pendingWords = new Map<string, Set<() => void>>();

export function useChatDraftComposition(address: ChatDraftAddress) {
  const report = use(ComposerCompositionContext);
  const key = chatDraftKey(address);
  const [waiting] = useState(() => new Set<() => void>());
  return useCallback(
    (composing: boolean) => {
      if (composing) pendingWords.set(key, waiting);
      else if (pendingWords.get(key) === waiting) {
        pendingWords.delete(key);
        for (const ready of waiting) ready();
        waiting.clear();
      }
      report?.(composing);
    },
    [key, waiting, report],
  );
}

export function waitForDraftWord(
  address: ChatDraftAddress,
  ready: () => void,
): boolean {
  const pending = pendingWords.get(chatDraftKey(address));
  if (!pending) return false;
  pending.add(ready);
  return true;
}

/** Whether a word is being composed in a chat's message box, and its report. */
export interface ChatTileComposition {
  readonly composing: boolean;
  readonly report: (composing: boolean) => void;
}

/**
 * A live chat tile's composition state, owned as high as the swaps that would
 * remove its message box: the tab's copy substitution, the tile's session
 * routing and the composer's own pool actions each hold while a word is
 * composed.
 */
export const ChatTileCompositionContext =
  createContext<ChatTileComposition | null>(null);

/** The composition state of the owner above, or this component's own. */
export function useChatTileComposition(): ChatTileComposition {
  const above = use(ChatTileCompositionContext);
  const [composing, setComposing] = useState(false);
  const own = useMemo(() => ({ composing, report: setComposing }), [composing]);
  return above ?? own;
}

export const composingChatTiles = createChatTileFlag();

/**
 * Whether the live chat tile `instanceId` has a word being composed in its
 * message box. The tile paints in the stable surface host, apart from the tab
 * body that decides to swap it for the published copy, so the body reads it
 * here rather than through a context.
 */
export const reportChatTileComposing = composingChatTiles.set;

export function useChatTileComposing(instanceId: string): boolean {
  return useChatTileFlag(composingChatTiles, instanceId);
}

/**
 * Runs `then` once no word is being composed in that tile's box: at once, or
 * when the word is in its text. Several wait in the order they asked.
 */
export function afterChatTileComposing(
  instanceId: string,
  then: () => void,
): void {
  if (!composingChatTiles.has(instanceId)) {
    then();
    return;
  }
  const unsubscribe = composingChatTiles.subscribe(() => {
    if (composingChatTiles.has(instanceId)) return;
    unsubscribe();
    then();
  });
}

/** Reads the word being composed into its editor's text. One at a time exists. */
let readOpenWord: (() => void) | null = null;

/**
 * For what takes that tile's text now and cannot wait for its word: the text
 * has the word as far as it is written.
 */
export function readChatTileWord(instanceId: string): void {
  if (composingChatTiles.has(instanceId)) readOpenWord?.();
}

/**
 * Reports `editor`'s compositions to the nearest
 * {@link ComposerCompositionContext}.
 *
 * Listened on the editor's own element after the view exists, so ProseMirror's
 * handler for each event has already run. The end is reported on the next
 * task, not at `compositionend`: some keyboards deliver the committed text
 * after it, in the same task. The DOM is read into the document first, so its
 * update has written the draft before anyone acts on the report.
 *
 * A composition that never ends ends here when the editor loses focus, with
 * the DOM read in the same way: a keyboard that left the box holds nothing.
 * A box removed mid-word by a swap that does not wait reads it in too, at
 * this effect's cleanup. That is a layout cleanup because Tiptap's
 * `EditorContent`, a child, redraws the view from the document as it
 * unmounts, wiping the composed text before any passive cleanup runs.
 */
export function useComposerCompositionReport(editor: Editor | null): void {
  const report = use(ComposerCompositionContext);
  useLayoutEffect(() => {
    if (editor === null || editor.isDestroyed || report === null) return;
    const dom = editor.view.dom;
    let composing = false;
    let ending: number | null = null;
    const readWord = () => {
      if (!editor.isDestroyed) flushEditorDOM(editor.view);
    };
    const closeWord = () => {
      composing = false;
      if (readOpenWord === readWord) readOpenWord = null;
    };
    const cancelEnding = () => {
      if (ending === null) return;
      window.clearTimeout(ending);
      ending = null;
    };
    const finish = () => {
      closeWord();
      readWord();
      report(false);
    };
    const start = () => {
      cancelEnding();
      composing = true;
      readOpenWord = readWord;
      report(true);
    };
    const end = () => {
      cancelEnding();
      ending = window.setTimeout(() => {
        ending = null;
        if (editor.isDestroyed || editor.view.composing) return;
        finish();
      }, 0);
    };
    const leave = () => {
      cancelEnding();
      if (composing && !editor.isDestroyed) finish();
    };
    dom.addEventListener("compositionstart", start);
    dom.addEventListener("compositionend", end);
    dom.addEventListener("blur", leave);
    // A first keystroke can mint a draft and rebind this same editor mid-word.
    if (editor.view.composing) start();
    return () => {
      dom.removeEventListener("compositionstart", start);
      dom.removeEventListener("compositionend", end);
      dom.removeEventListener("blur", leave);
      cancelEnding();
      // Any other swap that removes the box mid-word: the editor and its DOM
      // still hold the word here.
      if (composing) readWord();
      closeWord();
      report(false);
    };
  }, [editor, report]);
}
