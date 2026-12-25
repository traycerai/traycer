import {
  createKeyedSeenStore,
  keyedSeen,
} from "@/lib/persist/keyed-seen-store";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";

/** Bounded, like every per-person seen record: the oldest person drops first. */
const BOT_CONFIRMS_SKIPPED_CAP = 500;

/** The two windows that ask before a bot goes, each with a choice of its own. */
export type BotLeaveWindow = "archive" | "delete";

/**
 * Who chose "Don't ask again" in the Archive or the Delete bot window, on this
 * device. That window no longer comes for them: the press does it at once.
 */
export const useBotRulesListStore = createKeyedSeenStore(
  persistKey(STORE_KEYS.botRulesListHidden),
  BOT_CONFIRMS_SKIPPED_CAP,
);

export function botConfirmSkipped(
  viewerUserId: string,
  window: BotLeaveWindow,
): boolean {
  const { seen } = useBotRulesListStore.getState();
  return keyedSeen(seen, viewerUserId, window);
}

export function skipBotConfirm(
  viewerUserId: string,
  window: BotLeaveWindow,
): void {
  useBotRulesListStore.getState().markSeen(viewerUserId, window);
}
