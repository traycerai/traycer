import { useEffect, useRef } from "react";
import { toastRepointedStagingReset } from "@/lib/composer/repointed-staging-toast";
import {
  anyHostHasStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

/**
 * A staged branch or worktree names refs of the host it was chosen on, so it
 * ends, with a notice, when a composer's host changes by itself: whichever
 * tier answered before and answers now. A pick is no such move: each host
 * keeps what was staged on it. The chosen folders stay.
 */
export function useStagingResetOnMove(input: {
  readonly stagingKey: WorktreeStagingKey;
  readonly hostLabelFor: (hostId: string | null) => string;
  /** The caller named the host: it moves only as the person releases it. */
  readonly named: boolean;
  /** The host picked, whether or not it can serve. */
  readonly selection: string | null;
  readonly resolvedHostId: string | null;
  /** A staged sandbox takes the send: the composer has no host to move from. */
  readonly stagedAhead: boolean;
}): void {
  const { stagingKey, hostLabelFor, named, selection } = input;
  const resolvedHostId = input.stagedAhead ? null : input.resolvedHostId;
  const last = useRef({ hostId: resolvedHostId, selection });
  useEffect(() => {
    if (resolvedHostId === null) return;
    const previous = last.current;
    last.current = { hostId: resolvedHostId, selection };
    if (
      named ||
      previous.hostId === null ||
      previous.hostId === resolvedHostId ||
      (selection === resolvedHostId && selection !== previous.selection)
    )
      return;
    // At `clearForAllHosts`'s breadth: the slot can hold a choice made on yet
    // another host, and the clear drops that too.
    const hadStagedIntent = anyHostHasStagedWorktreeIntent(stagingKey);
    useWorktreeIntentStagingStore.getState().clearForAllHosts(stagingKey);
    if (hadStagedIntent)
      toastRepointedStagingReset(hostLabelFor(resolvedHostId));
  }, [hostLabelFor, named, resolvedHostId, selection, stagingKey]);
}
