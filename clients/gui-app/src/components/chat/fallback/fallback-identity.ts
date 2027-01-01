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
 * How much of a profile id stands in for a label that cannot be resolved.
 *
 * Mirrors the host's `FALLBACK_PROFILE_ID_PREFIX_LENGTH` (D118). Kept in step
 * deliberately: the same profile can be named by a host-written transcript
 * notice and by a card rendered here, and two different truncations of one id
 * read as two different accounts.
 */
const PROFILE_ID_PREFIX_LENGTH = 8;

/** What names an account: a whole `providers.list` has it too. */
type AccountsList = Pick<FollowedAccounts, "providers"> &
  Partial<Pick<FollowedAccounts, "removedProfiles">>;

/**
 * The label map for one providers read, as a pure function.
 *
 * Split out of {@link useFallbackProfileLabels} so a surface that ALREADY holds
 * a providers read can apply this rule without taking a second one - Settings ▸
 * Model routing's Test a model is the case. Pulling it out rather than
 * restating it in the other tree is the whole point: two implementations of the
 * disambiguation would be two ways to name one account, and two truncations of
 * one id read as two different accounts.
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
 * One id against a built map, with the host's own degradation.
 *
 * An unresolvable id becomes a short PREFIX rather than the full identifier
 * (D118): a profile deleted mid-traversal still has to be named on the surface
 * describing it, and a prefix stays recognisable against Settings without
 * printing a raw uuid at a person.
 */
export function resolveFallbackProfileLabel(
  labels: ReadonlyMap<string, string>,
  profileId: string,
): string {
  return labels.get(profileId) ?? profileId.slice(0, PROFILE_ID_PREFIX_LENGTH);
}

/**
 * Profile id -> the name a card shows for it.
 *
 * Takes only the id: profile ids are unique across providers, so a provider
 * argument would be a parameter the implementation ignores - and one that a
 * caller could get wrong without anything noticing.
 */
export type FallbackProfileLabelResolver = (profileId: string | null) => string;

/**
 * Provider display names keyed by the WIRE id, as a map.
 *
 * The `fallback-wait` background row carries `providerId` as an open `string`
 * (`subscribe.ts`), for the same reason the traversal's `reason` is one: a
 * strict enum on a field that is only ever rendered as a label would fail the
 * whole frame on a provider a released client has not heard of. Indexing
 * `Record<ProviderId, string>` with that string is the cast the type-safety
 * table forbids, so the lookup goes through a map whose key type is `string`
 * by construction - built from `ORDERED_PROVIDERS`, which is exhaustive over
 * `ProviderId`, and through `providerDisplayName` so this agrees with
 * {@link fallbackTupleIdentity} rather than diverging on `traycer`.
 *
 * An unrecognised id degrades to itself. That is deliberately NOT the reason
 * label's `null`: a label the card can omit is optional, but the account being
 * waited on is the row's whole subject, and a row titled "Waiting for 's
 * limit" is worse than one naming an id the user can at least recognise.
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
 * The harness behind a provider DISPLAY NAME, or `null`.
 *
 * For the settled receipt, whose steps carry host-rendered strings and no ids:
 * `providerLabel` is `PROVIDER_DISPLAY_NAMES`' own word ("Claude Code"), and
 * the step's `modelLabel` is the raw slug the host did not resolve (it does not
 * read the catalogue on the settle path). Naming that slug the way every other
 * routing surface does needs the harness whose catalogue to ask, and the
 * display name is the only key the step has. An unrecognised name - a provider
 * this build does not know - answers `null`, and the slug stays a slug.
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
 * The provider display name for a GUI harness - "Claude Code", never `claude`.
 *
 * Pulled out of {@link fallbackTupleIdentity} so a surface that needs the words
 * and nothing else can have them without a providers read: the account label is
 * what forces that query, and a sentence about a MODEL does not name an
 * account. Same rule, one definition, so a card cannot call one provider two
 * things.
 */
function fallbackProviderLabelForHarness(harnessId: GuiHarnessId): string {
  const providerId = guiHarnessIdToProviderId(harnessId);
  // A harness outside `ORDERED_PROVIDERS` has no display name to give, so the
  // harness id is the honest fallback rather than a blank. This is the
  // degradation for a future harness, not a case a user meets today.
  return providerId === null ? harnessId : providerDisplayName(providerId);
}

/**
 * "Claude Code · default" - a chat's provider and model, and nothing else.
 *
 * The subject of a sentence about what a chat IS rather than where it is
 * going. One surface uses it now: the Model routing settings page's line for
 * a model with nothing set up ("No other model is set up for …"). The
 * failed-turn card's explanation of a withheld switch was the other, and is
 * gone (clutter cuts, 2026-09-27). Deliberately WITHOUT the account and
 * without the effort that {@link fallbackDestinationSentence} carries - "No
 * other model is set up for Claude Code · opus · high on work" reads as a
 * claim about that account at that effort, when the fact is about the model.
 *
 * `modelLabelFor` is REQUIRED rather than optional, and that is the whole point
 * of the parameter: an optional resolver is a raw slug by default, and the
 * default is what every call site quietly took. Every routing card resolves
 * its models ({@link fallbackTupleIdentity}), so a model named "Claude Fable"
 * on a card and "claude-fable-5-1[1m]" on the settings page is exactly the
 * disagreement this module exists to prevent.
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
 * Resolves profile ids to labels for one host.
 *
 * Returns a FUNCTION rather than a resolved value because the surfaces resolve
 * several tuples from one providers read - the grace card's failed and target
 * tuples, the return banner's preferred and fallback pair, a menu's worth of
 * rows - and a hook per tuple would issue a query per chip.
 *
 * Unresolvable ids degrade to a short PREFIX, matching the host's own rule
 * (D118): a profile the user deleted mid-traversal still has to be named on the
 * card that is describing it, and a prefix stays recognisable against Settings
 * without printing a full identifier into the UI. Duplicate labels are
 * disambiguated the same way the host does, so a chat showing two accounts
 * called "work" can tell them apart.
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
 * Resolves a run tuple's model SLUG to the catalogue label a user recognises.
 *
 * `(harnessId, model) => label` - "claude-fable-5-1[1m]" becomes "Claude
 * Fable". Returns the slug unchanged when nothing can say otherwise, which is
 * the only honest degradation: a harness the user has since disabled, a cold
 * catalogue slot, a model the provider has dropped. A slug is ugly; a blank or
 * an invented name is wrong.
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
 * The resolvers every routing surface needs to name a tuple.
 *
 * They always travel together - an account label with a raw model slug beside
 * it is exactly the half-resolved state this exists to prevent - so helpers
 * take this rather than positional arguments.
 */
export interface FallbackIdentityResolvers {
  readonly labelFor: FallbackProfileLabelResolver;
  readonly modelLabelFor: FallbackModelLabelResolver;
  readonly effortLabelFor: FallbackEffortLabelResolver;
}

const NO_MODEL_HARNESSES: readonly GuiHarnessId[] = [];

/** One harness's model catalogue, as `agent.gui.listModels` answers it. */
type GuiModelCatalogue = ResponseOfMethod<
  HostRpcRegistry,
  "agent.gui.listModels"
>["models"];

/** What one harness's catalogue read has produced so far. */
interface ModelCatalogueRead {
  readonly models: GuiModelCatalogue | undefined;
  /**
   * Loaded, or failed and not coming - never "still in flight".
   *
   * SETTLED rather than loaded, and the distinction is a bound rather than a
   * nicety. The only caller that asks is one that must decide whether WAITING
   * would help, and a catalogue whose read failed will never resolve; a caller
   * that waited for "loaded" would wait forever and say nothing at all. Failed
   * counts as settled, that caller proceeds with the raw slug, and the user is
   * told something true rather than left in silence.
   */
  readonly settled: boolean;
}

/**
 * The questions a surface can ask of a set of model catalogues.
 *
 * Almost every caller wants only the label and takes {@link
 * useFallbackModelLabels}: a card renders whatever is resolved now and
 * repaints when more arrives, so "not yet" costs it nothing.
 * The routing chooser also reads the failed model's advertised tier labels
 * from this same availability-gated, null-directory catalogue.
 *
 * `settledFor` exists for the one surface that cannot repaint - the transcript
 * announcer CONSUMES a confirmed manual switch, advancing a sequence counter so
 * the event is never observed again, which makes whatever name it held at that
 * instant the name that user hears permanently.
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
 * Every harness a pending fallback can NAME a model for. Three, not two.
 *
 * The account that failed, where the chat has BEEN moved (`targetTuple`), and
 * where it is still only PLANNED to move (`impendingAction.target`). That third
 * one is the whole cancellation window: the host writes `targetTuple` only once
 * a destination is committed, so throughout the grace hold - exactly while the
 * user is deciding - the destination exists only as the planned tuple. A
 * subject list without it leaves that catalogue unsubscribed and the planned
 * model named by its raw slug for the entire window it is being approved in.
 *
 * Shared rather than spelled out per caller because the card and the transcript
 * announcer must name the same places; two hand-written lists is how one of
 * them silently ends up a tuple short, which is the bug this replaced.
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
 * Resolves model slugs to catalogue labels for the tuples one surface renders.
 *
 * ## Why this exists
 *
 * Every routing surface printed `tuple.model` raw, so a countdown card read
 * "Switching to claude-fable-5-1[1m] · medium on Simar Personal" - a provider's
 * internal identifier, bracket suffix and all, in a sentence a user is supposed
 * to make a decision from. The settings page has resolved slugs to labels since
 * it shipped (`catalogModelForFamily(models, resolved)?.label`); the chat
 * surfaces simply never did, so one product named one model two ways depending
 * on which screen you were looking at.
 *
 * ## Shape
 *
 * A resolver FUNCTION, exactly like {@link useFallbackProfileLabels} beside it,
 * and for the same reason: a surface names several tuples from one read - the
 * countdown card's failed and target pair, the return banner's preferred and
 * fallback pair, a menu's worth of rows - and a hook per tuple would issue a
 * query per chip.
 *
 * ## Cost
 *
 * One `agent.gui.listModels` per DISTINCT harness named in `tuples`, which is
 * one or two in practice and never the rail. It rides the shared cache slot the
 * app-load prefetcher already fills with the same cache-only contract
 * (`staleTime`/`gcTime: Infinity`), so on a warm host this adds no request at
 * all - this is the "label surfaces warming their one subject harness" lane the
 * catalogue module documents, widened only to the two subjects a hop has.
 *
 * Gated on AVAILABILITY as that lane requires: a failed tuple is durable and
 * can name a harness the user has since disabled or never installed, and an
 * availability-blind read would hit that provider's `listModels` and retry the
 * failure on every mount of the card.
 */
export function useFallbackModelCatalogues(
  client: HostClient<HostRpcRegistry> | null,
  /**
   * The harnesses whose catalogues this surface needs, `null` entries ignored.
   *
   * Harness IDS rather than tuples, because that is all the hook reads and a
   * caller does not always hold a tuple: the transcript announcer resolves its
   * subjects inside an effect event, off live store state, so it subscribes to
   * the ids it needs and never assembles an array of tuples at render.
   */
  harnessIdsInPlay: ReadonlyArray<string | null>,
  enabled: boolean,
): FallbackModelCatalogues {
  const harnessesQuery = useGuiHarnessesQueryForClient(client, {
    enabled,
    subscribed: enabled,
  });
  const available = harnessesQuery.data?.harnesses;

  // What ends a wait is a read that CANNOT RUN - not one that failed. Both
  // query hooks below disable on `client === null || !readiness.canExecute`
  // (`use-host-query.ts`, `use-host-queries.ts`), and a disabled query sits at
  // `isPending` with nothing scheduled behind it, so every settlement arm in
  // this hook has to treat that as answered or hold forever. Read from the same
  // hook those two use, against the same client, so the three cannot disagree.
  //
  // `canExecute` alone is the whole gate, not half of it: the snapshot sets
  // `hasRpcEndpoint` to `client !== null && ...`, so a null client already
  // forces `canExecute` false. Restating the client test would be a second
  // spelling of one condition, free to drift from it.
  const readsFrozen = !useReactiveHostReadiness(client).canExecute;

  // The wanted harnesses as a stable STRING, computed every render rather than
  // memoised on `tuples`.
  //
  // `tuples` is a fresh array literal at most call sites - a card assembles it
  // from its own props each render - so a memo keyed on it would rebuild on
  // every frame anyway, and keying a memo on a value DERIVED from it is the
  // shape that needs a lint suppression. Deriving the string directly is both
  // honest and cheaper: it is a set over one to three ids, and the string is
  // what the memos below actually depend on. A harness id is an enum slug and
  // cannot contain a space, so the join and split are exact inverses.
  const wantedKey = [
    ...new Set(harnessIdsInPlay.flatMap((id) => (id === null ? [] : [id]))),
  ]
    .sort()
    .join(" ");

  const harnessIds = useMemo<readonly GuiHarnessId[]>(() => {
    if (available === undefined || wantedKey === "") return NO_MODEL_HARNESSES;
    // `available && enabled`, not `available` alone. The two are separate wire
    // fields and a DISABLED harness can still report itself available, so the
    // bare check let one into `requests` and issued `listModels` against a
    // provider the user had switched off. That is not merely a wasted call:
    // `useGuiHarnessModelsWarmup`'s contract spells out the consequence - an
    // errored query refetches on the next enabled mount, so the failure retries
    // for as long as the surface keeps mounting. `available && enabled` is also
    // exactly how the catalog itself defines a settled-usable row
    // (`lastSettledAvailable`), so this agrees with its own source.
    //
    // The cost is accepted and documented in that same contract: a tuple
    // persisted by a historical chat can name a harness that is now disabled,
    // and its model then shows as the raw slug. A slug for a provider the user
    // turned off is the honest answer; a retrying request for it is not.
    const availableIds = new Set(
      available.flatMap((harness) =>
        harness.available && harness.enabled ? [harness.id] : [],
      ),
    );
    return wantedKey.split(" ").flatMap((harnessId) => {
      // `safeParse` rather than trusting the id: a tuple's harness is typed as
      // the wire's `HarnessId`, and only a `GuiHarnessId` has a GUI model
      // catalogue to ask about. The two unions list the same members today, so
      // this refuses nothing - it is here because they are SEPARATELY declared,
      // and the first terminal-only vendor would otherwise reach `listModels`
      // for a harness that has no catalogue.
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

  // `combine` projects to catalogue DATA rather than handing back the result
  // array, and it is not an optimisation. `useQueries` returns a FRESH
  // result-array reference on every render, so without this the memo below -
  // and therefore the resolver it returns - was rebuilt every frame. For the
  // cards that is only wasted work; for the transcript announcer it is a
  // correctness problem, because that surface lists this resolver in an
  // effect's dependencies, and an unstable resolver would re-run the effect on
  // every render. TanStack structurally shares the COMBINED value, so this
  // array stays referentially stable for as long as the catalogues do.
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
        // Answered, failed, or not running. The last two arms read the
        // CONDITIONS that disable the query rather than inferring idleness from
        // the result, and that is the load-bearing choice: a DISABLED query
        // sits at `isPending` with `isFetching` false forever, so a
        // `!isFetching` test would call it settled - but so is a query that has
        // mounted and not yet started its fetch, and calling THAT settled is
        // precisely the premature answer this flag exists to prevent.
        //
        // `enabled` alone was not the whole condition: `useHostQueries`
        // disables on an unbound client and on un-settled readiness too, so a
        // cold slot on a restarting host held every caller indefinitely.
        //
        // `isError` DOES belong here, unlike in the availability wait below,
        // and the difference is a fact about the method rather than a judgement
        // call: `agent.gui.listModels` is declared `poll: null`, so a failure
        // is the end of that read. `agent.gui.listHarnesses` is a condition-
        // poll method whose error lanes re-issue, so there the same flag means
        // the opposite thing. See the note in `unsettled`.
        settled: result.isSuccess || result.isError || !enabled || readsFrozen,
      })),
  });

  // One map per catalogue read rather than a linear scan per chip: a menu
  // resolves one label per row, and re-walking a provider's whole model array
  // for each of them is the accidental O(rows x models) this avoids - the same
  // argument the profile resolver's own memo makes.
  // NESTED maps rather than one map under a composite `harness<sep>slug` key.
  // A composite key needs a separator that appears in neither half, and a model
  // slug is provider-authored free text - `claude-fable-5-1[1m]` already
  // carries brackets - so any separator choice is an assumption about a string
  // we do not own. Nesting has no separator to choose and no pair of distinct
  // inputs can collide.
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

  // Keyed off the WANTED ids, not off `harnessIds`, and that distinction is the
  // whole of this memo.
  //
  // `harnessIds` is what survived two filters - the harness list having
  // arrived, and the row being available - so an id still waiting on EITHER is
  // absent from it. Walking only `harnessIds` therefore reported every such id
  // settled: before `agent.gui.listHarnesses` answers, that is every id in
  // play, which is exactly the premature answer the model-catalogue `settled`
  // flag exists to prevent, one layer higher up. The manual-switch announcer
  // CONSUMES its event, so a single settled-too-early read there names the raw
  // slug permanently.
  const unsettled = useMemo(() => {
    const pendingIds = new Set<string>();
    // Nothing is in flight when the hook is off, matching `settled`'s own third
    // arm - a disabled query sits at `isPending` forever and waiting on it
    // would never end.
    if (!enabled) return pendingIds;
    // The same `safeParse` gate `harnessIds` applies, and for the same reason
    // turned around: a harness with no GUI catalogue never has `listModels`
    // called for it, so there is nothing here to wait FOR. Deferring on one
    // would hold an announcement open against a request that is never going to
    // be made - the failure `settledFor`'s own note below warns about, arrived
    // at from the other direction. Applied to the WANTED list rather than per
    // branch, because it is a fact about the id alone and holds before the
    // harness list has said anything.
    const wanted =
      wantedKey === ""
        ? []
        : wantedKey
            .split(" ")
            .filter((id) => guiHarnessIdSchema.safeParse(id).success);

    // A FROZEN harness read settles the availability wait. Note what this
    // deliberately does not test: `isError`.
    //
    // `agent.gui.listHarnesses` is a condition-poll method, and BOTH of its
    // error lanes - `harnesses.initial-error` and `harnesses.stale-error` -
    // are spreads of the 800ms `harnesses.pending` lane
    // (`host-method-policy-table.ts`), which the episode coordinator enters on
    // a failure with or without retained data. Those queries are pinned
    // `retry: false`, so one dropped frame reaches `status: "error"` by itself.
    // An `isError` test here therefore fires on the COMMONEST failure there is
    // - a single missed tick mid-probe - and settling then consumes the
    // announcement with a raw slug that the answer arriving 800ms later can no
    // longer correct. That is the unrecoverable direction of this trade, spent
    // on a condition that repairs itself.
    //
    // The wait it looks like it is protecting against is not indefinite either:
    // the announcer HOLDS rather than consumes, returning the old sequence so a
    // later observation sees the event as new again, and it lists these
    // catalogues among its dependencies precisely so the frame an answer lands
    // on re-observes. A failing poll makes the sentence LATE, bounded by the
    // lane's 5s ceiling. Only a read that cannot run at all makes it silent,
    // and that is the condition tested here.
    if (available === undefined) {
      if (!readsFrozen) for (const id of wanted) pendingIds.add(id);
      return pendingIds;
    }

    // Model reads below are still honoured: this gate is only about waiting for
    // an AVAILABILITY verdict that genuinely is not coming.
    if (!readsFrozen) {
      const rowById = new Map(available.map((row) => [String(row.id), row]));
      for (const id of wanted) {
        const row = rowById.get(id);
        // Pending is not an unavailable verdict. A row still deciding gets left
        // out of `harnessIds` by the `available` filter above, so without this
        // it would read settled while its answer - and the catalogue fetch that
        // follows it - are both still outstanding.
        //
        // `row.enabled`, and NOT `lastSettledAvailable !== false`, which this
        // used to test. That field answers "what did we last conclude", and the
        // question here is "is an answer still coming" - a re-probe of a row
        // that previously answered unavailable can succeed, and settling on its
        // stale negative consumed the announcement with a raw slug that no
        // later resolution could correct. The accumulator's own negative guard
        // exists to stop stale MODELS being resurrected mid-probe, which is a
        // different question from whether a one-shot sentence should wait.
        //
        // The `enabled` gate has to be explicit because dropping the old field
        // would otherwise let disabled rows through: the accumulator forces
        // `lastSettledAvailable` false whenever `enabled` is false, so that
        // test had been doing this filtering as a side effect.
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
      // An id NOBODY asked about reads settled, and that is the safe default
      // rather than an oversight: this set holds the subjects a caller listed
      // and is still waiting on, so an id outside it has no read in flight for
      // anyone to wait for. A caller that treated "unknown" as unsettled would
      // block on a request that was never going to be made.
      settledFor: (harnessId: string): boolean => !unsettled.has(harnessId),
    }),
    [byHarness, unsettled],
  );
}

/**
 * The label half of {@link useFallbackModelCatalogues}, for the surfaces that
 * only ever need to name a model.
 *
 * Which is nearly all of them: a card, a chip or a menu row renders whatever is
 * resolved at this frame and repaints when the catalogue lands, so it has no
 * use for `settledFor` and should not have to destructure past it.
 */
export function useFallbackModelLabels(
  client: HostClient<HostRpcRegistry> | null,
  harnessIdsInPlay: ReadonlyArray<string | null>,
  enabled: boolean,
): FallbackModelLabelResolver {
  return useFallbackModelCatalogues(client, harnessIdsInPlay, enabled).labelFor;
}

/**
 * A DESTINATION as every fallback surface names it.
 *
 * One description feeding a menu row's title, a card's headline and the
 * transcript announcer's sentence, because those three were saying different
 * things about one place. The card said "Switching to Local sign-in" - an
 * account name with no provider and no model - while the menu row beside it
 * said `Codex · gpt`, the equivalence-group FAMILY rather than the model the
 * click would actually launch. A user could not tell from either which model
 * they were about to run, and the two surfaces disagreed about the same row.
 */
export interface FallbackDestinationDescription {
  /** "Claude Code" - `PROVIDER_DISPLAY_NAMES`, never a harness id. */
  readonly providerLabel: string;
  /** The profile's label, "Local sign-in", or a short id prefix. */
  readonly profileLabel: string;
  /** The model's label, resolved through the catalogue. */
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

/**
 * A committed run tuple as a destination - the card's and the announcer's side.
 *
 * A tuple's `model` IS resolved by construction: it is what the engine will
 * launch.
 */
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
 * "Codex · gpt-6-astra · high on Local sign-in" - the one sentence a card
 * headline and the transcript announcer both name a destination with.
 *
 * `includeProvider` is the caller's fact, not this function's: only the caller
 * knows what the chat is moving FROM. A same-provider account switch reading
 * "Claude Code · … on work" would put the provider in front of a user for whom
 * nothing about the provider changed, and a cross-provider one that omitted it
 * would hide the only part that did.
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
 * Which pending offer a sentence is being asked for.
 *
 * A union rather than two functions because the announcer wants one call and
 * one dedupe key, and because the two share every rule that matters: the
 * destination is named the same way, and the provider clause appears iff the
 * chat is crossing providers. What differs is only which tuple is the source
 * and which is the destination - and for a return those are the exact reverse
 * of the forward switch.
 */
export type FallbackIdentitySubject =
  | { readonly kind: "fallback"; readonly pending: PendingFallback }
  | { readonly kind: "return"; readonly pending: PendingReturn };

/**
 * The resolved-identity sentence for a pending fallback or a return offer.
 *
 * The SAME string the grace card's headline renders, which is the point of
 * exporting it: an announcement that named a destination differently from the
 * row the user is looking at would be a second voice describing one event.
 *
 * `null` for a fallback the host has not named a destination for yet - a hold
 * whose candidate walk is still running, or a `notify` rung with nowhere to go.
 * A return always has one: the preferred tuple is where the chat came from.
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
 * Where a pending fallback is heading, or `null`.
 *
 * The COMMITTED target first, the host's PREDICTION second, and the order is
 * the contract rather than a preference: `targetTuple` is written once a
 * destination is settled (by the user's pick or the engine's own commit),
 * while `impendingAction.target` is what the host expects to do when the
 * window ends. Once a destination is settled both carry it, so the fallback
 * only ever supplies an answer where there would otherwise be none.
 *
 * That "otherwise none" was the whole of the cancel window until the host
 * began publishing a plan: the frame carried `targetTuple: null` for the
 * entire hold, because the engine resolved and committed only after expiry -
 * so a card could count down at the user without ever saying what it was
 * counting down to.
 *
 * The single place that decision is made, so the card, the menu and the
 * transcript announcer cannot end up naming three different destinations.
 */
function pendingFallbackDestinationTuple(
  pending: PendingFallback,
): ChatRunSettings | null {
  if (pending.targetTuple !== null) return pending.targetTuple;
  const impending = pending.impendingAction;
  return impending === null ? null : impending.target;
}

/**
 * Whether a pending fallback is RESUMING the tuple that failed rather than
 * moving the chat off it.
 *
 * The wait rung's resume is the pending fallback shaped like that: once the
 * reset arrives, the host commits the FAILED tuple as the target and runs the
 * same switching phases a move runs, so `switching` names a destination that is
 * where the chat already is. Every surface that said "Switching to …" off that
 * destination told the user the chat had moved to the model it never left.
 *
 * The host's sameness rule - provider, model and account, the triple the
 * restamps select by - applied to the destination
 * {@link pendingFallbackDestinationTuple} names, so this cannot disagree with
 * the sentence it stands in for about which tuple is the destination.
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
 * Whether the countdown's refusal is "Sign in instead" rather than a plain
 * "Don't switch".
 *
 * Only a signed-out traversal, and only one that HAS somewhere to sign in: a
 * harness with no provider-CLI account (`providerCliIdForHarness` → `null`)
 * would cancel the switch and then open nothing. One predicate for the card
 * that draws the button and the announcer that names it, so the spoken
 * instruction can never point at a button the card does not have.
 */
export function pendingFallbackOffersSignIn(pending: PendingFallback): boolean {
  return (
    pending.reason === "auth" &&
    providerCliIdForHarness(pending.failedTuple.harnessId) !== null
  );
}

/**
 * A run tuple as a card names it.
 *
 * Pure, taking the label resolver as an argument, so one providers read serves
 * every tuple a surface renders and so this is testable without a host.
 */
export function fallbackTupleIdentity(
  tuple: Pick<ChatRunSettings, "harnessId" | "model" | "profileId">,
  labelFor: FallbackProfileLabelResolver,
  modelLabelFor: FallbackModelLabelResolver,
): FallbackTupleIdentity {
  const harnessId = tuple.harnessId;
  // Two questions, deliberately answered by two different projections. The
  // LABEL asks "what do we call this provider", and every shipped harness has
  // an answer - `traycer` included, which is why the total projection is the
  // one that feeds it. `providerId` asks "is there a provider-CLI account
  // behind this", which is what the sign-in affordance routes on, and there
  // the honest answer for `traycer` is no. Reading one from the other would
  // either print a harness id in the copy or offer a sign-in that leads
  // nowhere.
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
