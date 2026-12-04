import type { Editor } from "@tiptap/core";

interface SettlementState {
  pending: number;
  readonly listeners: Set<() => void>;
}

const states = new WeakMap<Editor, SettlementState>();

function stateFor(editor: Editor): SettlementState {
  let state = states.get(editor);
  if (state === undefined) {
    state = { pending: 0, listeners: new Set() };
    states.set(editor, state);
  }
  return state;
}

export function artifactImagesSettled(editor: Editor): boolean {
  return (states.get(editor)?.pending ?? 0) === 0;
}

export function subscribeArtifactImageSettlement(
  editor: Editor,
  listener: () => void,
): () => void {
  const state = stateFor(editor);
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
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
