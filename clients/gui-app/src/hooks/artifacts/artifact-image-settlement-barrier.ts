import type { Editor } from "@tiptap/core";
import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";

interface SettlementState {
  pending: number;
  readonly listeners: Set<() => void>;
}

const states = new WeakMap<object, SettlementState>();

function stateFor(editor: Editor): SettlementState {
  const owner = editorYjsBinding(editor)?.doc ?? editor;
  let state = states.get(owner);
  if (state === undefined) {
    state = { pending: 0, listeners: new Set() };
    states.set(owner, state);
  }
  return state;
}

export function artifactImagesSettled(editor: Editor): boolean {
  return (
    (states.get(editorYjsBinding(editor)?.doc ?? editor)?.pending ?? 0) === 0
  );
}

export function subscribeArtifactImageSettlement(
  editor: Editor,
  listener: () => void,
): () => void {
  // Each registration owns its entry, even when siblings share a wake callback.
  const notify = () => listener();
  let state = stateFor(editor);
  state.listeners.add(notify);
  // A managed editor can retain its identity while adopting a new Y.Doc.
  // Follow that binding so a later settlement wakes the next handoff too.
  const rebind = () => {
    const next = stateFor(editor);
    if (next === state) return;
    state.listeners.delete(notify);
    state = next;
    state.listeners.add(notify);
  };
  editor.on("transaction", rebind);
  return () => {
    editor.off("transaction", rebind);
    state.listeners.delete(notify);
  };
}

/** Start before insertion dispatch; release only after Finish or outgoing rollback. */
export function beginArtifactImageSettlement(editor: Editor): () => void {
  const state = stateFor(editor);
  state.pending += 1;
  let pending = true;
  return () => {
    if (!pending) return;
    pending = false;
    state.pending -= 1;
    for (const listener of state.listeners) listener();
  };
}
