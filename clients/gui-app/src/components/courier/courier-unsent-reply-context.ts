import { createContext } from "react";

/**
 * The bot chat whose conversation ends without what the bot last wrote
 * (`endsOnUnsentReply`), for the note at the conversation's end; `null` where
 * it ends on nothing left out.
 */
export const CourierUnsentReplyContext = createContext<string | null>(null);
