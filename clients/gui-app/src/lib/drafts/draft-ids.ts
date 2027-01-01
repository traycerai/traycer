import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { chatDraftKey, type ChatDraftAddress } from "./chat-draft-address";
import {
  allocateLandingDraftId,
  desktopLandingSends,
} from "@/lib/persist/landing-sends-port";

export function mintDraftId(): string {
  return uuidv4();
}

export function mintSendableComposerDraftId(): string {
  return desktopLandingSends() ? allocateLandingDraftId() : mintDraftId();
}

/**
 * Namespace for a start-page draft converted from the retired prompt stash:
 * the same stash entry converts to the same id in every window and every
 * replay of its import. Fixed forever.
 */
const STASH_DRAFT_NAMESPACE = "22de91b7-3075-4f7a-97a9-06bed7cf2c51";

/** The draft id a stash entry converts to. */
export function stashDraftId(stashId: string): string {
  return uuidv5(stashId, STASH_DRAFT_NAMESPACE);
}

export {
  LEGACY_COMPOSER_DRAFT_NAMESPACE,
  LEGACY_COMPOSER_DRAFT_ID_PREFIX,
  legacyComposerDraftId,
  migratedLegacyComposerDraftId,
  persistedComposerDraftId,
} from "@traycer-clients/shared/legacy-composer-draft-id";

export function interviewDraftBindingKey(
  address: ChatDraftAddress,
  blockId: string,
): string {
  // Escape U+0000. A literal NUL makes grep and ripgrep treat the file
  // as binary and can hide it from searches.
  return `${chatDraftKey(address)}\u0000${blockId}`;
}
