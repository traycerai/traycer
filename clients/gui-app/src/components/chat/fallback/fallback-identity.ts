import { useMemo } from "react";
import { LOCAL_SIGN_IN_LABEL } from "@traycer/protocol/host/agent/gui/profile-label";
import { modelLabelForDisplay } from "@/lib/model-label";
import { effortLabel } from "@/components/settings/model-routing/routing-copy";
import { CATALOG_LIST_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/catalog-list-response-timeout";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ChatRunSettings,
  PendingFallback,
  PendingReturn,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { guiHarnessIdSchema } from "@traycer/protocol/host/agent/shared";
import { accountForTraycerProfileId } from "@traycer/protocol/host/traycer-account-profile";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import {
  ORDERED_PROVIDERS,
  guiHarnessIdToProviderId,
  providerCliIdForHarness,
  providerDisplayName,
} from "@/lib/provider-ordering";
import {
  useFollowedAccounts,
  useProvidersListForClient,
  type FollowedAccounts,
} from "@/hooks/providers/use-providers-list-query";
import {
  removedProfilesForProvider,
  resolvedProfileRow,
} from "@/components/providers/provider-profile-model";
import { useGuiHarnessesQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import {
  catalogOpencodeLineParam,
  useChatOpencodeLine,
} from "@/hooks/harnesses/chat-opencode-line-context";
import { isOpencodeFamilyHarness } from "@/lib/chat/opencode-line";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { traycerAccountLabel } from "@/lib/traycer-accounts/traycer-accounts";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Match the host's FALLBACK_PROFILE_ID_PREFIX_LENGTH so unresolved
 * profile IDs have the same prefix in notices and cards.
 */
const PROFILE_ID_PREFIX_LENGTH = 8;

type AccountsList = Pick<FollowedAccounts, "providers"> &
  Partial<Pick<FollowedAccounts, "removedProfiles">>;

/**
 * Settings can reuse its providers read and apply the same account
 * disambiguation as chat without a second query.
 */
export function buildFallbackProfileLabels(
  list: AccountsList,
): ReadonlyMap<string, string> {
  return withAliasLabels(list, rowLabels(list.providers));
}

function rowLabels(
  providers: AccountsList["providers"],
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const provider of providers) {
    const perLabel = new Map<string, number>();
    for (const profile of provider.profiles) {
      perLabel.set(profile.label, (perLabel.get(profile.label) ?? 0) + 1);
    }
    for (const profile of provider.profiles) {
      if (profile.kind === "ambient") continue;
      const shared = (perLabel.get(profile.label) ?? 0) > 1;
      labels.set(
        profile.profileId,
        shared
          ? `${profile.label} [${profile.profileId.slice(0, PROFILE_ID_PREFIX_LENGTH)}]`
          : profile.label,
      );
    }
  }
  return labels;
}

/**
 * If a profile disappears mid-traversal, show a prefix recognisable in Settings
 * without exposing the full ID.
 */
export function resolveFallbackProfileLabel(
  labels: ReadonlyMap<string, string>,
  profileId: string,
): string {
  return labels.get(profileId) ?? profileId.slice(0, PROFILE_ID_PREFIX_LENGTH);
}

/** Profile IDs are unique across providers, so the ID alone suffices. */
export type FallbackProfileLabelResolver = (profileId: string | null) => string;

/**
 * The fallback-wait row accepts new provider IDs as strings so a released
 * client can still parse the frame. Use a string-keyed map to avoid casting
 * unknown IDs. ORDERED_PROVIDERS covers known IDs and providerDisplayName keeps
 * labels consistent with the cards, including traycer.
 *
 * Unlike an optional reason, the provider is the subject of the wait. Show an
 * unknown ID verbatim to keep the row meaningful.
 */
const PROVIDER_LABEL_BY_WIRE_ID: ReadonlyMap<string, string> = new Map(
  ORDERED_PROVIDERS.map((provider) => [
    provider.providerId,
    providerDisplayName(provider.providerId),
  ]),
);

export function fallbackProviderLabelFor(providerId: string): string {
  return PROVIDER_LABEL_BY_WIRE_ID.get(providerId) ?? providerId;
}

/**
 * Settled receipt steps have a provider display name and raw model slug but no
 * IDs. Reverse the name to find the harness catalogue because the host skips
 * that lookup on settlement. Unknown names leave the slug unresolved.
 */
export function fallbackHarnessForProviderLabel(
  providerLabel: string,
): FallbackTupleIdentity["harnessId"] | null {
  return (
    ORDERED_PROVIDERS.find(
      (provider) => providerDisplayName(provider.providerId) === providerLabel,
    )?.harnessId ?? null
  );
}

/**
 * Naming a provider for a model needs no account lookup or providers query.
 */
function fallbackProviderLabelForHarness(harnessId: GuiHarnessId): string {
  const providerId = guiHarnessIdToProviderId(harnessId);
  // Keep an unrecognised harness visible by showing its ID.
  return providerId === null ? harnessId : providerDisplayName(providerId);
}

/**
 * Settings describes the model alone. Adding account or effort would imply the
 * routing rule depends on them. Require the same model resolver as cards so
 * callers cannot silently default to raw slugs.
 */
export function fallbackProviderModelLabel(
  tuple: ChatRunSettings,
  modelLabelFor: FallbackModelLabelResolver,
): string {
  const providerLabel = fallbackProviderLabelForHarness(tuple.harnessId);
  return `${providerLabel} · ${modelLabelFor(tuple.harnessId, tuple.model)}`;
}

export interface FallbackTupleIdentity {
  /** "Claude Code" - `PROVIDER_DISPLAY_NAMES`, never a harness id. */
  readonly providerLabel: string;
  /** The profile's label, "Local sign-in", or a short id prefix. */
  readonly profileLabel: string;
  readonly profileId: string | null;
  readonly harnessId: GuiHarnessId;
  readonly model: string;
  /** `null` for a harness with no provider CLI - the chip degrades to the model. */
  readonly providerId: ProviderId | null;
}

/**
 * Share one providers read across every tuple on a surface. As on the host,
 * disambiguate non-ambient profiles with an ID prefix when a label repeats
 * within a provider.
 */
export function useFallbackProfileLabels(
  client: HostClient<HostRpcRegistry> | null,
  enabled: boolean,
): FallbackProfileLabelResolver {
  const providers = useProvidersListForClient(client, {
    enabled,
    subscribed: enabled,
  });
  return useProfileLabelResolver(providers.data);
}

/** {@link useFallbackProfileLabels}, on a list another reader asks for. */
export function useFollowedFallbackProfileLabels(
  client: HostClient<HostRpcRegistry> | null,
  follows: boolean,
): FallbackProfileLabelResolver {
  return useProfileLabelResolver(useFollowedAccounts(client, follows));
}

function useProfileLabelResolver(
  data: AccountsList | undefined,
): FallbackProfileLabelResolver {
  const teams = useAuthStore((state) => state.shareableTeams);
  // Built once per providers read rather than per chip: a menu resolves one
  // label per row, and re-walking every provider's profile array for each of
  // them is the accidental O(rows x profiles) the memo exists to avoid.
  const byId = useMemo(
    () =>
      data === undefined
        ? new Map<string, string>()
        : buildFallbackProfileLabels(data),
    [data],
  );

  return useMemo(
    () =>
      (profileId: string | null): string => {
        if (profileId === null) return LOCAL_SIGN_IN_LABEL;
        const payer = accountForTraycerProfileId(profileId);
        return payer === null
          ? resolveFallbackProfileLabel(byId, profileId)
          : traycerAccountLabel(payer, teams);
      },
    [byId, teams],
  );
}

/**
 * An alias names the account of the row it resolves to; an id two rows list
 * resolves to no row and keeps the prefix.
 */
function withAliasLabels(
  list: AccountsList,
  labels: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const named = new Map(labels);
  for (const provider of list.providers) {
    const removed = removedProfilesForProvider(list, provider.providerId);
    const ids = provider.profiles.flatMap((profile) =>
      profile.kind === "ambient"
        ? (profile.aliases ?? [])
        : [profile.profileId, ...(profile.aliases ?? [])],
    );
    for (const id of ids) {
      const row = resolvedProfileRow(provider.profiles, removed, id);
      if (row === null) {
        named.delete(id);
      } else if (row.kind === "ambient") {
        named.set(id, LOCAL_SIGN_IN_LABEL);
      } else if (row.profileId !== id) {
        named.set(id, resolveFallbackProfileLabel(labels, row.profileId));
      }
    }
  }
  return named;
}

/**
 * Keep the slug when a disabled harness, cold catalogue or removed model leaves
 * no label to show.
 */
export type FallbackModelLabelResolver = (
  harnessId: string,
  model: string,
) => string;

/** An effort level as the model's own list words it. */
export type FallbackEffortLabelResolver = (
  harnessId: string,
  model: string,
  effort: string,
) => string;

/**
 * Pass these together so resolving an account also requires a model resolver.
 */
export interface FallbackIdentityResolvers {
  readonly labelFor: FallbackProfileLabelResolver;
  readonly modelLabelFor: FallbackModelLabelResolver;
  readonly effortLabelFor: FallbackEffortLabelResolver;
}

const NO_MODEL_HARNESSES: readonly GuiHarnessId[] = [];

type GuiModelCatalogue = ResponseOfMethod<
  HostRpcRegistry,
  "agent.gui.listModels"
>["models"];

interface ModelCatalogueRead {
  readonly models: GuiModelCatalogue | undefined;
  /**
   * A terminal failure also settles the read. The announcer can then use the
   * slug instead of waiting forever.
   */
  readonly settled: boolean;
}

/**
 * Cards can repaint when labels arrive. The chooser also reads tier labels from
 * the same availability-gated catalogue with no working directory. The
 * transcript announcer needs settledFor because consuming a confirmed switch
 * advances its sequence and the spoken name cannot be corrected.
 */
export interface FallbackModelCatalogues {
  readonly labelFor: FallbackModelLabelResolver;
  readonly effortLabelFor: FallbackEffortLabelResolver;
  /** An available harness's catalog model, for settings labels beyond its name. */
  readonly modelFor: (
    harnessId: string,
    model: string,
  ) => GuiAgentModelOption | null;
  /** Whether this harness's catalogue has settled. Unasked-for ids are settled. */
  readonly settledFor: (harnessId: string) => boolean;
}

/**
 * Subscribe the card and announcer to both planned and committed destinations
 * as well as the failed harness. During the cancellation window only
 * impendingAction.target may name the proposed model.
 */
export function pendingFallbackHarnessSubjects(
  pending: PendingFallback,
): ReadonlyArray<string | null> {
  return [
    pending.failedTuple.harnessId,
    pending.targetTuple?.harnessId ?? null,
    pending.impendingAction?.target?.harnessId ?? null,
  ];
}

/**
 * Resolve model labels for the harnesses a surface names.
 *
 * ## Why this exists
 *
 * Share catalogue names across Chat and Settings so a model is recognisable
 * even when its slug differs from its display name.
 *
 * ## Shape
 *
 * Resolve multiple labels from one set of reads instead of querying per chip.
 *
 * ## Cost
 *
 * One listModels query per distinct available, enabled GUI harness reuses the
 * warmup cache with infinite stale and GC times. Where supported, a separate
 * listProviderModels query checks other accounts on each mount. Disabled or
 * missing harnesses in persisted tuples must not trigger failing reads.
 */
export function useFallbackModelCatalogues(
  client: HostClient<HostRpcRegistry> | null,
  /**
   * Ignore null IDs. The announcer subscribes by ID because it reads the actual
   * tuples from live state inside an effect event.
   */
  harnessIdsInPlay: ReadonlyArray<string | null>,
  enabled: boolean,
): FallbackModelCatalogues {
  const harnessesQuery = useGuiHarnessesQueryForClient(client, {
    enabled,
    subscribed: enabled,
  });
  const available = harnessesQuery.data?.harnesses;

  // Match both query hooks' readiness gate. A null client already makes
  // canExecute false. Disabled queries can stay pending forever, so settle the
  // wait when reads cannot run.
  const readsFrozen = !useReactiveHostReadiness(client).canExecute;

  // Callers often pass fresh arrays each render. Derive a stable sorted key
  // directly for the memos. Harness slugs contain no spaces, so splitting
  // recovers the IDs exactly.
  const wantedKey = [
    ...new Set(harnessIdsInPlay.flatMap((id) => (id === null ? [] : [id]))),
  ]
    .sort()
    .join(" ");

  const harnessIds = useMemo<readonly GuiHarnessId[]>(() => {
    if (available === undefined || wantedKey === "") return NO_MODEL_HARNESSES;
    // A disabled harness may still report available. Match the catalogue's
    // usable rows to avoid retrying failures on remount. Older chats can
    // display the raw slug for disabled providers.
    const availableIds = new Set(
      available.flatMap((harness) =>
        harness.available && harness.enabled ? [harness.id] : [],
      ),
    );
    return wantedKey.split(" ").flatMap((harnessId) => {
      // The wire and GUI harness unions are separate. A terminal-only harness
      // would have no GUI catalogue to query.
      const parsed = guiHarnessIdSchema.safeParse(harnessId);
      return parsed.success && availableIds.has(parsed.data)
        ? [parsed.data]
        : [];
    });
  }, [available, wantedKey]);

  // Every account's models, as routing walks them: a destination on another
  // account is not in the list read below. A host without it answers that alone.
  const hostId = useReactiveHostReadiness(client).hostId;
  const merges = useHostMethodSupport(hostId, "agent.gui.listProviderModels");
  const mergedRequests = useMemo(
    () =>
      merges === true
        ? harnessIds.map((harnessId) => ({
            method: "agent.gui.listProviderModels" as const,
            params: { harnessId, refresh: false },
          }))
        : [],
    [harnessIds, merges],
  );
  const mergedCatalogues = useHostQueries<
    HostRpcRegistry,
    "agent.gui.listProviderModels",
    ReadonlyArray<ModelCatalogueRead>
  >({
    client,
    cacheKeyIdentity: undefined,
    requests: mergedRequests,
    options: {
      enabled,
      subscribed: enabled,
      // Answered from the host's memory, so every mount asks again.
      staleTime: 0,
      gcTime: Infinity,
    },
    combine: (
      results: Array<
        UseQueryResult<
          ResponseOfMethod<HostRpcRegistry, "agent.gui.listProviderModels">,
          HostRpcError
        >
      >,
    ): ReadonlyArray<ModelCatalogueRead> =>
      results.map((result) => ({
        models: result.data?.models,
        // An account still to answer may be the one with the model.
        settled:
          result.data?.accountsPending === 0 ||
          result.isError ||
          !enabled ||
          readsFrozen,
      })),
  });

  // The chat's OpenCode line, so a fallback tuple on `opencode` is named from
  // the catalogue of the line the chat runs.
  const opencodeLine = useChatOpencodeLine();
  const requests = useMemo(
    () =>
      harnessIds.map((harnessId) => ({
        method: "agent.gui.listModels" as const,
        // `null`: these cards name a tuple, not a workspace, and a
        // project-scoped catalogue would resolve the same slugs anyway.
        params: {
          harnessId,
          workingDirectory: null,
          ...catalogOpencodeLineParam(harnessId, opencodeLine),
        },
      })),
    [harnessIds, opencodeLine],
  );

  // useQueries returns a new array each render. TanStack structurally shares
  // the combined data, keeping the resolver stable so the announcer effect does
  // not rerun on unrelated renders.
  const modelCatalogues = useHostQueries<
    HostRpcRegistry,
    "agent.gui.listModels",
    ReadonlyArray<ModelCatalogueRead>
  >({
    client,
    responseTimeoutMs: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
    cacheKeyIdentity: undefined,
    requests,
    options: {
      enabled,
      subscribed: enabled,
      staleTime: Infinity,
      gcTime: Infinity,
    },
    combine: (
      results: Array<
        UseQueryResult<
          ResponseOfMethod<HostRpcRegistry, "agent.gui.listModels">,
          HostRpcError
        >
      >,
    ): ReadonlyArray<ModelCatalogueRead> =>
      results.map((result) => ({
        models: result.data?.models,
        // Check the actual disable gates. A newly mounted query can be idle
        // before its first fetch. listModels has no poll, so an error ends this
        // read, unlike listHarnesses below.
        settled: result.isSuccess || result.isError || !enabled || readsFrozen,
      })),
  });

  // Index once to avoid scanning every model per chip. Nested maps need no
  // delimiter that could collide with provider-authored slugs.
  const byHarness = useMemo(() => {
    const outer = new Map<string, ReadonlyMap<string, GuiAgentModelOption>>();
    harnessIds.forEach((harnessId, index) => {
      const models = [
        ...(modelCatalogues[index].models ?? []),
        // The merged catalogue has no line and can describe a different binary.
        ...(opencodeLine !== null && isOpencodeFamilyHarness(harnessId)
          ? []
          : (mergedCatalogues.at(index)?.models ?? [])),
      ];
      const inner = new Map<string, GuiAgentModelOption>();
      for (const model of models) {
        inner.set(model.slug.toLowerCase(), model);
      }
      outer.set(harnessId, inner);
    });
    return outer;
  }, [harnessIds, mergedCatalogues, modelCatalogues, opencodeLine]);

  // Track wanted IDs even before they qualify for a model request. Otherwise
  // the announcer could consume a switch with a raw slug while availability is
  // still pending.
  const unsettled = useMemo(() => {
    const pendingIds = new Set<string>();
    if (!enabled) return pendingIds;
    // Apply the GUI gate even before availability arrives. No catalogue request
    // will ever follow for a non-GUI ID.
    const wanted =
      wantedKey === ""
        ? []
        : wantedKey
            .split(" ")
            .filter((id) => guiHarnessIdSchema.safeParse(id).success);

    // Frozen reads end the availability wait. A listHarnesses error alone
    // does not. With retries off, a single missed tick can report an error.
    // Both error lanes start with an 800 ms poll delay capped at 5 s.
    // The announcer keeps its old sequence so a catalogue update can
    // retry the announcement.
    if (available === undefined) {
      if (!readsFrozen) for (const id of wanted) pendingIds.add(id);
      return pendingIds;
    }

    // This gate covers availability only. Check requested catalogues below.
    if (!readsFrozen) {
      const rowById = new Map(available.map((row) => [String(row.id), row]));
      for (const id of wanted) {
        const row = rowById.get(id);
        // An enabled row still probing without an error may become available
        // even after a negative lastSettledAvailable. That flag keeps stale
        // models out of the catalogue. It cannot decide when to speak. Exclude
        // disabled rows explicitly.
        if (
          row !== undefined &&
          row.enabled &&
          row.availabilityPending &&
          !row.available &&
          row.error === null
        ) {
          pendingIds.add(id);
        }
      }
    }

    harnessIds.forEach((harnessId, index) => {
      if (
        !modelCatalogues[index].settled ||
        ((opencodeLine === null || !isOpencodeFamilyHarness(harnessId)) &&
          mergedCatalogues.at(index)?.settled === false)
      )
        pendingIds.add(harnessId);
    });
    return pendingIds;
  }, [
    available,
    enabled,
    harnessIds,
    mergedCatalogues,
    modelCatalogues,
    opencodeLine,
    readsFrozen,
    wantedKey,
  ]);

  return useMemo(
    () => ({
      labelFor: (harnessId: string, model: string): string => {
        // Lower-cased on both sides, matching the engine's own family match
        // (`candidateFamilyMatchesSlug`), so "GPT-5" and "gpt-5" are one model
        // here exactly as they are to the walk.
        const row = byHarness.get(harnessId)?.get(model.toLowerCase());
        return row === undefined ? model : modelLabelForDisplay(row);
      },
      modelFor: (
        harnessId: string,
        model: string,
      ): GuiAgentModelOption | null =>
        byHarness.get(harnessId)?.get(model.toLowerCase()) ?? null,
      effortLabelFor: (
        harnessId: string,
        model: string,
        effort: string,
      ): string =>
        effortLabel(
          effort,
          byHarness.get(harnessId)?.get(model.toLowerCase()) ?? null,
        ),
      // Unrequested IDs count as settled because no read will answer.
      settledFor: (harnessId: string): boolean => !unsettled.has(harnessId),
    }),
    [byHarness, unsettled],
  );
}

/** Cards, chips and menus can repaint when a catalogue arrives. */
export function useFallbackModelLabels(
  client: HostClient<HostRpcRegistry> | null,
  harnessIdsInPlay: ReadonlyArray<string | null>,
  enabled: boolean,
): FallbackModelLabelResolver {
  return useFallbackModelCatalogues(client, harnessIdsInPlay, enabled).labelFor;
}

/**
 * Share the destination model across menus, cards and announcements.
 * The family or account alone cannot identify what a switch would run.
 */
export interface FallbackDestinationDescription {
  /** "Claude Code" - `PROVIDER_DISPLAY_NAMES`, never a harness id. */
  readonly providerLabel: string;
  /** The profile's label, "Local sign-in", or a short id prefix. */
  readonly profileLabel: string;
  readonly modelLabel: string;
  /** The effort as it was configured, or `null` when the tuple carries none. */
  readonly effortLabel: string | null;
}

/**
 * The effort a tuple actually carries, or `null`; trimmed and emptied to null
 * as `resolveAgentReasoningLabel` does.
 */
function normalizedEffort(reasoningEffort: string | null): string | null {
  if (reasoningEffort === null) return null;
  const trimmed = reasoningEffort.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Resolve labels for the model named by a planned or committed tuple. */
export function fallbackDestinationOfTuple(
  tuple: Pick<
    ChatRunSettings,
    "harnessId" | "model" | "profileId" | "reasoningEffort"
  >,
  resolvers: FallbackIdentityResolvers,
): FallbackDestinationDescription {
  const identity = fallbackTupleIdentity(
    tuple,
    resolvers.labelFor,
    resolvers.modelLabelFor,
  );
  const effort = normalizedEffort(tuple.reasoningEffort);
  return {
    providerLabel: identity.providerLabel,
    profileLabel: identity.profileLabel,
    modelLabel: identity.model,
    effortLabel:
      effort === null
        ? null
        : resolvers.effortLabelFor(tuple.harnessId, tuple.model, effort),
  };
}

/**
 * The caller decides whether to include the provider. A route can omit
 * it when the harness stays the same. Manual switch announcements include
 * it even without a comparison.
 */
export function fallbackDestinationSentence(
  destination: FallbackDestinationDescription,
  includeProvider: boolean,
): string {
  const identity = [
    includeProvider ? destination.providerLabel : null,
    destination.modelLabel,
    destination.effortLabel,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  return `${identity} on ${destination.profileLabel}`;
}

/**
 * Use one naming rule in both directions. A return goes from the fallback
 * to the preferred tuple. Include the provider when the harness changes.
 */
export type FallbackIdentitySubject =
  | { readonly kind: "fallback"; readonly pending: PendingFallback }
  | { readonly kind: "return"; readonly pending: PendingReturn };

/**
 * Use the card's destination labels in the announcement. A pending walk
 * or notify rung can lack a destination and yield null. A return names
 * the preferred tuple.
 */
export function fallbackResolvedIdentitySentence(
  subject: FallbackIdentitySubject,
  resolvers: FallbackIdentityResolvers,
): string | null {
  const pair =
    subject.kind === "return"
      ? {
          source: subject.pending.fallbackTuple,
          destination: subject.pending.preferredTuple,
        }
      : {
          source: subject.pending.failedTuple,
          destination: pendingFallbackDestinationTuple(subject.pending),
        };
  if (pair.destination === null) return null;
  return fallbackDestinationSentence(
    fallbackDestinationOfTuple(pair.destination, resolvers),
    pair.destination.harnessId !== pair.source.harnessId,
  );
}

/**
 * A user or engine commitment takes precedence over the host's plan. During the
 * cancellation window, use the prediction if no target has been committed.
 */
function pendingFallbackDestinationTuple(
  pending: PendingFallback,
): ChatRunSettings | null {
  if (pending.targetTuple !== null) return pending.targetTuple;
  const impending = pending.impendingAction;
  return impending === null ? null : impending.target;
}

/**
 * After a wait resets, the host can enter switching phases to resume the failed
 * tuple. Match the host's harness, model and account against the same
 * destination the sentence uses to avoid announcing a move.
 */
export function pendingFallbackResumesFailedTuple(
  pending: PendingFallback,
): boolean {
  const destination = pendingFallbackDestinationTuple(pending);
  if (destination === null) return false;
  const failed = pending.failedTuple;
  return (
    destination.harnessId === failed.harnessId &&
    destination.model === failed.model &&
    destination.profileId === failed.profileId
  );
}

/**
 * The card and announcer offer sign-in for auth failures only where a provider
 * CLI can open it. Otherwise cancelling would leave the user nowhere to sign
 * in.
 */
export function pendingFallbackOffersSignIn(pending: PendingFallback): boolean {
  return (
    pending.reason === "auth" &&
    providerCliIdForHarness(pending.failedTuple.harnessId) !== null
  );
}

/**
 * Inject resolvers to reuse a providers read across tuples and allow tests
 * without a host.
 */
export function fallbackTupleIdentity(
  tuple: Pick<ChatRunSettings, "harnessId" | "model" | "profileId">,
  labelFor: FallbackProfileLabelResolver,
  modelLabelFor: FallbackModelLabelResolver,
): FallbackTupleIdentity {
  const harnessId = tuple.harnessId;
  // traycer has a display name but no provider CLI. Keep the label separate
  // from the ID that enables sign-in.
  return {
    providerLabel: fallbackProviderLabelForHarness(harnessId),
    profileLabel: labelFor(tuple.profileId),
    profileId: tuple.profileId,
    harnessId,
    // The CATALOGUE label, degrading to the slug when nothing can say. Every
    // surface reads `identity.model`, so resolving it here is what stops one
    // card saying "Claude Fable" while the one beside it says
    // "claude-fable-5-1[1m]".
    model: modelLabelFor(harnessId, tuple.model),
    providerId: providerCliIdForHarness(harnessId),
  };
}
