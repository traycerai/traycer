import { createContext, useContext } from "react";

/**
 * Inside the tile the phone's header is drawn for, that tile's chat: the
 * task's panel drawer holds its Detailed view switch. `null` in every other
 * tile, whose chat keeps its own eye.
 */
export const MobileHeaderChatContext = createContext<string | null>(null);

export function useMobileHeaderChatId(): string | null {
  return useContext(MobileHeaderChatContext);
}
