import { useEffect } from "react";
import type { Chat, Task } from "../../../client";
import { toast } from "../../parts";
import type { Navigator } from "../../shell/navigator";

/** A task a Send created. */
export interface Landed {
  readonly task: Task;
  readonly chat: Chat;
  readonly hostId: string | null;
  /** The person was still on the start page with this draft. */
  readonly watched: boolean;
}

let onScreen: string | null = null;

/** Marks a draft as the one the person has in front of them. */
export function useOnScreen(draftId: string) {
  useEffect(() => {
    onScreen = draftId;
    return () => {
      if (onScreen === draftId) onScreen = null;
    };
  }, [draftId]);
}

export function isOnScreen(draftId: string): boolean {
  return onScreen === draftId;
}

/** Opens a new task, or offers it to a person who has moved on. */
export function openLanded(
  navigator: Navigator,
  servingHostId: string | null,
  { task, chat, hostId, watched }: Landed,
) {
  const target =
    hostId === null || hostId === servingHostId
      ? chat
      : { ...chat, remoteHostId: hostId };
  const show = () => navigator.openChat(task, target, null);
  if (watched) show();
  else
    toast({
      message: "Task created in the background.",
      tone: "success",
      action: { label: "Open", onPress: show },
    });
}
