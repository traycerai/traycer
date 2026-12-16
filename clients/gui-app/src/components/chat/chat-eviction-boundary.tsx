import { Component, type ReactNode } from "react";
import {
  ChatEvictionContext,
  type ChatEvictionReader,
} from "@/components/chat/chat-eviction-context";

interface ChatEvictionBoundaryProps {
  readonly instanceIds: ReadonlySet<string>;
  readonly children: ReactNode;
}

/**
 * Read evicted transcripts before React changes the rest of the window.
 * A layout-effect cleanup runs after earlier siblings have mutated the DOM,
 * so reading clientHeight there can lay out the whole incoming surface.
 * The cleanup still owns the write, including the decision to save a closed
 * chat to durable storage only.
 */
export class ChatEvictionBoundary extends Component<ChatEvictionBoundaryProps> {
  private readonly readers = new Set<ChatEvictionReader>();

  override getSnapshotBeforeUpdate(previous: ChatEvictionBoundaryProps): null {
    const { instanceIds } = this.props;
    if (previous.instanceIds === instanceIds) return null;
    for (const reader of this.readers) {
      if (
        previous.instanceIds.has(reader.instanceId) &&
        !instanceIds.has(reader.instanceId)
      ) {
        reader.snapshot = reader.read();
      }
    }
    return null;
  }

  override componentDidUpdate(previous: ChatEvictionBoundaryProps): void {
    if (previous.instanceIds === this.props.instanceIds) return;
    // A snapshot belongs only to the mutation phase of this commit.
    for (const reader of this.readers) reader.snapshot = undefined;
  }

  override render(): ReactNode {
    return (
      <ChatEvictionContext value={this.readers}>
        {this.props.children}
      </ChatEvictionContext>
    );
  }
}
