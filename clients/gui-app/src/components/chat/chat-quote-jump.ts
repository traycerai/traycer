import { createContext, use } from "react";
import type { QuoteJumpTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";

/**
 * How a reply's quote takes the reader to the message it answers, from inside
 * the chat tile it is drawn in: the tile's transcript jump
 * (`useChatTranscriptJumpStore`), the one find and the minimap use, so the
 * row is found, hydrated and landed on whether or not it is mounted.
 */
export interface ChatQuoteJump {
  readonly jump: (target: QuoteJumpTarget) => void;
  /** Whether the message is known to be gone, so the quote is only text. */
  readonly isGone: (target: QuoteJumpTarget) => boolean;
}

/** The tile's quote jump; `null` outside a chat tile, where a quote is only text. */
export const ChatQuoteJumpContext = createContext<ChatQuoteJump | null>(null);

export function useChatQuoteJump(): ChatQuoteJump | null {
  return use(ChatQuoteJumpContext);
}
