import type { Editor } from "@tiptap/core";
import { Component, type ReactNode } from "react";
import type { EditorFocusHandover } from "./editor-focus-handover";

interface EditorFocusBoundaryProps {
  readonly editor: Editor | null;
  readonly handover: EditorFocusHandover;
  /** The `EditorContent` of `editor`. */
  readonly children: ReactNode;
}

/**
 * Hands the focus of a replaced editor to the next one. A class, because only
 * `getSnapshotBeforeUpdate` runs while the old editor is still in the page:
 * `EditorContent` takes it out before any effect of its parent is cleaned up.
 */
export class EditorFocusBoundary extends Component<EditorFocusBoundaryProps> {
  private observed: Editor | null = null;

  override componentDidMount(): void {
    this.follow();
  }

  override getSnapshotBeforeUpdate(previous: EditorFocusBoundaryProps): null {
    if (previous.editor !== this.props.editor) this.capture();
    return null;
  }

  override componentDidUpdate(previous: EditorFocusBoundaryProps): void {
    if (previous.editor !== this.props.editor) this.follow();
  }

  override componentWillUnmount(): void {
    this.capture();
    this.unfollow();
  }

  override render(): ReactNode {
    return this.props.children;
  }

  private readonly capture = (): void => {
    if (this.observed !== null) this.props.handover.capture(this.observed);
  };

  private follow(): void {
    this.unfollow();
    const { editor, handover } = this.props;
    if (editor === null) return;
    this.observed = editor;
    // An editor rebuilt on the same document is destroyed before React updates.
    editor.on("destroy", this.capture);
    handover.restore(editor);
  }

  private unfollow(): void {
    this.observed?.off("destroy", this.capture);
    this.observed = null;
  }
}
