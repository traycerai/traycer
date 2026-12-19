import {
  COMPOSER_DRAFTS_KEY,
  NEW_CONVERSATION_DRAFTS_KEY,
} from "@traycer-clients/shared/draft-entry-operations";
import { desktopDraftImages } from "@/lib/composer/draft-images-bridge";
import { registerExtraImageRootSource } from "@/lib/composer/landing-image-budget";
import { draftsServedByMainProcess } from "@/lib/persist/desktop-drafts";
import {
  composerCanvasAnnotationsKey,
  persistKey,
  recordMapStoragePrefix,
  retiredComposerCanvasAnnotationsKey,
  STORE_KEYS,
} from "@/lib/persist/keys";

const HASHES = /[0-9a-f]{64}/g;

const PHONE_TASK_DRAFT_LOCAL_KEYS = [
  COMPOSER_DRAFTS_KEY,
  NEW_CONVERSATION_DRAFTS_KEY,
  persistKey(STORE_KEYS.composerDraft),
] as const;

const PHONE_TASK_DRAFT_SESSION_KEYS = [
  composerCanvasAnnotationsKey("session"),
  retiredComposerCanvasAnnotationsKey("session"),
] as const;

function addHexHashesFromText(text: string | null, into: Set<string>): void {
  if (text === null) return;
  for (const match of text.matchAll(HASHES)) into.add(match[0]);
}

/**
 * Adds every 64-hex run in this origin's localStorage and this window's
 * sessionStorage, keys and values, to `into`. Rows another window wrote are
 * there whether or not this window's stores have read them, so this is what
 * roots them. Over-matching only keeps bytes. Throws when storage cannot be
 * read.
 */
export function addStoredImageHashes(into: Set<string>): void {
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null) continue;
      addHexHashesFromText(key, into);
      addHexHashesFromText(storage.getItem(key), into);
    }
  }
}

/**
 * Raw phone/web storage roots for per-account task drafts (every account's
 * stamped rows, unclaimed pre-update rows, retired composer rows, and window
 * canvas sidecars). Runs without decoding other accounts' drafts and lets
 * storage read errors propagate so GC/budget hold via
 * `LandingImageRootsUnreadableError`.
 */
function phoneTaskDraftStoredImageHashes(): ReadonlyArray<string> {
  if (
    draftsServedByMainProcess() ||
    desktopDraftImages() !== null ||
    typeof window === "undefined"
  )
    return [];
  const hashes = new Set<string>();
  const local = window.localStorage;
  for (const key of PHONE_TASK_DRAFT_LOCAL_KEYS) {
    addHexHashesFromText(local.getItem(key), hashes);
  }
  const composer = recordMapStoragePrefix(COMPOSER_DRAFTS_KEY);
  const newChat = recordMapStoragePrefix(NEW_CONVERSATION_DRAFTS_KEY);
  for (let index = 0; index < local.length; index += 1) {
    const key = local.key(index);
    if (key !== null && (key.startsWith(composer) || key.startsWith(newChat))) {
      addHexHashesFromText(local.getItem(key), hashes);
    }
  }
  const session = window.sessionStorage;
  for (const key of PHONE_TASK_DRAFT_SESSION_KEYS) {
    addHexHashesFromText(session.getItem(key), hashes);
  }
  return [...hashes];
}

let phoneTaskDraftRootsRegistered = false;

/**
 * Register the raw phone/web task-draft storage root source once. Called from
 * `landing-image-gc.ts` (for cold start before any draft store loads) and from
 * `draft-owner.ts`.
 */
export function registerPhoneTaskDraftImageRootSource(): void {
  if (phoneTaskDraftRootsRegistered) return;
  phoneTaskDraftRootsRegistered = true;
  registerExtraImageRootSource({
    hashes: phoneTaskDraftStoredImageHashes,
  });
}
