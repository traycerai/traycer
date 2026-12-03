import type { Editor } from "@tiptap/core";
import { Component, type ReactNode } from "react";
import type { EditorFocusHandover } from "./editor-focus-handover";

interface EditorFocusBoundaryProps {
  readonly editor: Editor | null;
  readonly handover: EditorFocusHandover;
  readonly available: boolean;
  readonly isWriteSealed: () => boolean;
  readonly captureScroll: () => void;
  /** The `EditorContent` of `editor`. */
  readonly children: ReactNode;
}

/** Capture before React detaches the view or makes its ancestors inert. */
export class EditorFocusBoundary extends Component<EditorFocusBoundaryProps> {
  override componentDidMount(): void {
    this.props.editor?.on("destroy", this.captureBeforeRemoval);
    this.restore();
  }

  override getSnapshotBeforeUpdate(previous: EditorFocusBoundaryProps): null {
    const replaced =
      previous.editor !== this.props.editor ||
      previous.handover !== this.props.handover;
    if (previous.available && (replaced || !this.props.available)) {
      if (previous.editor !== null) previous.handover.capture(previous.editor);
    }
    if (replaced && previous.editor !== null)
      previous.handover.captureScroll(previous.captureScroll);
    return null;
  }

  override componentDidUpdate(previous: EditorFocusBoundaryProps): void {
    if (previous.editor !== this.props.editor) {
      previous.editor?.off("destroy", this.captureBeforeRemoval);
      this.props.editor?.on("destroy", this.captureBeforeRemoval);
    }
    this.restore();
  }

  override componentWillUnmount(): void {
    this.captureBeforeRemoval();
    this.props.editor?.off("destroy", this.captureBeforeRemoval);
  }

  override render(): ReactNode {
    return this.props.children;
  }

  // A same-document dependency change can destroy the editor before React
  // commits its replacement.
  private readonly captureBeforeRemoval = (): void => {
    const { editor, handover, available, captureScroll } = this.props;
    if (editor === null) return;
    if (available) handover.capture(editor);
    handover.captureScroll(captureScroll);
  };

  private restore(): void {
    const { editor, handover, available, isWriteSealed } = this.props;
    if (available && editor !== null && !isWriteSealed())
      handover.restore(editor);
  }
}
