import {
  useCourierViewChoice,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import type { Chat } from "../../../client";

/**
 * Whether the chat shows work notes and worker reports. A worker has no other
 * view; a bot and a thread follow the person's choice, then this phone's
 * default. Switch with the store's own `setCourierDetailedView`.
 */
export function useDetailed(chat: Chat): boolean {
  const choice = useCourierViewChoice(chat.id);
  const byDefault = useDefaultDetailedView();
  if (!canFocus(chat)) return true;
  return choice === null ? byDefault : choice === "detailed";
}

export function canFocus(chat: Chat): boolean {
  return chat.kind === "bot" || chat.kind === "thread";
}
