import { AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { CATALOG_LIST_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/catalog-list-response-timeout";
import { useCallback, useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRpcError,
  type RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostQueryKeys } from "@/lib/query-keys";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { useRefreshProvidersForClient } from "@/hooks/providers/use-refresh-providers";
import { useHostBinding, useHostClient } from "@/lib/host";
import { resolveSubtreeHostClient } from "@/lib/host/binding-host-client";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import type {
  GuiHarnessOption,
  GuiHarnessId,
  ListGuiAgentCommandsResponse,
  ListGuiAgentModelsResponse,
  ListGuiHarnessesResponse,
} from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  useHostQueryWithResponseMap,
  type SingleHostQueryResult,
  type UseHostQueryOptions,
} from "@/hooks/host/use-host-query";
import {
  useHostQueries,
  type HostRequestSpec,
} from "@/hooks/host/use-host-queries";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { automaticJudgeInputs } from "@/lib/auto-mode/auto-judge-billing";
import { COMMAND_CATALOG_COMPOSER_STALE_MS } from "@traycer/protocol/host/agent/gui/command-catalog-policy";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import {
  catalogOpencodeLineParam,
  useChatOpencodeLine,
} from "@/hooks/harnesses/chat-opencode-line-context";

// Model catalogs are CACHE-ONLY: `staleTime: Infinity` on every model query -
// the batched fan-out in `useGuiHarnessCatalog` and the standalone
// `useGuiHarnessModelsQuery` alike - so no observer ever refetches one on its
// own. Not on a timer, and not when an `enabled` gate flips as the user moves
// between composers, chat tiles and palette subpages. A surface that re-asks
// a warm slot does it explicitly, through `harnessCatalogEntryNeedsRefresh`
// (the intent edges below).
//
// A finite `staleTime` is not enough here, and that is the subtle part. It
// stops nothing by itself: it only decides whether the *next* mount or
// enabled-transition refetches. Four surfaces mount this catalog (the app-load
// prefetcher, the picker popover, `chat-tile`, the palette's model/provider
// subpages), so once the cache aged past a finite window, the next surface the
// user touched silently re-pulled every harness - which reads as a background
// refresh nobody asked for, and pulled all providers on a picker open when only
// the selected one was wanted.
//
// That matters because a cold `listModels` can spawn the OpenCode server and
// resolve the shell env, and the host reaps that server after
// `OPENCODE_SERVER_IDLE_TIMEOUT_MS` without traffic. An unasked-for fetch both
// pays a respawn and resets the host's idle clock, which is what kept a spawned
// server effectively unreapable.
//
// `staleTime: Infinity` still leaves one hole: TanStack's NO-DATA path ignores
// it, so a fan-out whose observers are enabled fetches every harness with no
// cached entry. A picker or palette subpage mounting on a cold host used to
// cold-start `listModels` for every available harness at once: one spawned
// provider server per rail entry. `modelsFetch` (below) closes that hole:
// `"all-harnesses"` is the explicit fan-out and no user-facing surface mounts
// it; every other surface is `"cached-only"` and warms exactly the harness it
// is about via its own targeted query on the shared cache slot.
//
// Models therefore refresh in exactly four places:
//   - intent edges, each refreshing ONLY its one harness's slot and only
//     when `harnessCatalogEntryNeedsRefresh` says it is due - never loaded,
//     errored, empty, or older than `HARNESS_CATALOG_REFRESH_AFTER_MS`: the
//     picker's popover open and harness/profile selection (the selected
//     harness), and Settings > Fallback's test-model panel on mount and on a
//     tested-provider change (the tested harness);
//   - targeted per-harness fetches on their surface's own gate: the picker's
//     selected-harness and browsed-provider queries
//     (`useGuiHarnessModelsQueryForClient`), the composer toolbar's selected
//     harness, and label surfaces warming their one subject harness
//     (`useGuiHarnessModelsWarmup`) - each fetching a single harness's slot
//     on the composer's / owner's host, never the rail;
//   - the picker's manual refresh button (`useRefreshHarnessCatalog`), whose
//     `invalidateQueries` beats `staleTime: Infinity` and re-fetches every
//     ACTIVE query (on a non-default host that is the picker's own targeted
//     queries; a cached-only entry re-pulls when next browsed, since
//     invalidation survives `staleTime: Infinity` at that enabled-mount edge);
//   - the composer's read that names what Claude's `default` runs. It states
//     what the next run uses, which a settings file can change at any time, so
//     it passes `rereadsWhenDue` and is read again when its chat, folder,
//     account or computer comes back after `HARNESS_CATALOG_REFRESH_AFTER_MS`.
//     It asks for one harness, whose list keeps no server running.
//
// Matching that refresh threshold to the host's 15-min idle timeout is what
// keeps the two clocks from fighting: a picker opened inside the window reuses
// cache and leaves a live server alone, and one opened after it refetches -
// respawning a reaped server exactly when the user is about to pick a model.
//
// Host availability recovery is deliberately NOT a refresh point. The
// recovery sweep (`invalidateHostScope` with an active refetch) would beat
// `staleTime: Infinity` and re-probe every harness at once - a provider CLI
// spawn burst that stalls a slow host, flaps stream health, and triggers the
// next sweep (traycer#912). `query-invalidator.ts` therefore exempts
// `agent.gui.listModels` / `agent.gui.listCommands` from the recovery sweep
// ENTIRELY - not refetched, and not marked stale either. Marking them would
// only defer the burst: an invalidated query is stale regardless of
// `staleTime`, so the next mount of this hook would re-probe every harness at
// once. Recovery leaves them untouched and the intent edges above pick up
// whatever is genuinely due.
export const HARNESS_CATALOG_REFRESH_AFTER_MS = 15 * 60 * 1000;
const HARNESS_AVAILABILITY_REFRESH_MS = 15 * 60 * 1000;

export interface HarnessCatalogEntryFreshness {
  readonly dataUpdatedAt: number;
  readonly isError: boolean;
  readonly isFetching: boolean;
  /**
   * The cached model list's length; `null` when there is no list to count -
   * an entry that is not a model catalog, or one with nothing cached yet
   * (which `dataUpdatedAt === 0` already makes due).
   */
  readonly modelCount: number | null;
}

/**
 * Whether an intent edge should refresh a cached catalog entry. Model queries
 * never refetch on their own (see above), so the picker asks this at its open /
 * harness-selection edges rather than refetching unconditionally: `.refetch()`
 * ignores `staleTime` as well as `enabled`, so an unguarded call would re-hit
 * `listModels` - and respawn a reaped OpenCode server - on every popover open,
 * however fresh the cache was.
 *
 * A fetch already in flight is never due: it IS the fresh data coming, and the
 * imperative `refetch()` defaults to `cancelRefetch: true`, so answering "due"
 * would cancel and re-issue that request - a doubled RPC on exactly the cold
 * edges where an enabled-transition fetch and an intent edge race (browsing a
 * provider on a cold host commits the selection in the same commit that
 * enables its first fetch).
 *
 * An entry that never loaded (`dataUpdatedAt === 0`) or whose last fetch failed
 * is always due: with no background retry left, the intent edges are also the
 * error-recovery path. So is an empty model list: a provider can answer `[]`
 * before its account's catalog is ready, so an empty slot is asked again on
 * every edge until it fills.
 */
export function harnessCatalogEntryNeedsRefresh(
  entry: HarnessCatalogEntryFreshness,
): boolean {
  if (entry.isFetching) return false;
  if (entry.isError || entry.dataUpdatedAt === 0) return true;
  if (entry.modelCount === 0) return true;
  return Date.now() - entry.dataUpdatedAt >= HARNESS_CATALOG_REFRESH_AFTER_MS;
}

/**
 * Activity gating shared by the catalog/provider query hooks. `enabled`
 * controls whether the query may fetch; `subscribed` controls whether this
 * observer stays attached to cache updates. Surfaces that are merely hidden
 * (not torn down) pass both `false` to fully detach.
 */
export interface QueryActivityOptions {
  readonly enabled: boolean;
  readonly subscribed: boolean;
}

/**
 * Catalog activity: `QueryActivityOptions` plus the model fan-out scope.
 *
 * `modelsFetch` decides whether this observer may FETCH model lists it has no
 * cache for - it never affects what the catalog SURFACES (cached entries render
 * either way, and keep tracking cache updates):
 *   - `"all-harnesses"`: the model fan-out fetches every available harness with
 *     no cached entry. Boot no longer uses this: a cold `listModels` can spawn
 *     a provider server, and the launch fill was one RPC per available
 *     harness. Kept for tests and an explicit all-rail refresh. No user-facing
 *     surface mounts it.
 *   - `"cached-only"`: the fan-out never fetches - entries surface whatever the
 *     shared cache slots hold. A surface that needs a specific harness resolved
 *     on a cold host owns a targeted query for it
 *     (`useGuiHarnessModelsQueryForClient` / `useGuiHarnessModelsWarmup`),
 *     whose result lands in the same slot this catalog reads.
 */
export interface CatalogQueryActivityOptions extends QueryActivityOptions {
  readonly modelsFetch: "all-harnesses" | "cached-only";
  /** The current account and the accounts a provider switch would select. */
  readonly modelProfile?: {
    readonly harnessId: GuiHarnessId;
    readonly profileId: string | null;
    /** null while the target computer has yet to report its accounts. */
    readonly otherProfileIds?: Readonly<
      Partial<Record<GuiHarnessId, string>>
    > | null;
  };
}

/** Every Traycer account lists the same models, so none has a list of its own. */
function catalogProfileId(
  harnessId: GuiHarnessId,
  profileId: string | null | undefined,
): string | null {
  return harnessId === "traycer" ? null : (profileId ?? null);
}

function modelCatalogProfileParam(
  harnessId: GuiHarnessId,
  selection: CatalogQueryActivityOptions["modelProfile"],
): { readonly profileId?: string } {
  const profileId = catalogProfileId(
    harnessId,
    selection?.harnessId === harnessId
      ? selection.profileId
      : selection?.otherProfileIds?.[harnessId],
  );
  return profileId === null ? {} : { profileId };
}

function modelCatalogRequiredHostVersion(
  request: HostRequestSpec<HostRpcRegistry, "agent.gui.listModels">,
): RequiredHostMethodVersion | null {
  return request.params.profileId === undefined ||
    request.params.profileId === null
    ? null
    : AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION;
}

/**
 * Why a harness's models could not be listed: the host's error, or, for a
 * sandbox's Traycer models, the cloud catalog's.
 */
export interface CatalogModelsError {
  readonly message: string;
}

export interface GuiHarnessCatalogEntry extends GuiHarnessOption {
  readonly models: ListGuiAgentModelsResponse["models"];
  readonly modelsLoading: boolean;
  readonly modelsError: CatalogModelsError | null;
}

export interface GuiHarnessCatalog {
  readonly harnesses: ReadonlyArray<GuiHarnessCatalogEntry>;
  readonly harnessesLoading: boolean;
  readonly harnessesError: HostRpcError | null;
  readonly modelsLoading: boolean;
}

const EMPTY_GUI_HARNESS_IDS: ReadonlyArray<GuiHarnessId> = [];
const EMPTY_GUI_HARNESS_CATALOG_ENTRIES: ReadonlyArray<GuiHarnessCatalogEntry> =
  [];
const EMPTY_GUI_MODEL_OPTIONS: ListGuiAgentModelsResponse["models"] = [];
const EMPTY_GUI_MODEL_REQUESTS: ReadonlyArray<{
  readonly method: "agent.gui.listModels";
  readonly params: {
    readonly harnessId: GuiHarnessId;
    readonly workingDirectory: string | null;
    readonly opencodeLine?: OpencodeLine;
  };
}> = [];

/**
 * WHICH SURFACES MAY USE THE DEFAULT-HOST WRAPPERS BELOW.
 *
 * App-wide surfaces (the app-load prefetcher, Settings, and the command palette
 * WHEN NO COMPOSER IS FOCUSED) read the catalog through the wrappers below. A
 * COMPOSER never does: every composer surface has a target host - the tab's
 * bound host, a fork dialog's fixed host, or the app-wide default followed
 * through `null` (the landing page, whose picker rebinds that default, and the
 * new-conversation modal opened from the sidebar's app-wide trigger) - and
 * reads its catalog through the `...ForClient` variants with that host's
 * client, so the harnesses, models and commands it offers are the ones the run
 * will actually see. With a composer focused the palette follows it, reading
 * through `FocusedComposerEntry.hostClient` - otherwise its Pick provider /
 * Pick model subpages would list one host's catalog and dispatch into another
 * host's composer store.
 *
 * "Default host" now means THE SURFACE'S host, which inside Settings is the
 * SCOPED one.
 */
function useDefaultHostClient(): HostClient<HostRpcRegistry> | null {
  // Allow a null client without a runtime binding. A query that requires a
  // computer can still run to report that refusal.
  // The binding is read HERE rather than inside a shared hook. Roughly forty
  // suites inject a binding by overriding `useHostBinding` on `@/lib/host`, and
  // a hook that read the binding through its own module import would bypass
  // every one of them silently. See `lib/host/binding-host-client.ts`.
  const binding = useHostBinding();
  const effectiveHostId = useEffectiveHostId();
  return useMemo(
    () => resolveSubtreeHostClient(binding, effectiveHostId),
    [binding, effectiveHostId],
  );
}

export function useGuiHarnessesQuery(
  activity: QueryActivityOptions,
): UseQueryResult<ListGuiHarnessesResponse, HostRpcError> {
  return useGuiHarnessesQueryForClient(useDefaultHostClient(), activity);
}

/**
 * Client-scoped `agent.gui.listHarnesses`. `client === null` (a tab host the
 * directory has not resolved yet, or an unbound runtime) disables the query
 * rather than falling back to the default host - a composer must never offer
 * another host's harnesses under its own host's name.
 */
// Keep the last settled verdict with the host-scoped query, across observer
// detach/remount. A cold pending row must not revive an older model catalog
// after a settled negative verdict has withdrawn it.
interface CachedGuiHarnessesResponse extends ListGuiHarnessesResponse {
  readonly harnesses: Array<
    GuiHarnessOption & {
      readonly lastSettledAvailable?: boolean | null;
    }
  >;
}

const LIST_HARNESSES = "agent.gui.listHarnesses";

/**
 * Refreshes this host's `autoJudge.get` when a harness response moves the
 * facts Automatic's judge is decided on ({@link automaticJudgeInputs}).
 *
 * `autoJudge.get` is a FUNCTION of this catalog's Traycer row - the host reads
 * the same settled row to choose between Traycer's default judge and the
 * conversation's own provider - so it is invalidated from here, the one place
 * every response for that row passes through, the way every provider mutation
 * invalidates it (`PROVIDER_INVALIDATIONS`). A poll on `autoJudge.get` would
 * duplicate this catalog's own cadence and still leave its answer stale
 * between the two ticks; this reacts to the tick that saw the change.
 *
 * `previous === undefined` counts as a change: an `autoJudge.get` answered
 * before this catalog's first response may predate the probe that response
 * reports as settled, and nothing else would re-ask it. A host where nothing
 * has read `autoJudge.get` is left alone.
 *
 * CANCEL, then invalidate - the same order `useAutoJudgeSetMutation` uses
 * before it publishes a newer answer. A read already in flight was asked
 * before this transition, and the host decided its verdict when the request
 * arrived (`readAutomaticJudge` reads the Traycer row, then awaits its model
 * read), so that answer is stale however late it lands. Invalidation alone
 * does not replace it: for a query with no data yet, TanStack's `fetch`
 * returns the pending promise rather than starting a new one, and that old
 * read's success then clears the invalidated flag, so the composer would
 * publish it as current. Cancelling reverts the query to idle (a first read
 * back to "no answer") and the invalidation's refetch is then a NEW request,
 * asked after the change.
 */
function invalidateAutoJudgeOnAutomaticInputs(
  queryClient: QueryClient,
  harnessesQueryKey: QueryKey,
  previous: ListGuiHarnessesResponse | undefined,
  next: ListGuiHarnessesResponse,
): void {
  const hostId = harnessesQueryKey[1];
  // `["host", hostId, "agent.gui.listHarnesses", params]`; a query built with
  // no host has no host-scoped verdict to refresh.
  if (typeof hostId !== "string" || harnessesQueryKey[2] !== LIST_HARNESSES) {
    return;
  }
  if (
    previous !== undefined &&
    automaticJudgeInputs(previous.harnesses) ===
      automaticJudgeInputs(next.harnesses)
  ) {
    return;
  }
  const autoJudgeScope = hostQueryKeys.methodScope(hostId, "autoJudge.get");
  // Nothing on this host has read the verdict, so there is nothing to refresh
  // - and no invalidation to leave behind on a catalog refresh that has no
  // business touching any other method.
  // `findAll`, not `find`: `find` matches the key EXACTLY by default, and this
  // is a method scope.
  if (
    queryClient.getQueryCache().findAll({ queryKey: autoJudgeScope }).length ===
    0
  ) {
    return;
  }
  void queryClient
    .cancelQueries({ queryKey: autoJudgeScope })
    .then(() => queryClient.invalidateQueries({ queryKey: autoJudgeScope }));
}

export function useGuiHarnessesQueryForClient(
  client: HostClient<HostRpcRegistry> | null,
  activity: QueryActivityOptions,
): SingleHostQueryResult<CachedGuiHarnessesResponse> {
  return useHostQueryWithResponseMap<
    HostRpcRegistry,
    "agent.gui.listHarnesses",
    CachedGuiHarnessesResponse
  >({
    cacheKeyIdentity: undefined,
    client,
    method: "agent.gui.listHarnesses",
    params: {},
    mapResponse: ({ response, queryClient, queryKey }) => {
      const previous =
        queryClient.getQueryData<CachedGuiHarnessesResponse>(queryKey);
      invalidateAutoJudgeOnAutomaticInputs(
        queryClient,
        queryKey,
        previous,
        response,
      );
      return {
        ...response,
        harnesses: response.harnesses.map((harness) => {
          const prior = previous?.harnesses.find(
            (row) => row.id === harness.id,
          );
          return {
            ...harness,
            lastSettledAvailable:
              !harness.enabled ||
              !harness.availabilityPending ||
              harness.available ||
              harness.error !== null
                ? harness.available && harness.enabled
                : (prior?.lastSettledAvailable ??
                  (prior !== undefined && !prior.availabilityPending
                    ? prior.available && prior.enabled
                    : null)),
          };
        }),
      };
    },
    options: {
      enabled: activity.enabled,
      subscribed: activity.subscribed,
      staleTime: HARNESS_AVAILABILITY_REFRESH_MS,
      // Negative verdicts must outlive the equally persistent model cache.
      gcTime: Infinity,
    },
  });
}

export function useGuiHarnessModelsQuery(
  harnessId: GuiHarnessId,
  workingDirectory: string | null,
  activity: QueryActivityOptions & { readonly profileId: string | null },
): UseQueryResult<ListGuiAgentModelsResponse, HostRpcError> {
  return useGuiHarnessModelsQueryForClient(
    useDefaultHostClient(),
    harnessId,
    workingDirectory,
    activity,
  );
}

/**
 * Client-scoped `agent.gui.listModels`; see `useGuiHarnessesQueryForClient`.
 *
 * `profileId` names the account whose list is wanted: a provider's models and
 * their speed tiers are the account's (Codex advertises a tier per plan). The
 * ambient account (`null`) sends no key and so shares the cache slot the
 * fan-out and the app-load prefetch fill; a managed profile has a slot of its
 * own, filled by the one surface that browses or runs on it.
 */
export function useGuiHarnessModelsQueryForClient(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  workingDirectory: string | null,
  activity: QueryActivityOptions & {
    readonly profileId: string | null;
    readonly line?: OpencodeLine | null;
    /** Only for the name of Claude's `default`; cache-only without it. */
    readonly rereadsWhenDue?: boolean;
  },
): SingleHostQueryResult<ListGuiAgentModelsResponse> {
  const chatLine = useChatOpencodeLine();
  const opencodeLine = activity.line ?? chatLine;
  const profileId = catalogProfileId(harnessId, activity.profileId);
  const params = useMemo(
    () => ({
      harnessId,
      workingDirectory,
      ...(profileId === null ? {} : { profileId }),
      ...catalogOpencodeLineParam(harnessId, opencodeLine),
    }),
    [harnessId, workingDirectory, profileId, opencodeLine],
  );
  return useHostQuery<HostRpcRegistry, "agent.gui.listModels">({
    cacheKeyIdentity: undefined,
    client,
    method: "agent.gui.listModels",
    requiredHostMethodVersion: () =>
      profileId === null
        ? null
        : AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
    responseTimeoutMs: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
    params,
    options: {
      enabled: activity.enabled,
      subscribed: activity.subscribed,
      // Cache-only (see the module header). This observer's `enabled` tracks
      // surface activity, so a finite staleTime would refetch - and respawn a
      // reaped server - every time the user merely switched back to a composer
      // with an aged cache. Claude keeps no such server, so the read that names
      // its `default` may (`rereadsWhenDue`).
      staleTime: activity.rereadsWhenDue
        ? HARNESS_CATALOG_REFRESH_AFTER_MS
        : Infinity,
      // Going inactive (for example while the host is temporarily unavailable)
      // must only detach the observer, not discard the last verified catalog.
      // A successful later listModels response replaces this cache entry and
      // is the authority for models that no longer exist.
      gcTime: Infinity,
    },
  });
}

/**
 * Targeted single-harness model warmup: fetches `agent.gui.listModels` for
 * exactly one harness into the same cache slot the catalog's entries read,
 * without the all-harness fan-out. For a label surface that pairs a
 * `"cached-only"` catalog with one known subject harness (e.g. the worktree
 * owner header labeling the tuple its owner runs), so that subject still
 * resolves on a cold host at the cost of one provider - never the whole rail.
 *
 * Callers gate `enabled` on the subject's AVAILABILITY as well as their own
 * activity (mirroring the picker's fetch gates and the fan-out, which only
 * ever fetched available harnesses): a subject persisted by a historical
 * chat can name a harness that is now disabled or unavailable, and
 * an availability-blind warmup would hit that provider's `listModels` - and
 * retry the failure on every later mount, since an errored query refetches on
 * the next enabled mount.
 *
 * `harnessId === null` (no subject yet) mounts no query at all - deliberately
 * not a disabled observer on a junk `null`-keyed slot; the result is then an
 * empty array. Same cache-only contract as
 * `useGuiHarnessModelsQueryForClient`: a warm slot is never re-pulled, and
 * the last verified list is never garbage-collected.
 */
export function useGuiHarnessModelsWarmup(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId | null,
  activity: QueryActivityOptions,
): Array<UseQueryResult<ListGuiAgentModelsResponse, HostRpcError>> {
  const opencodeLine = useChatOpencodeLine();
  const requests = useMemo(() => {
    if (harnessId === null) return EMPTY_GUI_MODEL_REQUESTS;
    return [
      {
        method: "agent.gui.listModels" as const,
        params: {
          harnessId,
          workingDirectory: null,
          ...catalogOpencodeLineParam(harnessId, opencodeLine),
        },
      },
    ];
  }, [harnessId, opencodeLine]);
  return useHostQueries<HostRpcRegistry, "agent.gui.listModels">({
    client,
    responseTimeoutMs: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
    cacheKeyIdentity: undefined,
    requests,
    options: {
      enabled: activity.enabled,
      subscribed: activity.subscribed,
      staleTime: Infinity,
      gcTime: Infinity,
    },
  });
}

export function useGuiHarnessCommandsQuery(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  workingDirectories: ReadonlyArray<string>,
  activity: QueryActivityOptions & { readonly profileId: string | null },
): UseQueryResult<ListGuiAgentCommandsResponse, HostRpcError> {
  const opencodeLine = useChatOpencodeLine();
  const params = useMemo(
    () => ({
      ...guiHarnessCommandsQueryParams(
        harnessId,
        workingDirectories,
        catalogProfileId(harnessId, activity.profileId),
      ),
      ...catalogOpencodeLineParam(harnessId, opencodeLine),
    }),
    [harnessId, workingDirectories, activity.profileId, opencodeLine],
  );
  return useHostQuery<HostRpcRegistry, "agent.gui.listCommands">({
    cacheKeyIdentity: undefined,
    client,
    method: "agent.gui.listCommands",
    responseTimeoutMs: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
    params,
    options: {
      enabled: activity.enabled,
      subscribed: activity.subscribed,
      // Commands keep a finite staleTime, unlike models: this hook's only
      // steady consumer is the composer's slash popup, whose `enabled` flips
      // when the user types "/" - an intent edge in its own right, and the one
      // that already prewarms an OpenCode-backed server. Refreshing it at most
      // once per window on that edge is the behavior we want.
      staleTime: COMMAND_CATALOG_COMPOSER_STALE_MS,
    },
  } satisfies UseHostQueryOptions<HostRpcRegistry, "agent.gui.listCommands">);
}

export function useGuiHarnessCatalog(
  workingDirectory: string | null,
  activity: CatalogQueryActivityOptions,
): GuiHarnessCatalog {
  return useGuiHarnessCatalogForClient(
    useDefaultHostClient(),
    workingDirectory,
    activity,
  );
}

/**
 * Client-scoped harness + model catalog; see `useGuiHarnessesQueryForClient`.
 * The model picker reads its rail/rows through this with the composer's
 * run-target client. OpenCode's models are the line of the chat around the
 * caller (`ChatOpencodeLineContext`).
 */
export function useGuiHarnessCatalogForClient(
  client: HostClient<HostRpcRegistry> | null,
  workingDirectory: string | null,
  activity: CatalogQueryActivityOptions,
): GuiHarnessCatalog {
  return useGuiHarnessCatalogForClientLine(
    client,
    workingDirectory,
    useChatOpencodeLine(),
    activity,
  );
}

/**
 * `useGuiHarnessCatalogForClient` with OpenCode's line passed in, for a reader
 * outside the chat tile's line context: the command palette lists the focused
 * composer's line (`FocusedComposerEntry.opencodeLine`).
 */
export function useGuiHarnessCatalogForClientLine(
  client: HostClient<HostRpcRegistry> | null,
  workingDirectory: string | null,
  opencodeLine: OpencodeLine | null,
  activity: CatalogQueryActivityOptions,
): GuiHarnessCatalog {
  const harnessesQuery = useGuiHarnessesQueryForClient(client, activity);
  // Fetching is gated by `enabled` (inside the sub-query hooks); the projection
  // is gated by `subscribed` alone, so a cache-only reader
  // (`{ enabled: false, subscribed: true }`) still surfaces the cached catalog
  // for label lookup on any visible transcript, without owning a fetch. For
  // every existing caller `enabled === subscribed`, so this is unchanged for
  // them.
  const attached = activity.subscribed;

  const catalogHarnesses = harnessesQuery.data?.harnesses;
  const harnessIds = useMemo(() => {
    if (!attached) return EMPTY_GUI_HARNESS_IDS;
    return (
      catalogHarnesses?.flatMap((harness) =>
        harness.available ? [harness.id] : [],
      ) ?? EMPTY_GUI_HARNESS_IDS
    );
  }, [attached, catalogHarnesses]);

  const requests = useMemo(() => {
    if (harnessIds.length === 0) return EMPTY_GUI_MODEL_REQUESTS;
    return harnessIds.map((harnessId) => ({
      method: "agent.gui.listModels" as const,
      params: {
        harnessId,
        workingDirectory,
        ...modelCatalogProfileParam(harnessId, activity.modelProfile),
        ...catalogOpencodeLineParam(harnessId, opencodeLine),
      },
    }));
  }, [harnessIds, workingDirectory, opencodeLine, activity.modelProfile]);

  const modelQueries = useHostQueries<HostRpcRegistry, "agent.gui.listModels">({
    client,
    requiredHostMethodVersion: modelCatalogRequiredHostVersion,
    responseTimeoutMs: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
    cacheKeyIdentity: undefined,
    requests,
    options: {
      // `"all-harnesses"` is the explicit fan-out (see
      // `CatalogQueryActivityOptions`). Boot no longer mounts it. A `"cached-only"`
      // observer never fetches; it still surfaces and tracks the shared slots,
      // which the surface's own targeted per-harness queries fill.
      enabled: activity.enabled && activity.modelsFetch === "all-harnesses",
      // Cache-only (see the module header). These observers are created and
      // destroyed as each surface activates, so a finite staleTime turned every
      // picker open / chat-tile reveal / palette subpage mount past the window
      // into a fan-out across EVERY harness. A harness with no cached entry yet
      // (newly available, or a targeted first-use still in flight) still fetches
      // - TanStack's no-data path ignores staleTime - so this only suppresses
      // re-pulling harnesses we already hold.
      staleTime: Infinity,
      // Match the standalone model-query contract above: inactivity may mark
      // the catalog stale, but cannot garbage-collect the last verified list.
      gcTime: Infinity,
    },
  });

  // Pending is not an unavailable verdict. Keep observing this host's last
  // model list, without starting discovery for a cold pending provider.
  const pendingRequests = useMemo(
    () =>
      attached
        ? (catalogHarnesses?.flatMap((harness) =>
            harness.enabled &&
            harness.availabilityPending &&
            harness.lastSettledAvailable !== false &&
            !harness.available
              ? [
                  {
                    method: "agent.gui.listModels" as const,
                    params: {
                      harnessId: harness.id,
                      workingDirectory,
                      ...modelCatalogProfileParam(
                        harness.id,
                        activity.modelProfile,
                      ),
                      ...catalogOpencodeLineParam(harness.id, opencodeLine),
                    },
                  },
                ]
              : [],
          ) ?? EMPTY_GUI_MODEL_REQUESTS)
        : EMPTY_GUI_MODEL_REQUESTS,
    [
      attached,
      catalogHarnesses,
      workingDirectory,
      opencodeLine,
      activity.modelProfile,
    ],
  );
  const pendingModelQueries = useHostQueries<
    HostRpcRegistry,
    "agent.gui.listModels"
  >({
    client,
    requiredHostMethodVersion: modelCatalogRequiredHostVersion,
    responseTimeoutMs: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
    cacheKeyIdentity: undefined,
    requests: pendingRequests,
    options: { enabled: false, staleTime: Infinity, gcTime: Infinity },
  });

  const queryByHarnessId = useMemo(() => {
    const queryMap = new Map<GuiHarnessId, (typeof modelQueries)[number]>();
    harnessIds.forEach((id, index) => {
      queryMap.set(id, modelQueries[index]);
    });
    pendingRequests.forEach((request, index) => {
      queryMap.set(request.params.harnessId, pendingModelQueries[index]);
    });
    // Until we know the destination account, the ambient cache may offer
    // models that the user's remembered profile cannot run.
    const selection = activity.modelProfile;
    if (selection?.otherProfileIds === null) {
      for (const id of queryMap.keys()) {
        if (id !== selection.harnessId) queryMap.delete(id);
      }
    }
    return queryMap;
  }, [
    harnessIds,
    modelQueries,
    pendingRequests,
    pendingModelQueries,
    activity.modelProfile,
  ]);

  const harnesses = useMemo<ReadonlyArray<GuiHarnessCatalogEntry>>(
    () =>
      attached && harnessesQuery.data !== undefined
        ? harnessesQuery.data.harnesses.map((harness) => {
            const modelQuery = queryByHarnessId.get(harness.id);
            // TanStack structural-shares `query.data`; reuse that array so a
            // label index keyed on models identity does not rebuild on a
            // same-data refetch.
            const models = modelQuery?.data?.models ?? EMPTY_GUI_MODEL_OPTIONS;
            const retainPendingModels =
              harness.enabled &&
              harness.availabilityPending &&
              harness.lastSettledAvailable !== false &&
              models.length > 0;
            return {
              ...harness,
              // Presentation stays usable while the host re-probes. A settled
              // unavailable or disabled response still removes cached rows.
              available: harness.available || retainPendingModels,
              models,
              // "Loading" must mean a fetch is actually happening. Raw
              // `isPending` is true for ANY no-data slot - including one a
              // `"cached-only"` observer will never fetch - which would read
              // as an eternal spinner. `isLoading` (`isPending && isFetching`)
              // reflects the query's shared fetch state, so it also turns true
              // while a surface's own targeted query fills this same slot.
              modelsLoading:
                !retainPendingModels && (modelQuery?.isLoading ?? false),
              modelsError:
                !retainPendingModels &&
                modelQuery?.error instanceof HostRpcError
                  ? modelQuery.error
                  : null,
            };
          })
        : EMPTY_GUI_HARNESS_CATALOG_ENTRIES,
    [attached, harnessesQuery.data, queryByHarnessId],
  );
  // Same predicate as the per-entry flag above: a slot nothing will fetch is
  // not "loading", however empty it is.
  const modelsLoading = useMemo(
    () => modelQueries.some((query) => query.isLoading),
    [modelQueries],
  );
  // "Loading" means a fetch is actually coming. With no client the harness
  // query is disabled, and a disabled query with no cached data reports
  // `isPending` forever - reading it raw would leave the picker's rail (and
  // any other consumer) spinning for a fetch that will never start. The model
  // fan-out needs no such gate: it only exists once harnesses loaded, which
  // needs a client.
  const harnessesLoading = client !== null && harnessesQuery.isPending;

  return useMemo(
    () => ({
      harnesses,
      harnessesLoading,
      harnessesError: harnessesQuery.error,
      modelsLoading,
    }),
    [harnesses, harnessesQuery.error, harnessesLoading, modelsLoading],
  );
}

const REFRESHABLE_CATALOG_METHODS = [
  "agent.gui.listHarnesses",
  "agent.gui.listModels",
  "agent.gui.listCommands",
  "agent.gui.listAgentSkills",
] as const;

/**
 * Returns a function that force-refreshes the harness catalog (availability +
 * model lists + commands) and the provider list for the active host, bypassing
 * the long caches. Wired to the picker's refresh button so users can re-fetch
 * on demand without waiting out the 15-min stale window - e.g. to pick up
 * provider enable/disable changes, an updated models.dev catalog, or a
 * credential they just configured in the provider's own store. (It re-queries the
 * existing provider servers; a brand-new shell API key exported after the
 * host started still needs a host restart, since the server's env is fixed
 * at spawn.)
 */
export type HarnessCatalogRefreshOutcome =
  | { readonly kind: "refreshed" }
  | {
      readonly kind: "unavailable";
      readonly reason: "host-unresolved" | "rpc-endpoint-absent";
    };

export function useRefreshHarnessCatalog(): () => Promise<HarnessCatalogRefreshOutcome> {
  return useRefreshHarnessCatalogForClient(useHostClient());
}

/**
 * Client-scoped catalog refresh: invalidates the catalog keys of the host
 * `client` targets, so the picker's refresh button re-fetches the catalog of
 * the host the composer runs on - never the app-wide active host's while a tab
 * or dialog is bound elsewhere. When the host identity or its RPC endpoint is
 * absent, refresh returns an explicit unavailable outcome and deliberately
 * leaves every query unmodified. Invalidating disabled catalog observers would
 * retain the click until the endpoint appears and turn it into a deferred
 * all-provider fan-out on the default host.
 */
export function useRefreshHarnessCatalogForClient(
  client: HostClient<HostRpcRegistry> | null,
): () => Promise<HarnessCatalogRefreshOutcome> {
  const queryClient = useQueryClient();
  const refreshProviders = useRefreshProvidersForClient(client);
  return useCallback(async () => {
    const hostId = client?.getActiveHostId() ?? null;
    if (hostId === null) {
      return { kind: "unavailable", reason: "host-unresolved" };
    }
    if ((client?.getActiveHost()?.websocketUrl ?? null) === null) {
      return { kind: "unavailable", reason: "rpc-endpoint-absent" };
    }
    getConditionPollEpisodeCoordinator(queryClient).resetQueryByKey(
      hostQueryKeys.method<HostRpcRegistry, "agent.gui.listHarnesses">(
        hostId,
        "agent.gui.listHarnesses",
        {},
      ),
    );
    // The picker's auth line and its degraded-tab set read `providers.list`,
    // which is otherwise held for fifteen minutes, and the catalog row's own
    // `authStatus` cannot stand in for it: the host fills that field from a
    // thirty-second cache and OMITS it once that expires. Nor is invalidating
    // the list enough - a plain refetch serves the last-known verdict while
    // the host re-probes in the background, or, for a Codex sign-in kept in
    // unchanged files, does not ask again at all - so this is the FORCED refresh
    // the Settings and banner refresh buttons use, committed under this
    // host's classic key. Its failure is already toasted by the mutation and
    // must not withhold the catalog refetch below.
    const providersRefreshed = await refreshProviders().then(
      () => true,
      () => false,
    );
    // `invalidateQueries` resolves once the refetches it triggers on active
    // queries settle, so awaiting all of them lets the caller drive a spinner
    // that reflects real refetch progress (not just fire-and-forget).
    //
    // The dedupe below is owed entirely to the commit ABOVE HAVING RUN: a
    // successful `commitAuthoritativeProvidersList` invalidates every
    // `PROVIDER_INVALIDATIONS` scope (`agent.gui.listHarnesses` among them),
    // so invalidating those again here would restart refetches already in
    // flight. A REJECTED forced request never reaches that commit and so
    // invalidates nothing - and the harness row is where `enabled`,
    // `available` and `authStatus` come from, the very fields the rail dims
    // on. Deducting it unconditionally would return `refreshed` from a click
    // that refetched neither the provider list nor the rail it feeds, over a
    // provider-probe timeout that left the catalog endpoints perfectly
    // usable. So the filter applies only on the success path; on failure this
    // pass covers every refreshable method itself.
    await Promise.all(
      REFRESHABLE_CATALOG_METHODS.filter(
        (method) =>
          !providersRefreshed || !PROVIDER_INVALIDATIONS.includes(method),
      ).map((method) =>
        queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(hostId, method),
        }),
      ),
    );
    return { kind: "refreshed" };
  }, [client, queryClient, refreshProviders]);
}

function guiHarnessCommandsQueryParams(
  harnessId: GuiHarnessId,
  workingDirectories: ReadonlyArray<string>,
  profileId: string | null,
) {
  const normalized = dedupeNonEmptyStrings(workingDirectories);
  return {
    harnessId,
    workingDirectory: normalized[0] ?? null,
    workingDirectories: normalized,
    profileId,
  };
}

function dedupeNonEmptyStrings(values: ReadonlyArray<string>): string[] {
  return Array.from(
    new Set(
      values.flatMap((value) => {
        const trimmed = value.trim();
        return trimmed.length > 0 ? [trimmed] : [];
      }),
    ),
  );
}
