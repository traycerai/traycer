import type { Editor } from "@tiptap/core";
import { Component, type ReactNode } from "react";
import type { EditorFocusHandover } from "./editor-focus-handover";

interface EditorFocusBoundaryProps {
  readonly editor: Editor | null;
  readonly handover: EditorFocusHandover;
  readonly available: boolean;
  readonly isWriteSealed: () => boolean;
  /** The `EditorContent` of `editor`. */
  readonly children: ReactNode;
}

/** Capture before React detaches the view or makes its ancestors inert. */
export class EditorFocusBoundary extends Component<EditorFocusBoundaryProps> {
  private stopObserving: (() => void) | null = null;

  override componentDidMount(): void {
    this.observe();
    this.props.editor?.on("destroy", this.capture);
  }

  override getSnapshotBeforeUpdate(previous: EditorFocusBoundaryProps): null {
    if (
      previous.available &&
      (previous.editor !== this.props.editor ||
        previous.handover !== this.props.handover ||
        !this.props.available)
    ) {
      if (previous.editor !== null) previous.handover.capture(previous.editor);
    }
    return null;
  }

  override componentDidUpdate(previous: EditorFocusBoundaryProps): void {
    if (
      previous.editor !== this.props.editor ||
      previous.handover !== this.props.handover
    ) {
      previous.editor?.off("destroy", this.capture);
      this.stopObserving?.();
      this.observe();
      this.props.editor?.on("destroy", this.capture);
    } else {
      this.restore();
    }
  }

  override componentWillUnmount(): void {
    this.capture();
    this.props.editor?.off("destroy", this.capture);
    this.stopObserving?.();
  }

  override render(): ReactNode {
    return this.props.children;
  }

  // A same-document dependency change can destroy the editor before React
  // commits its replacement.
  private readonly capture = (): void => {
    const { editor, handover, available } = this.props;
    if (available && editor !== null) handover.capture(editor);
  };

  private observe(): void {
    const { editor, handover } = this.props;
    this.stopObserving =
      editor === null ? null : handover.observe(editor, this.available);
  }

  private readonly available = (): boolean =>
    this.props.available && !this.props.isWriteSealed();

  private restore(): void {
    const { editor, handover } = this.props;
    if (editor !== null) handover.restore(editor);
  }
}
