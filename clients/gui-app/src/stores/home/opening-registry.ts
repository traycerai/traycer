import { createContext } from "react";
import { createStore } from "zustand/vanilla";
import type { OpeningConversation } from "./opening-conversation";

export const PendingTaskHosted = createContext(false);

// A create acknowledgement can precede both the editor and the first rendered
// row. Keep only the presentation across the tab replacement, never the draft
// runtime, retry callback or a second copy of the send request.
export const openingConversations = createStore<
  ReadonlyMap<string, OpeningConversation>
>(() => new Map());

export function openingFor(
  tabId: string | null,
  epicId: string,
  chatId: string,
): OpeningConversation | undefined {
  if (tabId === null) return undefined;
  const opening = openingConversations.getState().get(tabId);
  if (
    opening?.destination.epicId === epicId &&
    opening.destination.chatId === chatId
  )
    return opening;
  return undefined;
}
