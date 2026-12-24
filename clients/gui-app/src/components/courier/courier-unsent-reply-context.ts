import { createContext } from "react";

export interface CourierUnsentReply {
  readonly chatId: string;
  /** Has Detailed view open on the reply, not at the place it was last left. */
  readonly showItNext: () => void;
}

/**
 * The bot chat whose conversation ends without what the bot last wrote
 * (`endsOnUnsentReply`), for the note at the conversation's end; `null` where
 * it ends on nothing left out.
 */
export const CourierUnsentReplyContext =
  createContext<CourierUnsentReply | null>(null);
