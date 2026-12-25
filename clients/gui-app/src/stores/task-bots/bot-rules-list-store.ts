import {
  createKeyedSeenStore,
  keyedSeen,
  type SeenRecord,
} from "@/lib/persist/keyed-seen-store";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";

/** Bounded, like every per-person seen record: the oldest person drops first. */
const BOT_RULES_LIST_HIDDEN_CAP = 500;

/** The archive and delete windows share one choice. */
const BOT_RULES_LIST = "archive-and-delete";

/**
 * Who chose "Don't ask again" under the list of what a bot's archive or
 * delete removes, on this device. Both windows still ask, and still say how
 * much is removed.
 */
export const useBotRulesListStore = createKeyedSeenStore(
  persistKey(STORE_KEYS.botRulesListHidden),
  BOT_RULES_LIST_HIDDEN_CAP,
);

export function botRulesListHidden(
  seen: SeenRecord,
  viewerUserId: string,
): boolean {
  return keyedSeen(seen, viewerUserId, BOT_RULES_LIST);
}

export function hideBotRulesList(viewerUserId: string): void {
  useBotRulesListStore.getState().markSeen(viewerUserId, BOT_RULES_LIST);
}
