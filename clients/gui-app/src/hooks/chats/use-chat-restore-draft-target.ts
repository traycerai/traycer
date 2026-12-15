import { use, useMemo } from "react";
import {
  ChatOpeningDraftGateContext,
  RestoredComposerContext,
} from "@/components/chat/composer/restored-chat-composer-context";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import {
  useLandingDraftRetirements,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import {
  useComposerDraftProjection,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

/**
 * Where a prompt put back from outside the editor goes: the draft the tile's
 * own composer writes. Every restorer of a tile shares one, so a failed send,
 * a setup failure, a withdrawn opening and its follow-ups all land in the slot
 * the person is looking at.
 *
 * `resolve` is asked when a restore lands, never earlier. It answers `null`
 * while that composer takes no restore: an opening whose private draft writer
 * has not answered, a restored editor still opening, refused, or held off its
 * live slot, or one whose account, host, tab or tile has moved on. A restorer
 * then takes nothing, marks nothing handled and acknowledges nothing, and asks
 * again when the target changes. A confirmed restored editor answers with the
 * slot its opening resolves against the drafts as they stand then.
 */
export interface ChatRestoreDraftTarget {
  readonly resolve: () => ChatDraftAddress | null;
}

const WAITING: ChatRestoreDraftTarget = { resolve: () => null };

function sameTile(left: StartupChatTile, right: StartupChatTile): boolean {
  return (
    left.epicId === right.epicId &&
    left.chatId === right.chatId &&
    left.viewTabId === right.viewTabId &&
    left.tileInstanceId === right.tileInstanceId
  );
}

/**
 * The tile's target. A chat opening speaks for its composer before any
 * restored editor binds ({@link ChatOpeningDraftGateContext}): while its
 * private draft writer has not answered, is held or has lost its lifetime,
 * the session view's composer is read-only and nothing may land in the shared
 * plain row. Under a restored editor the target is decided the way
 * `ChatComposerInSlot` and `ChatLowerDock` decide which composer mounts, and
 * waits whenever the editor's tile or host does not match this one. Each
 * `resolve` asks again, live, whether the composer takes input and whether
 * the editor may still write (`mayConfirm`). The plain address is kept for a
 * composer positively known to be the tile's own, unscoped and writable: no
 * restored editor owns it, or one with no private writer.
 */
export function useChatRestoreDraftTarget(input: {
  readonly tile: StartupChatTile;
  readonly tabHostId: string;
  readonly servingHostId: string | undefined;
  /**
   * Whether the tile's composer takes a person's input now, read live: the
   * session's write refusal, a sandbox line replacing the composer, and the
   * pane's dispatch and migration authority.
   */
  readonly composerWritable: () => boolean;
}): ChatRestoreDraftTarget {
  const gate = use(ChatOpeningDraftGateContext);
  const owner = use(RestoredComposerContext);
  const { tabHostId, servingHostId, composerWritable } = input;
  const { epicId, chatId, viewTabId, tileInstanceId } = input.tile;
  return useMemo(() => {
    const tile = { epicId, chatId, viewTabId, tileInstanceId };
    const servedHere = (hostId: string): boolean =>
      hostId === tabHostId && hostId === servingHostId;
    if (
      gate !== null &&
      (!gate.writable || !sameTile(gate.tile, tile) || !servedHere(gate.hostId))
    )
      return WAITING;
    // Asked again at each restore: what the render saw can be gone by then.
    const writableNow = (): boolean =>
      composerWritable() && (gate === null || gate.mayWrite());
    if (owner === null)
      return {
        resolve: () => (writableNow() ? { epicId, chatId } : null),
      };
    const { binding } = owner;
    if (
      owner.pending ||
      owner.refused ||
      !owner.acceptsLiveSlot ||
      !sameTile(binding.tile, tile) ||
      !servedHere(binding.hostId)
    )
      return WAITING;
    const opening = binding.opening;
    return {
      resolve: () => {
        if (!writableNow() || !binding.mayConfirm()) return null;
        return opening === undefined
          ? { epicId, chatId }
          : opening.addressFor(useComposerDraftStore.getState().drafts);
      },
    };
  }, [
    chatId,
    composerWritable,
    epicId,
    gate,
    owner,
    servingHostId,
    tabHostId,
    tileInstanceId,
    viewTabId,
  ]);
}

/**
 * Moves whenever something main said that a refused restore depends on moves:
 * its projection of the drafts record, its landing view and ledger, and its
 * draft retirements. A restorer asks again on this, never on its own write or
 * rollback.
 */
export function useDraftRestoreRetryRevision(): string {
  const projection = useComposerDraftProjection((state) => state.revision);
  const displaced = useLandingSendStamps(
    (state) => state.view?.displacedDraftRevision ?? null,
  );
  const ledgerRead = useLandingSendStamps((state) => state.ledgerRead);
  const retirements = useLandingDraftRetirements((state) => state.revision);
  return `${projection}:${displaced}:${ledgerRead}:${retirements}`;
}
