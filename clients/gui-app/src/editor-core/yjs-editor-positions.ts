import type { Editor } from "@tiptap/core";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ProsemirrorBinding,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";

export function editorYjsBinding(editor: Editor): ProsemirrorBinding | null {
  const state: unknown = ySyncPluginKey.getState(editor.state);
  if (
    typeof state !== "object" ||
    state === null ||
    !("binding" in state) ||
    !(state.binding instanceof ProsemirrorBinding)
  ) {
    return null;
  }
  return state.binding;
}

/** Resolve through the binding, verifying the upstream first-character fallback. */
export function editorRelativeToAbsolutePosition(
  relative: Y.RelativePosition,
  binding: ProsemirrorBinding,
  fallback: number,
): number | null {
  const position = relativePositionToAbsolutePosition(
    binding.doc,
    binding.type,
    relative,
    binding.mapping,
  );
  if (position !== null) return position;
  const actual = Y.createAbsolutePositionFromRelativePosition(
    relative,
    binding.doc,
  );
  try {
    const expected = Y.createAbsolutePositionFromRelativePosition(
      editorAbsoluteToRelativePosition(fallback, binding),
      binding.doc,
    );
    return actual !== null &&
      expected !== null &&
      actual.type === expected.type &&
      actual.index === expected.index
      ? fallback
      : null;
  } catch {
    return null;
  }
}

export function editorAbsoluteToRelativePosition(
  position: number,
  binding: ProsemirrorBinding,
): Y.RelativePosition {
  const relative: unknown = absolutePositionToRelativePosition(
    position,
    binding.type,
    binding.mapping,
  );
  if (!(relative instanceof Y.RelativePosition)) {
    throw new Error("Yjs returned an invalid relative position.");
  }
  return relative;
}
