import type { Editor } from "@tiptap/core";
import {
  absolutePositionToRelativePosition,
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
