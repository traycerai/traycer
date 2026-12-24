import { createContext } from "react";
import type {
  ThreadStart,
  ThreadStartMessage,
} from "@traycer/protocol/host/epic/thread-starts";
import type { TileChatOwner } from "@/components/courier/use-courier-chat";

/**
 * The chat tile a thread's opening line and header are drawn in. Its start
 * is read once for the tile, on this one identity
 * (`ThreadStartTileScope`).
 */
export type ThreadStartTile = {
  /** A live session. A published copy is `false`, and claims nothing. */
  readonly live: boolean;
  /** Whose chat the tile shows: a record of anyone else's is another chat. */
  readonly owner: TileChatOwner;
  /** The host the tile's tab is bound to. */
  readonly sessionHostId: string;
};

/** The tile's one answer for its thread, shared by the opening line and the header. */
export type ThreadStartAnswer = {
  readonly chatId: string;
  readonly start: ThreadStart;
  /** The message it started from, or `null` when it is removed or not known. */
  readonly message: ThreadStartMessage | null;
};

export const ThreadStartAnswerContext = createContext<ThreadStartAnswer | null>(
  null,
);
