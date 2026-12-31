import { createContext } from "react";

/**
 * Whether the message a quote is in is shown whole. Quotes folded together
 * open with it, so a find match that opens the message reaches their words.
 */
export const QuoteExpansionContext = createContext<{
  readonly expanded: boolean;
  readonly setExpanded: (expanded: boolean) => void;
} | null>(null);
