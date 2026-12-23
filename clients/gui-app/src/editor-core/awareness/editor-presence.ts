import type { Awareness } from "y-protocols/awareness";
import type { CollabUser } from "./derive-collab-user";

const openEditors = new WeakMap<Awareness, number>();

/**
 * Announces `user` on a body's presence while an editor is open on it, and
 * withdraws it when the last editor sharing that `Awareness` closes. Other
 * windows keep their copy of the body loaded only while some client
 * announces a `user`, and a body's `Awareness` can outlive its last editor,
 * so leaving the field behind would keep advertising an editor nobody has
 * open. The caret extension sets `user` but never clears it.
 */
export function holdEditorPresence(
  awareness: Awareness,
  user: CollabUser,
): () => void {
  const previous = openEditors.get(awareness) ?? 0;
  openEditors.set(awareness, previous + 1);
  try {
    awareness.setLocalStateField("user", user);
  } catch (error) {
    if (previous > 0) {
      openEditors.set(awareness, previous);
      throw error;
    }
    openEditors.delete(awareness);
    try {
      awareness.setLocalStateField("user", null);
    } catch {
      // Preserve the original publication error after best-effort cleanup.
    }
    throw error;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (openEditors.get(awareness) ?? 1) - 1;
    if (remaining > 0) {
      openEditors.set(awareness, remaining);
      return;
    }
    openEditors.delete(awareness);
    awareness.setLocalStateField("user", null);
  };
}
