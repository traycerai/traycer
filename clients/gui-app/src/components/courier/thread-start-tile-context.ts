import { createContext } from "react";
import type { TileChatOwner } from "@/components/courier/use-courier-chat";

/**
 * The chat tile a thread's opening line and header are drawn in. Both read
 * the thread's start through it ({@link useThreadStart}), so they decide on
 * one identity and share one read.
 */
export type ThreadStartTile = {
  /** A live session. A published copy is `false`, and claims nothing. */
  readonly live: boolean;
  /** Whose chat the tile shows: a record of anyone else's is another chat. */
  readonly owner: TileChatOwner;
  /** The host the tile's tab is bound to. */
  readonly sessionHostId: string;
};

export const ThreadStartTileContext = createContext<ThreadStartTile | null>(
  null,
);
