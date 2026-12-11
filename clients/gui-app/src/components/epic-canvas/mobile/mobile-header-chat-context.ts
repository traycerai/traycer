import { createContext, useContext } from "react";

/**
 * Inside the tile the phone's header is drawn for, that tile's chat: the
 * header's menu holds its Detailed view switch. `null` in every other tile,
 * whose own controls carry the switch.
 */
export const MobileHeaderChatContext = createContext<string | null>(null);

export function useMobileHeaderChatId(): string | null {
  return useContext(MobileHeaderChatContext);
}
