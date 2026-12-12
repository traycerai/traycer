import {
  committedPinForRefresh,
  protectPinForRefresh,
} from "@/lib/epics/open-task-pin-reading";
import {
  OPEN_TASK_READ_TAG,
  openTaskContextReadKey,
  taskContextsKeyAsksFor,
} from "@/lib/query-keys/host-query-keys";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { accountWideAnswerer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useMemo } from "react";
import {
  hashKey,
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import {
  useMutationStateOf,
  selectMutationVariables,
  selectMutationContext,
} from "@/hooks/use-mutation-state-of";
import { useHostMutation } from "@/hooks/host/use-host-query";
import {
  useHostBinding,
  useHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useCallback } from "react";
import { toastFromHostError } from "@/lib/host-error-toast";
import { toastIndeterminateHostWrite } from "@/lib/owner-host-write-error-toast";
import { isUntoldSaveFailure } from "@/lib/environment/settings-save-follow";
import {
  cloudEpicTasksQueryKeyMatchesScope,
  type CloudEpicTasksCacheScope,
  epicPinReadingQueryKeyMatchesScope,
  epicTaskContextsQueryKeyMatchesScope,
  setEpicPinnedInCloudTaskCaches,
  setEpicPinnedInTaskContextsCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { cloudQueryKeys, epicMutationKeys } from "@/lib/query-keys";
import {
  resetCloudEpicTasksPagesForScope,
  setCloudEpicTasksPagePinned,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { historyPinUnavailableTooltip } from "@/components/epics/history-pin-availability";
import { negotiatedSetPinnedServesLocalHome } from "@/lib/epic-pin-admission";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { noteHistoryConfirmedWrite } from "@/lib/view-replica/history-replica";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { toast } from "sonner";
import { readHostServingDecision } from "@/lib/host/serving-decision";

/**
 * Thrown from `onMutate` when the session holds no cloud verdict at dispatch
 * AND the write is not the local-home one carved out below.
 *
 * Every surface that dispatches this (the desktop History row, the mobile
 * action tray, the tab strip and its Undo toast) admits the control from a
 * RENDER-time verdict. A control rendered while verified and activated after
 * a demotion, or an Undo toast outliving the click, would otherwise spend a
 * cloud capability on a bearer the cloud stopped vouching for; the host
 * connection carries no renderer verdict of its own. Gated in the one
 * mutation every consumer shares, so no consumer can omit it. Same shape as
 * the comment writes' `COMMENT_WRITE_UNAUTHORIZED_MESSAGE`.
 *
 * THIS USED TO SAY `epic.setPinned` IS CLOUD-ONLY. It no longer is. On
 * `@1.1` the host's pin resolver admits a local-homed epic on the local
 * `epicHomeVerdict` alone and returns before it builds any cloud header, so a
 * pin on such an epic spends NO cloud capability and refusing it without a
 * verdict would deny an offline or free-tier user a write their own machine
 * can serve. {@link isLocalHomePinExempt} is that carve-out, and it is
 * deliberately narrow: it needs BOTH the caller's local-home fact and a `@1.1`
 * negotiation re-read at dispatch, so a cloud-homed row, or a host that rolled
 * back to `@1.0` since the control rendered, still meets the gate.
 */
export const EPIC_PIN_UNAUTHORIZED_MESSAGE =
  "pin refused: the session holds no cloud verdict";

interface SetEpicPinnedMutationContext {
  readonly interrupted: Map<Query, boolean | undefined>;
  readonly hostId: string | null;
  readonly userId: string | null;
}

export interface SetEpicPinnedVariables {
  readonly epicId: string;
  readonly pinned: boolean;
  /**
   * The host to dispatch on: the EPIC's host for a local-homed epic, `null` to
   * follow the window's.
   *
   * It has to be here, in the variables, rather than a parameter of the hook.
   * The pin is dispatched from surfaces that hold several epics on several hosts
   * behind ONE hook instance - the tab strip's menu, and the Undo action on the
   * toast that outlives the row's menu entirely - so a host bound at hook level
   * would be one machine's answer for all of them, and moving the hook per-row
   * would take Undo down with the row. `useHostMutation` accepts a function for
   * `client`, so the host can be resolved per dispatch from this field, and the
   * Undo closure carries it the same way it already carries `isLocalHome`.
   *
   * Why it must be the epic's host and not any host: the resolver's local arm
   * asks `epicHomeVerdict(epicId)` on WHICHEVER host receives the call. Sent
   * elsewhere, that host has no such local epic, the verdict is not local, and
   * the request falls to the cloud arm - a cloud write for an epic the cloud has
   * no row for. Stripped by `mapVariables`; never reaches the wire.
   */
  readonly hostId: string | null;
  /**
   * Whether this epic is durable on the serving host's disk rather than in the
   * cloud - the caller's own reading, from the same `HistoryItem` /
   * `TaskPinnedState` the control rendered from.
   *
   * Taken from the caller rather than re-derived here on purpose: the render
   * decided availability from this fact, and a second derivation at dispatch
   * is how the two come to disagree. It is stripped by `mapVariables` and
   * never reaches the wire - the host reads durability from its own
   * `epicHomeVerdict`, and a client-asserted home would be a claim it has no
   * business trusting.
   */
  readonly isLocalHome: boolean;
}

/**
 * Personal, default-host-scoped history pin mutation.
 *
 * Optimistic by design (the justified response-equals-state case: the RPC's
 * `{ pinned }` response is exactly the bit the request wrote): `onMutate`
 * flips the row in the scoped first-page query cache and in every retained
 * "Show more" tail so the toggle renders instantly, and `onError` restores
 * the previous state with the inverse patch (each row's control is disabled
 * while its own mutation is pending, so the pre-mutate state is exactly the
 * opposite bit) plus the error toast.
 *
 * `onSuccess` then reconciles in the background: a pin reorders rows across
 * server page boundaries, which makes every retained pagination cursor
 * stale (a later "Show more" against an old cursor could silently skip
 * rows), so the scope's tails are reset - rejecting in-flight ones via the
 * generation guard - and the active first page refetches with no pending UI
 * while the optimistic state keeps rendering.
 */
export function useEpicSetPinned() {
  const followingClient = useHostClient();
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  // Resolved PER DISPATCH from `variables.hostId`. `useHostMutation` takes
  // either a client or a function of the variables, which is what lets one hook
  // instance serve rows on different machines - see the field's own doc for why
  // binding a host at hook level cannot work here.
  const clientForVariables = useCallback(
    (variables: SetEpicPinnedVariables) =>
      variables.hostId === null
        ? followingClient
        : resolveNamedHostClient(binding, variables.hostId),
    [binding, followingClient],
  );
  // Generics spelled out because `SetEpicPinnedVariables` is WIDER than the
  // request schema - `isLocalHome` is a dispatch-side fact `mapVariables`
  // strips. `TVariables` otherwise defaults to the request shape, and the
  // widening would only surface as an error on `onMutate`'s annotation. Same
  // shape as `useProvidersCancelModelProviderAuth`.
  return useHostMutation<
    HostRpcRegistry,
    "epic.setPinned",
    SetEpicPinnedMutationContext,
    SetEpicPinnedVariables
  >({
    client: clientForVariables,
    method: "epic.setPinned",
    // `isLocalHome` is a DISPATCH-side fact, not a request field: the wire
    // shape stays `{ epicId, pinned }` exactly as the schema declares it.
    mapVariables: ({ epicId, pinned }) => ({ epicId, pinned }),
    options: {
      mutationKey: epicMutationKeys.setPinned(),
      onMutate: async (
        variables: SetEpicPinnedVariables,
      ): Promise<SetEpicPinnedMutationContext> => {
        // The host the request is ACTUALLY going to, resolved through the same
        // function the dispatch resolves it with. That is the point of doing it
        // here rather than reading the window's active host: the admission gate,
        // the optimistic patch's scope and the request now cannot disagree about
        // which machine they mean. Before this they could, and the gate was the
        // one that mattered - it asked whether the WINDOW's host negotiated
        // `@1.1` and then admitted a write that went to it for an epic it did
        // not own.
        const dispatchClient = clientForVariables(variables);
        // The NAMED host first, for the same reason `useEpicRecordViewed`
        // gives: an id-pinned requester answers `null` while its row is
        // unresolved, `useHostMutation` awaits this callback before it
        // dispatches, and a row landing in that gap would let the request go
        // out under a context with no host - skipping the optimistic patch
        // and the invalidation for a pin that happened.
        const hostId =
          variables.hostId ?? dispatchClient?.getActiveHostId() ?? null;
        // Before the optimistic patch: a refused dispatch reaches `onError`
        // with no context, and the inverse patch must have nothing to undo.
        if (!epicPinDispatchAdmitted(variables, hostId)) {
          throw new Error(EPIC_PIN_UNAUTHORIZED_MESSAGE);
        }
        const userId = dispatchClient?.getRequestContextUserId() ?? null;
        const interrupted = new Map<Query, boolean | undefined>();
        if (userId !== null) {
          await cancelInFlightTaskContextsReads(
            interrupted,
            queryClient,
            userId,
            variables.epicId,
          );
        }
        if (hostId !== null && userId !== null) {
          applyPinnedPatch(
            queryClient,
            { hostId, userId },
            variables.epicId,
            variables.pinned,
          );
        }
        return { hostId, userId, interrupted };
      },
      onSuccess: async (
        _response,
        variables: SetEpicPinnedVariables,
        ctx: SetEpicPinnedMutationContext,
      ) => {
        if (ctx.hostId === null || ctx.userId === null) return;
        const scope = { hostId: ctx.hostId, userId: ctx.userId };
        // A cached History page from before this pin would put the old bit
        // back on the next cold open.
        noteHistoryConfirmedWrite(ctx.userId);
        // A computer pin patches `epic.getTaskContexts` instead of
        // invalidating it: a refetch there is a cloud batch of up to 50 ids. A
        // read that was issued before the write and lands after it would put
        // the pre-write bit back, with `staleTime: Infinity` keeping it. The
        // tab menu's retry makes that read likely rather than theoretical.
        // Cancel whatever is still in flight, then re-apply the committed bit
        // over anything that already landed during the write.
        //
        // On EVERY host's cache for this user, matching the cancel's reach: a
        // pin is one bit per user and epic whichever host answered it, a
        // task-contexts key carries its host, and with `staleTime: Infinity` a
        // copy this missed would render the pre-write bit until its key
        // changed. Here and not in the optimistic patch, deliberately: its
        // `onError` rollback INVERTS the bit, which is only right where the
        // pre-write bit was the opposite - true of the rendered source, not of
        // another host's copy - whereas this is the committed bit. A host
        // that never resolved the epic holds no `found` row, and the patch
        // touches only `found` rows.
        await cancelInFlightTaskContextsReads(
          ctx.interrupted,
          queryClient,
          ctx.userId,
          variables.epicId,
        );
        setEpicPinnedInTaskContextsCaches(
          queryClient,
          { hostId: null, userId: ctx.userId },
          variables.epicId,
          variables.pinned,
        );
        // The one read neither step above can reach: a FIRST fetch still in
        // flight, holding no data to patch and deliberately not cancelled by
        // the helper. It was requested before the write committed, so it is
        // restarted rather than awaited - see the helper for why a plain
        // refetch cannot do this.
        await restartInFlightFirstTaskContextsReads(
          queryClient,
          ctx.userId,
          ctx.hostId,
          variables,
        );
        const windowContexts =
          ctx.hostId === POOL_HOST_ID
            ? windowComputerPinContexts(
                followingClient,
                ctx.userId,
                variables.epicId,
              )
            : null;
        if (windowContexts !== null) {
          const refresh = queryClient.invalidateQueries(windowContexts.filters);
          const key = openTaskContextReadKey(
            windowContexts.scope.hostId,
            ctx.userId,
            variables.epicId,
          );
          const read = queryClient.getQueryCache().get(hashKey(key));
          if (read !== undefined) protectPinForRefresh(read, variables.pinned);
          await refresh;
          for (const query of ctx.interrupted.keys()) {
            if (windowContexts.filters.predicate(query))
              ctx.interrupted.delete(query);
          }
          // The computer's context cache can still answer with the old bit.
          // Acknowledgment from the writer is stronger evidence for this pin.
          setEpicPinnedInTaskContextsCaches(
            queryClient,
            windowContexts.scope,
            variables.epicId,
            variables.pinned,
          );
        }
        await reconcilePinPages(queryClient, scope);
      },
      onError: async (error, variables, ctx) => {
        if (error.message === EPIC_PIN_UNAUTHORIZED_MESSAGE) {
          toast.error(historyPinUnavailableTooltip("unverified-session"));
          return;
        }
        // A pin refused before it was sent, or answered by the host, rolls
        // back below; one that may have reached the pool reconciles here.
        // Either way its toast is said only where its press may be told, and
        // the cache work runs regardless.
        if (
          ctx?.hostId === POOL_HOST_ID &&
          hostWriteFailureOutcome(error, ctx.hostId) === "unknown"
        ) {
          if (!isUntoldSaveFailure(error)) toastIndeterminateHostWrite();
          if (ctx.userId === null) return;
          const scope = { hostId: ctx.hostId, userId: ctx.userId };
          const contexts = windowComputerPinContexts(
            followingClient,
            ctx.userId,
            variables.epicId,
          );
          if (contexts !== null)
            await queryClient.cancelQueries(contexts.filters, { revert: true });
          await Promise.all([
            reconcilePinPages(queryClient, scope),
            contexts === null
              ? null
              : queryClient.invalidateQueries(contexts.filters),
          ]);
          if (contexts !== null) {
            for (const query of ctx.interrupted.keys()) {
              if (contexts.filters.predicate(query))
                ctx.interrupted.delete(query);
            }
          }
          return;
        }
        if (ctx !== undefined && ctx.hostId !== null && ctx.userId !== null) {
          applyPinnedPatch(
            queryClient,
            { hostId: ctx.hostId, userId: ctx.userId },
            variables.epicId,
            !variables.pinned,
          );
        }
        toastFromHostError(error, "Couldn't update pinned task.");
      },
      onSettled: (_data, error, variables, ctx) => {
        // A pin patch answers only the pin. Resume any interrupted reads
        // for home, kind or access after the commit or rollback, even when
        // the patch marked the old data fresh. Do not recreate a lost key.
        if (ctx === undefined || ctx.interrupted.size === 0) return;
        const { interrupted } = ctx;
        void queryClient.invalidateQueries(
          { predicate: (query) => interrupted.has(query) },
          { cancelRefetch: false },
        );
        for (const [query, previous] of interrupted) {
          if (error !== null) protectPinForRefresh(query, previous);
          else if (ctx.hostId !== null && ctx.hostId !== query.queryKey[1])
            protectPinForRefresh(query, variables.pinned);
        }
        interrupted.clear();
      },
    },
  });
}

function windowComputerPinContexts(
  client: HostClient<HostRpcRegistry>,
  userId: string,
  epicId: string,
) {
  const serving = readHostServingDecision((id) => client.resolveHostById(id));
  const peer = serving.servingPeer;
  if (
    peer === null ||
    accountWideAnswerer("epic.listTasks", null, serving) !== "computer"
  )
    return null;
  const scope = { hostId: peer.hostId, userId };
  return {
    scope,
    filters: {
      predicate: (query: Query) =>
        epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope) &&
        taskContextsKeyAsksFor(query.queryKey, epicId),
    },
  };
}

async function reconcilePinPages(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope & { readonly hostId: string },
): Promise<void> {
  const pinTailScope = cloudQueryKeys.currentTasksPinTailScope(
    scope.hostId,
    scope.userId,
  );
  const matchesPage = (query: Query): boolean =>
    cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
    epicPinReadingQueryKeyMatchesScope(query.queryKey, scope);
  await queryClient.cancelQueries(
    { queryKey: pinTailScope },
    { revert: false },
  );
  if (scope.hostId === POOL_HOST_ID)
    await queryClient.cancelQueries(
      { predicate: matchesPage },
      { revert: false },
    );
  resetCloudEpicTasksPagesForScope(scope.hostId, scope.userId);
  // Both predicates also match the per-host PIN READING cache, which for
  // a local-homed row is where the RENDERED pin state comes from. The
  // optimistic patch already reaches it; these two are what make the
  // committed state durable - an inactive reading is dropped so it is
  // re-read on next use, an active one refetches now. `scope.hostId` is
  // the DISPATCH host, which for such a row is the owner, and the reading
  // key is keyed by that same host, so the two agree by construction.
  queryClient.removeQueries({
    type: "inactive",
    predicate: matchesPage,
  });
  await queryClient.invalidateQueries({
    type: "active",
    predicate: matchesPage,
  });
  await queryClient.invalidateQueries({
    queryKey: pinTailScope,
  });
}

/**
 * Whether this pin dispatch may proceed, read against the LIVE session verdict
 * and the LIVE negotiation rather than anything captured at render.
 *
 * Exported because the tab strip guards its own two entry points with it - the
 * menu select and the Undo toast action, which silently no-op rather than
 * dispatching a write `onMutate` would only throw back. That edge and
 * `onMutate` are the same decision, so they call the same function: two doors
 * making one decision in two places is how they come to disagree, and the
 * disagreement here is silent (a control that fires and does nothing, or a
 * refusal for a write the host would have served).
 *
 * `hostId` must be the host the write is DISPATCHED to, which is now
 * `variables.hostId` resolved through the same function the request uses - the
 * epic's own host for a local-homed row, the window's for everything else.
 *
 * This paragraph used to say it was `useHostClient()` "in both places", and that
 * consistency was the defect rather than the safeguard: the gate asked whether
 * the WINDOW's host negotiated `@1.1`, the answer was frequently yes, and the
 * write then went to that host for an epic living on another one - where
 * `epicHomeVerdict` is not local, so it fell through to a cloud write for an
 * epic with no cloud row. Two doors agreeing about the wrong machine.
 */
export function epicPinDispatchAdmitted(
  variables: SetEpicPinnedVariables,
  followingHostId: string | null,
): boolean {
  // The ONLY place the promotion "the epic's host, else the window's" is
  // written. Every door passes the host it happens to know - the tab strip the
  // window's, `onMutate` the dispatch client's own answer - and the promotion
  // here makes those agree. A second copy at a call site would be the shape
  // this function exists to prevent (its own doc: two doors making one decision
  // come to disagree), so there is no exported helper for it either.
  const dispatchHostId = variables.hostId ?? followingHostId;
  if (isLocalHomePinExempt(variables, dispatchHostId)) return true;
  return authorizesCloudCapability(useAuthStore.getState().status);
}

/**
 * Whether this dispatch is the cloud-free local-home write, and therefore not
 * subject to {@link EPIC_PIN_UNAUTHORIZED_MESSAGE}.
 *
 * BOTH conjuncts are required and neither is redundant. `isLocalHome` alone
 * would exempt a local-homed epic on a `@1.0` host, whose only arm is the
 * cloud one - the exemption would hand it an unverified bearer for exactly the
 * write it cannot serve. The negotiation alone would exempt every pin on a
 * `@1.1` host, including cloud-homed rows that do spend the capability.
 *
 * The version is re-read HERE rather than closed over at render, matching the
 * verdict read beside it and for the same reason: the tab strip's Undo toast
 * outlives its click, and a host can restart or roll back under the same id in
 * between. A `null` host id or an unknown manifest fails closed through
 * `negotiatedSetPinnedServesLocalHome`, which lands the caller back on the
 * cloud gate - the strictly safer of the two answers.
 */
function isLocalHomePinExempt(
  variables: SetEpicPinnedVariables,
  hostId: string | null,
): boolean {
  if (!variables.isLocalHome || hostId === null) return false;
  return negotiatedSetPinnedServesLocalHome(
    readNegotiatedMethodVersion(hostId, "epic.setPinned"),
  );
}

/**
 * Cancels in-flight `epic.getTaskContexts` refetches that ask for this epic,
 * so a response requested before a pin write cannot land after it. Every
 * host: the tab strip's batch is keyed by the WINDOW's host, which need not be
 * the host a local-homed pin is dispatched to.
 *
 * `revert: true`, not `false`. In query-core `revert: false` does not "keep
 * the data quietly": it dispatches the cancellation as a query ERROR -
 * `status: "error"`, a `CancelledError`, the entry invalidated. A later
 * `setQueryData` clears that, which is why it hides on the success path, where
 * the patches below land; but wherever no patch follows - a write that failed,
 * or another host's copy the patch had nothing to change in - nothing
 * refetches, the error sticks, and History's title lookup counts it as real
 * and swaps its list for an error panel. Reverting restores the pre-fetch
 * state with its data instead. (That state also tracks manual `setQueryData`
 * writes, but nothing here depends on it: `onSuccess` re-patches the written
 * bit straight after its cancel.)
 */
async function cancelInFlightTaskContextsReads(
  interrupted: Map<Query, boolean | undefined>,
  queryClient: QueryClient,
  userId: string,
  epicId: string,
): Promise<void> {
  await queryClient.cancelQueries(
    {
      fetchStatus: "fetching",
      // Only a REFETCH of a query that already holds data. Cancelling a
      // first fetch would strand it pending and idle - a spinner nothing
      // resolves - and it has no cached bit for a late response to overwrite.
      predicate: (query) => {
        if (
          query.state.data === undefined ||
          !epicTaskContextsQueryKeyMatchesScope(query.queryKey, {
            hostId: null,
            userId,
          }) ||
          !taskContextsKeyAsksFor(query.queryKey, epicId)
        )
          return false;
        if (query.queryKey[5] === OPEN_TASK_READ_TAG) {
          // A refused Undo must resume the earlier acknowledgment too.
          interrupted.set(
            query,
            committedPinForRefresh(query.queryKey) ?? interrupted.get(query),
          );
        }
        return true;
      },
    },
    { revert: true },
  );
}

/**
 * Restarts in-flight FIRST `epic.getTaskContexts` fetches that ask for this
 * epic, so a response requested before a pin write committed cannot become the
 * cached answer after it.
 *
 * {@link cancelInFlightTaskContextsReads} leaves these alone on purpose: they
 * hold no data a late response could overwrite, and cancelling one on its own
 * strands it pending and idle. But the response they will deliver is exactly
 * such a late answer, and `staleTime: Infinity` keeps it. Cancelling is
 * therefore only safe when followed by a fresh fetch, which is what this does.
 *
 * `refetchQueries({ cancelRefetch: true })` alone is NOT enough: TanStack only
 * cancels a running fetch on refetch when the query already has data, and
 * otherwise hands back the running promise - the very read being replaced.
 * The entries themselves are kept, so their observers receive the replacement.
 * A query with no observer is skipped by `refetchQueries` and left pending,
 * which is harmless: the next observer to mount fetches it from scratch.
 */
async function restartInFlightFirstTaskContextsReads(
  queryClient: QueryClient,
  userId: string,
  writerHostId: string,
  { epicId, pinned }: SetEpicPinnedVariables,
): Promise<void> {
  const firstReads = new Set(
    queryClient.getQueryCache().findAll({
      fetchStatus: "fetching",
      predicate: (query) =>
        query.state.data === undefined &&
        epicTaskContextsQueryKeyMatchesScope(query.queryKey, {
          hostId: null,
          userId,
        }) &&
        taskContextsKeyAsksFor(query.queryKey, epicId),
    }),
  );
  if (firstReads.size === 0) return;
  const restarted = { predicate: (query: Query) => firstReads.has(query) };
  // `revert: true`, as in the helper above: with no data to keep, reverting
  // returns the entry to pending-idle quietly, where `revert: false` would
  // dispatch the cancellation as a query ERROR (and log it).
  await queryClient.cancelQueries(restarted, { revert: true });
  void queryClient.refetchQueries(restarted);
  for (const query of firstReads) {
    if (
      query.queryKey[5] === OPEN_TASK_READ_TAG &&
      query.queryKey[1] !== writerHostId
    )
      protectPinForRefresh(query, pinned);
  }
}

function applyPinnedPatch(
  queryClient: QueryClient,
  scope: { readonly hostId: string; readonly userId: string },
  epicId: string,
  pinned: boolean,
): void {
  setEpicPinnedInCloudTaskCaches(queryClient, scope, epicId, pinned);
  setCloudEpicTasksPagePinned(scope.hostId, scope.userId, epicId, pinned);
}

/**
 * epicIds with an in-flight `epic.setPinned` mutation. `useEpicSetPinned()`
 * is a single mutation instance shared across every history row, so reading
 * `.isPending`/`.variables` off it only ever reflects the most-recently
 * fired call - a second row's click would make an earlier still-pending row
 * read as idle. Reading every pending mutation with this shared key from the
 * mutation cache instead lets each row track its own request independently.
 */
export function usePendingSetPinnedEpicIds(): ReadonlySet<string> {
  const pendingVariables = useMutationStateOf(
    {
      mutationKey: epicMutationKeys.setPinned(),
      status: "pending",
    },
    selectMutationVariables,
  );

  return useMemo(
    () =>
      new Set(
        pendingVariables.flatMap((variables) =>
          isSetEpicPinnedVariables(variables) ? [variables.epicId] : [],
        ),
      ),
    [pendingVariables],
  );
}

export function useHasPendingSetPinnedForScope(
  hostId: string | null,
  userId: string | null,
): boolean {
  const pendingContexts = useMutationStateOf(
    {
      mutationKey: epicMutationKeys.setPinned(),
      status: "pending",
    },
    selectMutationContext,
  );
  if (hostId === null || userId === null) return false;
  return pendingContexts.some(
    (context) =>
      isSetEpicPinnedMutationContext(context) &&
      context.hostId === hostId &&
      context.userId === userId,
  );
}

function isSetEpicPinnedMutationContext(
  value: unknown,
): value is SetEpicPinnedMutationContext {
  if (value === null || typeof value !== "object") return false;
  return (
    "hostId" in value &&
    (typeof value.hostId === "string" || value.hostId === null) &&
    "userId" in value &&
    (typeof value.userId === "string" || value.userId === null)
  );
}

/**
 * The part of {@link SetEpicPinnedVariables} this identification needs.
 *
 * Narrower than the variables type on purpose - see the guard below.
 */
type PendingSetPinnedIdentity = {
  readonly epicId: string;
  readonly pinned: boolean;
};

/**
 * Identifies a pending pin dispatch well enough to read its `epicId`.
 *
 * It deliberately does NOT require `isLocalHome`, even though every real
 * dispatch carries it. This runs over variables the mutation cache has ALREADY
 * scoped by `epicMutationKeys.setPinned()`, so it discriminates nothing that
 * the key has not - it only decides whether the shape is readable. Adding the
 * new field to it made a widening of the variables type silently shrink the
 * PENDING set instead: an entry that fails this guard is dropped, each row
 * reads its own write as settled, and the control un-disables mid-flight. That
 * fails OPEN - the row looks idle while its write is in the air - which is the
 * direction a guard must never fail in, and no type error can catch it because
 * the input is `unknown` by construction.
 */
function isSetEpicPinnedVariables(
  value: unknown,
): value is PendingSetPinnedIdentity {
  if (value === null || typeof value !== "object") return false;
  return (
    "epicId" in value &&
    typeof value.epicId === "string" &&
    "pinned" in value &&
    typeof value.pinned === "boolean"
  );
}
