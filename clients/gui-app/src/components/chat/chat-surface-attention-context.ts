import { createContext } from "react";

/**
 * Live attention channel for a chat surface and its child-agent request bar.
 * External store rather than React state on the tile so focus and visibility
 * changes do not force a second render pass of the whole chat tile.
 */
export interface ChatSurfaceAttention {
  readonly surfaceId: string;
  readonly getAttending: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface ChatSurfaceAttentionStore extends ChatSurfaceAttention {
  readonly setAttending: (attending: boolean) => void;
}

export function createChatSurfaceAttention(
  surfaceId: string,
): ChatSurfaceAttentionStore {
  let attending = false;
  const listeners = new Set<() => void>();
  return {
    surfaceId,
    getAttending: () => attending,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setAttending: (next) => {
      if (attending === next) return;
      attending = next;
      for (const listener of listeners) listener();
    },
  };
}

/**
 * Whether the person is attending the chat surface that draws the open
 * requests bar, and that surface's id. `null` outside a chat tile.
 */
export const ChatSurfaceAttentionContext =
  createContext<ChatSurfaceAttention | null>(null);
