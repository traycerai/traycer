import { useMemo } from "react";
import type {
  PrBaseCoordinates,
  PrLightItem,
} from "@traycer/protocol/host/pr-schemas";
import type { WorktreeBindingOwnerKind } from "@traycer/protocol/host/worktree-schemas";
import type { WorktreePrReference } from "@/components/worktree/worktree-pr-metadata-model";
import { ownerPrReferences } from "@/components/worktree/worktree-pr-metadata-model";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostStreamClientFor } from "@/hooks/host/use-host-stream-client-for";
import {
  usePrListSubscriptionForClient,
  type PrListSubscriptionResult,
} from "@/hooks/pr/use-pr-list-subscription";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  useStreamComputerNeededFor,
  useStreamMethodSupportFor,
} from "@/lib/host/stream-runtime-context";

interface OwnerPrListArgs {
  readonly hostId: string;
  readonly epicId: string;
  readonly ownerId: string;
  readonly ownerKind: WorktreeBindingOwnerKind;
  readonly enabled: boolean;
}

export interface OwnerListPrReferencesResult {
  readonly references: readonly WorktreePrReference[];
  readonly isPending: boolean;
  readonly error: boolean;
  readonly sendRefresh: () => void;
}

/**
 * The single owner-association view used by chat UI. Membership comes from
 * `pr.subscribeListForEpic` - the same host projection that feeds the PR
 * sidebar - while the transport is pinned to the owner's host rather than the
 * app-wide effective host.
 */
export function useOwnerListPrReferences(
  args: OwnerPrListArgs,
): OwnerListPrReferencesResult {
  const { subscription, methodSupport } = useOwnerHostPrList(args);
  const references = useMemo(
    () =>
      ownerPrReferences(
        subscription.data?.items ?? [],
        args.ownerId,
        args.ownerKind,
      ),
    [subscription.data?.items, args.ownerId, args.ownerKind],
  );
  return {
    references,
    isPending: methodSupport !== "unsupported" && subscription.isPending,
    error: subscription.error !== null,
    sendRefresh: subscription.sendRefresh,
  };
}

/**
 * The epic's PR list stream, pinned to the owner's host rather than the
 * app-wide effective host.
 */
function useOwnerHostPrList(args: OwnerPrListArgs): {
  readonly subscription: PrListSubscriptionResult;
  readonly methodSupport: StreamMethodSupport | null;
} {
  const resolvedTarget = useHostDirectoryEntryForHostId(args.hostId);
  const target = args.enabled ? resolvedTarget : null;
  const auth = useStreamAuthRevalidator();
  const client = useHostStreamClientFor(target, auth);
  const methodSupport = useStreamMethodSupportFor(
    client,
    "pr.subscribeListForEpic",
  );
  const computerNeeded = useStreamComputerNeededFor(
    client,
    "pr.subscribeListForEpic",
  );
  const subscription = usePrListSubscriptionForClient({
    hostId: args.hostId,
    epicId: args.epicId,
    mode: "background",
    enabled: args.enabled && methodSupport !== "unsupported" && !computerNeeded,
    client,
  });
  return { subscription, methodSupport };
}

export type OwnerPrItem = PrLightItem & {
  readonly prUrl: string;
  readonly base: PrBaseCoordinates;
};

/**
 * The full rows of the PRs associated with one owner, from the same stream as
 * {@link useOwnerListPrReferences}: one row per PR URL, base coordinates
 * known, in the stream's order. Null while the first list is pending.
 */
export function useOwnerPrItems(
  args: OwnerPrListArgs,
): ReadonlyArray<OwnerPrItem> | null {
  const { subscription, methodSupport } = useOwnerHostPrList(args);
  const pending =
    args.enabled &&
    methodSupport !== "unsupported" &&
    subscription.data === null &&
    subscription.error?.isFatal !== true;
  const items = args.enabled ? subscription.data?.items : undefined;
  return useMemo(() => {
    if (pending) return null;
    const seenUrls = new Set<string>();
    return (items ?? []).filter((item): item is OwnerPrItem => {
      if (item.base === null || item.prUrl === null) return false;
      if (seenUrls.has(item.prUrl)) return false;
      const owned = item.owners.some(
        (owner) =>
          owner.ownerId === args.ownerId && owner.ownerKind === args.ownerKind,
      );
      if (owned) seenUrls.add(item.prUrl);
      return owned;
    });
  }, [items, pending, args.ownerId, args.ownerKind]);
}
