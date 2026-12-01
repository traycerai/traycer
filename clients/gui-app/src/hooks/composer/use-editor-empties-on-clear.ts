import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { appliedClearRevision } from "@/lib/persist/preference-storage";
import { useAppliedClearRevision } from "@/lib/persist/use-applied-clear-revision";

/** What an editor shows once a clear has emptied its draft. */
export interface ClearedEditorContent {
  readonly content: JsonContent;
  readonly selection: { readonly from: number; readonly to: number } | null;
}

/**
 * Starts an open editor afresh each time its window applies a clear: the
 * clear removed the draft the editor shows in every window, and a live
 * document would write it back on its next keystroke, or an undo would bring
 * it back. `resetContent` emits no document change and leaves no undo
 * history, so the clear itself writes nothing. `afterClear` reads, when the
 * clear is applied, what the draft holds now: empty, or a replacement made
 * since the clear.
 *
 * Answers the catch-up an owner runs first in `onEditorReady`: an editor
 * created from a document read before a clear starts afresh before anything
 * reads that document.
 */
export function useEditorEmptiesOnClear(
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
  afterClear: () => ClearedEditorContent,
): () => void {
  const appliedClear = useAppliedClearRevision();
  const resetClearRef = useRef(appliedClear);
  const afterClearRef = useRef(afterClear);
  useEffect(() => {
    afterClearRef.current = afterClear;
  });
  const catchUp = useCallback(() => {
    const applied = appliedClearRevision();
    if (applied === resetClearRef.current) return;
    const editor = editorRef.current;
    if (editor === null || !editor.isReady()) return;
    resetClearRef.current = applied;
    const { content, selection } = afterClearRef.current();
    editor.resetContent(content, selection);
  }, [editorRef]);
  useEffect(() => {
    catchUp();
  }, [appliedClear, catchUp]);
  return catchUp;
}
