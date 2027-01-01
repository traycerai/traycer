import { useMemo } from "react";
import type { PrOwnerRef } from "@traycer/protocol/host/pr-schemas";
import { useEpicAgentNodeIds } from "@/lib/epic-selectors";
import { useHoldChats } from "@/hooks/chats/use-chat-lookups";

/**
 * The owners this epic can still resolve, dropping any whose node is gone.
 *
 * A PR's owner set is host-side state that can OUTLIVE its nodes: it is
 * projected from persisted worktree-binding rows, and whether a given host
 * cascades those rows on every node delete is a host-version fact this renderer
 * cannot assume - so a PR may keep naming chats the user removed months ago.
 * Keep filtering even after host fixes because existing rows persist.
 *
 * Filtered HERE rather than by having each chip render null, so everything
 * derived from the list stays true: the visible chips are real ones, `+N`
 * counts what the popover will actually list, the collection noun is decided by
 * owners that exist, and a CONTAINER can gate on the same set - the detail
 * card's headed "Agents" section would otherwise stand over empty space for
 * exactly the all-deleted case this filtering exists to clean up.
 *
 * Reads the epic projection, so every caller needs a session handle in scope
 * (`EpicSessionGate`) - see `PrOwnerBadges`.
 *
 * That handle is necessary but not sufficient, and a container gating on this
 * has to expect both. `OpenEpicState.chats` is the host's store-backed record
 * plane unioned with the doc's not-yet-swept residue, so against a live session
 * that has not yet been served `epic.listChatRecords` this returns EMPTY for
 * the same reason it does when every owner was deleted - and both times the
 * honest answer is the same, which is why they are not distinguished here.
 */
export function usePresentPrOwners(
  owners: readonly PrOwnerRef[],
): readonly PrOwnerRef[] {
  const namedChats = useMemo(
    () =>
      new Set(
        owners
          .filter((owner) => owner.ownerKind === "chat")
          .map((owner) => owner.ownerId),
      ),
    [owners],
  );
  useHoldChats(namedChats);
  const presentIds = useEpicAgentNodeIds();
  return useMemo(() => {
    const present = new Set(presentIds);
    const resolvable = owners.filter((owner) => present.has(owner.ownerId));
    // Identity-stable when nothing was dropped - the common case, and the one
    // where a fresh array would re-render every chip on every projection tick.
    return resolvable.length === owners.length ? owners : resolvable;
  }, [owners, presentIds]);
}
