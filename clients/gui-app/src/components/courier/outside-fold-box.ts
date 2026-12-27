import { createContext, use } from "react";
import type { OutsideFoldBox } from "@/stores/chats/transcript-list-rows";

/** The open fold's box an item is drawn in, `null` for one drawn on its own. */
export const OutsideFoldBoxContext = createContext<OutsideFoldBox | null>(null);

export function useOutsideFoldBox(): OutsideFoldBox | null {
  return use(OutsideFoldBoxContext);
}
