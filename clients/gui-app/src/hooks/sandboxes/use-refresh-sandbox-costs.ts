import {
  sandboxListReads,
  serverSandboxRow,
} from "@/hooks/sandboxes/sandbox-optimistic-press";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SandboxListResponse,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import { subscribeChatTurnCompletions } from "@/lib/chats/chat-turn-completions";
import { authUserQueryOptions } from "@/hooks/auth/use-auth-user-query";
import {
  sandboxCostsRefetchInterval,
  useCachedSandboxCosts,
  useSandboxCosts,
} from "@/hooks/sandboxes/use-sandbox-costs-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAuthService, useHostBinding } from "@/lib/host";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";

/**
 * What the awake burn depends on: which sandboxes exist, their states and
 * their frozen flags. A string, so the effect below depends on it by VALUE -
 * the list query hands out a new object on every refetch, and keying an
 * effect on that identity would invalidate on every liveness tick.
 */
function burnSignature(rows: readonly SandboxSummary[]): string {
  return rows
    .map((s) => `${s.id}:${s.state}:${s.frozen ? "f" : "t"}`)
    .sort()
    .join("|");
}

/**
 * The listed sandboxes whose cost row disagrees about being frozen, or "" when
 * none does. The cost answer carries each row's `frozen` as it was when it
 * was read, so a disagreement means the answer predates a freeze or a thaw.
 */
function frozenDisagreement(
  list: SandboxListResponse | null | undefined,
  costs: UserSandboxCost | null,
): string {
  if (list === null || list === undefined || costs === null) return "";
  const costFrozen = new Map(
    costs.sandboxes.map((row) => [row.sandboxId, row.frozen]),
  );
  return list.sandboxes
    .filter((s) => {
      const frozen = costFrozen.get(s.id);
      return frozen !== undefined && frozen !== s.frozen;
    })
    .map((s) => s.id)
    .sort()
    .join("|");
}

/**
 * The mounted instances of one half below, oldest first; the oldest one acts.
 * One owner however many surfaces mount it (the host list banner and the card
 * share a Settings screen on desktop; a phone shows the card without the
 * banner), so one change is one invalidation, one turn subscription and one
 * poll.
 */
interface OwnerRegistry {
  readonly mounted: symbol[];
  readonly listeners: Set<() => void>;
  /** Runs when the last mounted instance unmounts. */
  readonly onEmptied: (() => void) | null;
}

function createOwnerRegistry(onEmptied: (() => void) | null): OwnerRegistry {
  return { mounted: [], listeners: new Set(), onEmptied };
}

/**
 * The last row-set signature the observer's owner saw. Module-level, not per
 * instance: ownership passes between the banner and the card, and the
 * transition that matters most, the last row disappearing, can be the very
 * moment the card that owned it unmounts. Reset once no observer is mounted,
 * so a later mount starts from its first answer again.
 */
let lastObservedSignature: string | null = null;
let lastObservedRead: object | undefined;

/**
 * The frozen disagreement the observer's owner last saw. A refresh is asked
 * for only when a non-empty one differs from it, so a cost answer that still
 * disagrees once refetched (the cost route behind the list) is not asked for
 * again until the disagreement changes. Reset with the signature.
 */
let lastObservedDisagreement = "";

const observerOwners = createOwnerRegistry(() => {
  lastObservedSignature = null;
  lastObservedRead = undefined;
  lastObservedDisagreement = "";
});
const pollOwners = createOwnerRegistry(null);

function useIsOwner(registry: OwnerRegistry, description: string): boolean {
  const [id] = useState(() => Symbol(description));
  useEffect(() => {
    registry.mounted.push(id);
    notifyOwnerChanged(registry);
    return () => {
      const index = registry.mounted.indexOf(id);
      if (index !== -1) registry.mounted.splice(index, 1);
      if (registry.mounted.length === 0) registry.onEmptied?.();
      notifyOwnerChanged(registry);
    };
  }, [registry, id]);
  const subscribe = useCallback(
    (listener: () => void) => {
      registry.listeners.add(listener);
      return () => {
        registry.listeners.delete(listener);
      };
    },
    [registry],
  );
  const currentOwner = useCallback(
    (): symbol | null => registry.mounted[0] ?? null,
    [registry],
  );
  return useSyncExternalStore(subscribe, currentOwner, currentOwner) === id;
}

function notifyOwnerChanged(registry: OwnerRegistry): void {
  for (const listener of registry.listeners) listener();
}

/**
 * The event half of keeping the sandbox cost view and the balance live, on
 * the pattern of `useRefreshCreditsOnTraycerTurn`: it invalidates both when a
 * Traycer turn completes (it spent credits) and when a sandbox appears,
 * changes state, freezes or disappears (the burn moved). Those changes are
 * seen through the sandbox list, which the directory's existing liveness
 * tick already refreshes.
 *
 * A freeze or a thaw is judged against the cost answer itself, not only
 * against the list this watcher saw before: a row set seen for the first
 * time is a baseline, yet the cost answer may already be older than a freeze
 * in it.
 *
 * It fetches no cost itself, only reads the last answer, so it is mounted
 * where the row set is watched whatever its size: the host list's banner
 * wrapper, which stays mounted when the last sandbox goes, and the card. The
 * cost view and the balance otherwise refetch on window focus, like the
 * credits card.
 */
export function useSandboxCostsObserver(): void {
  const isOwner = useIsOwner(observerOwners, "sandbox-costs-observer");
  const queryClient = useQueryClient();
  // Through the nullable binding, as `useSandboxList` reads it: this half is
  // mounted by the host list whatever its size, including on a surface with
  // no host runtime, where no list can load and there is nothing to observe.
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const list = useSandboxList().data;
  const read =
    list === null || list === undefined
      ? undefined
      : sandboxListReads.get(list);
  const signature = burnSignature(
    list?.sandboxes.map((row) => serverSandboxRow(row)) ?? [],
  );
  const disagreement = frozenDisagreement(list, useCachedSandboxCosts());

  useEffect(() => {
    if (!isOwner || auth === null) return undefined;
    return subscribeChatTurnCompletions((completion) => {
      if (completion.harnessId !== "traycer") return;
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.user(auth),
      });
    });
  }, [isOwner, queryClient, auth]);

  useEffect(() => {
    if (!isOwner || auth === null) return;
    const previous = lastObservedSignature;
    const newRead = read === undefined || read !== lastObservedRead;
    if (newRead) {
      lastObservedSignature = signature;
      lastObservedRead = read;
    }
    const previousDisagreement = lastObservedDisagreement;
    lastObservedDisagreement = disagreement;
    // The first answer is the queries' own first fetch, not a change; nor is
    // the first sandbox appearing, whose cost view mounts and fetches then.
    // The last one going (non-empty to empty) IS a change.
    const rowsChanged =
      newRead && previous !== null && previous !== "" && previous !== signature;
    const costsBehind =
      disagreement !== "" && disagreement !== previousDisagreement;
    if (!rowsChanged && !costsBehind) return;
    refreshSandboxCostQueries(queryClient, sandboxQueryKeys.costsAll());
    void queryClient.invalidateQueries({ queryKey: authQueryKeys.user(auth) });
  }, [isOwner, signature, disagreement, queryClient, auth, read]);
}

/**
 * The poll half: the balance polls on the cost view's rule
 * (`sandboxCostsRefetchInterval`), every minute while any sandbox accrues
 * (awake or only its storage), while a row is frozen, or while the cost read
 * is failing. With nothing changing state and no turn completing, no event
 * would refresh it. An observer of the shared credits query, from the owner
 * only, so there is one poll however many surfaces mount this.
 *
 * It reads the cost view, so it is mounted only where a sandbox exists: a
 * user with no sandboxes reads no cost.
 */
export function useSandboxBalancePoll(): void {
  const isOwner = useIsOwner(pollOwners, "sandbox-balance-poll");
  const auth = useAuthService();
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const costsQuery = useSandboxCosts();
  useQuery({
    ...authUserQueryOptions(auth, signedIn && isOwner, userId),
    refetchInterval: sandboxCostsRefetchInterval(
      costsQuery.data ?? null,
      costsQuery.isError,
    ),
    refetchIntervalInBackground: false,
  });
}

/**
 * Both halves, for a surface that shows the figures itself (the card, which a
 * phone shows with no banner above it). Safe to mount anywhere: each half
 * acts from its oldest mounted instance only.
 */
export function useRefreshSandboxCosts(): void {
  useSandboxCostsObserver();
  useSandboxBalancePoll();
}
