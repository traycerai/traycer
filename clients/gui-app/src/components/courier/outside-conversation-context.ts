import { createContext, use } from "react";

export const OutsideConversationContext = createContext(false);

export function useOutsideConversation(): boolean {
  return use(OutsideConversationContext);
}
