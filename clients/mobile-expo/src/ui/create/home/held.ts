import { useSyncExternalStore } from "react";
import { KeptByDraft } from "../drafts/kept";
import type { Launch } from "../launch";

/**
 * A Send whose answer never came. The task may exist, so only the same launch
 * may be sent again. It is kept on the phone until the computer has answered.
 */
export interface HeldLaunch {
  readonly launch: Launch;
  readonly message: string;
}

const held = new KeptByDraft<HeldLaunch>("lab.launch.");

export function holdLaunch(row: HeldLaunch) {
  held.set(row.launch.draftId, row);
}

export function settleLaunch(draftId: string) {
  held.drop(draftId);
}

/** The unanswered Send of this person on a draft, or null. */
export function useHeldLaunch(
  draftId: string,
  userId: string | null,
): HeldLaunch | null {
  const row = useSyncExternalStore(held.subscribe, () => held.get(draftId));
  const sender = row?.launch.opening.sender;
  return sender?.type === "user" && sender.userId === userId ? row : null;
}
