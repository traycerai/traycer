import { use, useMemo } from "react";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import {
  useLandingDraftRetirements,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { useComposerDraftProjection } from "@/stores/composer/composer-draft-store";

/**
 * Where a prompt put back from outside the editor goes: the draft the tile's
 * own composer writes. Every restorer of a tile shares one, so a failed send,
 * a setup failure, a withdrawn opening and its follow-ups all land in the slot
 * the person is looking at.
 *
 * `resolve` is asked when a restore lands, never earlier. It answers `null`
 * while that composer takes no restore: one that takes no input now, a
 * restored editor still opening, refused, or held off its live slot, or one
 * whose account, host, tab or tile has moved on. A restorer then takes
 * nothing, marks nothing handled and acknowledges nothing, and asks again
 * when the target changes.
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
 * The tile's target: its chat's draft. Under a restored editor it is decided
 * the way `ChatComposerInSlot` and `ChatLowerDock` decide which composer
 * mounts, and waits whenever the editor's tile or host does not match this
 * one. Each `resolve` asks again, live, whether the composer takes input and
 * whether the editor may still write (`mayConfirm`).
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
  const owner = use(RestoredComposerContext);
  const { tabHostId, servingHostId, composerWritable } = input;
  const { epicId, chatId, viewTabId, tileInstanceId } = input.tile;
  return useMemo(() => {
    const tile = { epicId, chatId, viewTabId, tileInstanceId };
    // Asked again at each restore: what the render saw can be gone by then.
    if (owner === null)
      return {
        resolve: () => (composerWritable() ? { epicId, chatId } : null),
      };
    const { binding } = owner;
    if (
      owner.pending ||
      owner.refused ||
      !owner.acceptsLiveSlot ||
      !sameTile(binding.tile, tile) ||
      binding.hostId !== tabHostId ||
      binding.hostId !== servingHostId
    )
      return WAITING;
    return {
      resolve: () =>
        composerWritable() && binding.mayConfirm() ? { epicId, chatId } : null,
    };
  }, [
    chatId,
    composerWritable,
    epicId,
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
