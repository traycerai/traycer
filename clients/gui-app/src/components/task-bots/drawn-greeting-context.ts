import { createContext } from "react";

/**
 * When the fixed greeting drawn above the conversation was sent, or `null`
 * when none is drawn. The first message's day separator reads it.
 */
export const DrawnGreetingAtContext = createContext<number | null>(null);
