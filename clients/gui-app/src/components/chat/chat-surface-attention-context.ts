import { createContext } from "react";

/**
 * Whether the person is attending the chat surface that draws the open
 * requests bar, and that surface's id. `null` outside a chat tile.
 */
export const ChatSurfaceAttentionContext = createContext<{
  readonly surfaceId: string;
  readonly attending: boolean;
} | null>(null);
