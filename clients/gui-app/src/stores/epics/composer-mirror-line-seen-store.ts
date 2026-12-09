import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  createKeyedSeenStore,
  keyedSeen,
  type SeenRecord,
} from "@/lib/persist/keyed-seen-store";

/**
 * The tasks whose mirror line each person has seen ("once per task"), keyed by
 * viewer and epic, valued by when it was seen. Machine-local, like the feature
 * announcements: one more showing on another device is the cost of not syncing
 * a hint. Capped, oldest out, so a person who works in many tasks does not grow
 * it without bound. Each mark is one member operation the main process applies
 * to the live record, the cap included.
 */
export const COMPOSER_MIRROR_LINE_SEEN_CAP = 500;

export const useComposerMirrorLineSeenStore = createKeyedSeenStore(
  persistKey(STORE_KEYS.composerMirrorLineSeen),
  COMPOSER_MIRROR_LINE_SEEN_CAP,
);

export function composerMirrorLineSeen(
  seen: SeenRecord,
  viewerUserId: string,
  epicId: string,
): boolean {
  return keyedSeen(seen, viewerUserId, epicId);
}
