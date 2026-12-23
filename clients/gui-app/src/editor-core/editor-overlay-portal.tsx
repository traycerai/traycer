import type { Editor } from "@tiptap/core";
import { Fragment, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEditorOverlayAttachment } from "./editor-overlay-scope";

interface EditorOverlayPortalProps {
  readonly editor: Editor | null;
  /** Omit for a nested library portal that owns its own container. */
  readonly container?: Element;
  readonly children: ReactNode;
}

export function EditorOverlayPortal({
  editor,
  container,
  children,
}: EditorOverlayPortalProps) {
  const attachment = useEditorOverlayAttachment(editor);
  if (attachment === null) return null;
  // A detach and reattach can land in one observer batch. A new attachment
  // still gets fresh state in its Radix, Floating UI, and other nested views.
  return container === undefined ? (
    <Fragment key={attachment.id}>{children}</Fragment>
  ) : (
    createPortal(children, container, String(attachment.id))
  );
}
