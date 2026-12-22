import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient, type QueryState } from "@tanstack/react-query";
import { z } from "zod";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import type {
  EnvironmentNotice,
  EnvironmentStatusResponseV13,
} from "@traycer/protocol/host/environment-schemas";
import {
  findTierConflicts,
  type FallbackPolicy,
  type FallbackRungKind,
} from "@traycer/protocol/host/fallback-policy";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { FallbackBehaviorGroup } from "@/components/settings/panels/fallback/fallback-behavior-group";
import { FallbackLadderEditor } from "@/components/settings/panels/fallback/fallback-ladder-editor";
import { FallbackOverridesMatrix } from "@/components/settings/panels/fallback/fallback-overrides-matrix";
import { FallbackTierGroupsEditor } from "@/components/settings/panels/fallback/fallback-tier-groups-editor";
import { FALLBACK_ADD_GROUP_ATTRIBUTE } from "@/components/settings/panels/fallback/fallback-removal-focus";
import { FallbackConflictAnnouncementsProvider } from "@/components/settings/panels/fallback/fallback-conflict-announcements-provider";
import { FallbackPolicySummary } from "@/components/settings/panels/fallback/fallback-policy-summary";
import { useFallbackCatalogOptionsForClient } from "@/components/settings/panels/fallback/fallback-catalog-options";
import {
  toKeyedGroups,
  applyGroupsInverse,
  tierGroupDefaultChoiceGeneration,
  withTierGroups,
  type KeyedGroup,
} from "@/components/settings/panels/fallback/fallback-tier-group-keys";
import {
  clearPolicyOverride,
  clearPolicyOverrides,
} from "@/components/settings/panels/fallback/fallback-overrides-model";
import {
  fallbackDisplayOrder,
  fallbackDisplayOrderEnabling,
  moveFallbackRung,
  fallbackLadderFrom,
} from "@/components/settings/panels/fallback/fallback-policy-draft";
import { fallbackPolicySchema } from "@traycer/protocol/host/fallback-policy";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useConfigurationModelRoutingQuery } from "@/hooks/environment/team/use-model-routing-query";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  FallbackTestModelButton,
  FallbackTestModelPanel,
} from "@/components/settings/panels/fallback/fallback-test-model-panel";
import { useConfigurationRoutingPreviewQuery } from "@/hooks/environment/team/use-routing-preview-query";
import { useFallbackInFlightCountQueryForClient } from "@/hooks/providers/use-fallback-in-flight-count-query";
import {
  useHostMethodSchemaVersion,
  useHostMethodSupport,
} from "@/hooks/host/use-host-supports-method";
import { TeamViewingHostReadContext } from "@/components/settings/host-scope/team-viewing-host-read-context";
import {
  useEnvironmentHostReadQuery,
  type EnvironmentHostRead,
} from "@/hooks/environment/use-environment-host-read-query";
import { useEnvironmentStatusQuery } from "@/hooks/environment/use-environment-status-lifecycle";
import { hostEnvironmentBindingQueryKey } from "@/hooks/environment/use-host-environment-bindings-query";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { HostRuntimeContext, useHostBinding } from "@/lib/host";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  NO_NOTICES,
  PersonalPageContext,
  type PersonalPageContextValue,
} from "@/components/settings/personal/personal-page-context";
import { personalHostStateOf } from "@/components/settings/personal/personal-page-status";
import {
  useEnvironmentNoticesRead,
  useEnvironmentStatusRead,
  type EnvironmentRead,
} from "@/hooks/environment/use-environment-reads";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import {
  useCanEditConfiguration,
  useConfigurationSource,
  useConfigurationIsPersonal,
} from "./configuration-source";
import { ConfigurationReadFailed } from "./team-read-failed";
import {
  accountProfileRows,
  answeredProfileRecords,
} from "./account-profile-rows";
import {
  useCloudProviderApiKeyQuery,
  useCloudProviderKeyScope,
} from "@/hooks/providers/use-cloud-provider-api-key-query";

type TeamRoutingSnapshot = {
  readonly policy: FallbackPolicy;
  readonly revision: number | null;
  /** One per account; a policy names an account by any of its profile ids. */
  readonly profiles: readonly {
    readonly profileIds: readonly string[];
    readonly name: string;
    readonly enabled: boolean;
  }[];
};

function resetReadback(
  current: QueryState<{ revision: number | null }> | undefined,
  updateCount: number,
): "waiting" | "present" | "absent" {
  if (
    current === undefined ||
    current.status !== "success" ||
    current.fetchStatus !== "idle" ||
    current.isInvalidated ||
    current.dataUpdateCount <= updateCount ||
    current.data === undefined
  )
    return "waiting";
  return current.data.revision === null ? "absent" : "present";
}

export function TeamModelRouting(): ReactNode {
  const personal = useConfigurationIsPersonal();
  const source = useConfigurationSource();
  const viewerId = useCloudChatViewerId();
  const queryClient = useQueryClient();
  const physicalBinding = useMatchingRoutingBinding();
  const query = useConfigurationModelRoutingQuery();
  const read = useBoundedRead(query);
  const records = answeredProfileRecords(
    useCloudProviderApiKeyQuery(useCloudProviderKeyScope()),
  );
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const [focusAfterReset, setFocusAfterReset] = useState<{
    readonly environmentId: string;
    readonly viewerId: string;
    readonly updateCount: number;
  } | null>(null);
  const handledReset = useRef<typeof focusAfterReset>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  let editor: ReactNode = null;
  if (query.data !== undefined && !records.waiting) {
    const snapshot: TeamRoutingSnapshot = {
      policy: query.data.policy,
      revision: query.data.revision,
      profiles: accountProfileRows(query.data.profileItems, records.list).map(
        (row) => ({
          profileIds: row.profileIds,
          name: row.item.profile.name,
          enabled: row.item.profile.enabled,
        }),
      ),
    };
    editor = (
      <FallbackConflictAnnouncementsProvider key={snapshot.revision}>
        <TeamRoutingEditor
          snapshot={snapshot}
          onIssue={setIssue}
          physicalBinding={physicalBinding}
          prepareResetFocus={(environmentId) => {
            const key = environmentCloudQuery(
              "environment.configuration.items",
              { environmentId },
              viewerId,
              ["model-routing"],
            ).queryKey;
            const updateCount =
              queryClient.getQueryState(key)?.dataUpdateCount ?? 0;
            return () =>
              setFocusAfterReset({ environmentId, viewerId, updateCount });
          }}
        />
      </FallbackConflictAnnouncementsProvider>
    );
  }
  useLayoutEffect(() => {
    if (focusAfterReset === null || handledReset.current === focusAfterReset)
      return;
    if (
      source.kind !== "pool" ||
      source.environmentId !== focusAfterReset.environmentId ||
      viewerId !== focusAfterReset.viewerId
    ) {
      handledReset.current = focusAfterReset;
      return;
    }
    const key = environmentCloudQuery(
      "environment.configuration.items",
      { environmentId: focusAfterReset.environmentId },
      focusAfterReset.viewerId,
      ["model-routing"],
    ).queryKey;
    const answer = resetReadback(
      queryClient.getQueryState<{ revision: number | null }>(key),
      focusAfterReset.updateCount,
    );
    if (answer === "waiting") return;
    if (answer === "present") {
      handledReset.current = focusAfterReset;
      return;
    }
    if (query.data?.revision !== null || records.waiting) return;
    handledReset.current = focusAfterReset;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    editorRef.current
      ?.querySelector<HTMLButtonElement>(`[${FALLBACK_ADD_GROUP_ATTRIBUTE}]`)
      ?.focus();
  }, [
    focusAfterReset,
    query.dataUpdatedAt,
    query.data?.revision,
    query.isFetching,
    queryClient,
    records.waiting,
    source,
    viewerId,
  ]);
  return (
    <RoutingPersonalComputerStatus physicalBinding={physicalBinding}>
      <SettingsPanelShell
        title="Model routing"
        description={
          personal
            ? "Applies to your agents on every computer and sandbox running Personal."
            : "How agents recover when an account or model cannot continue."
        }
        bodyClassName="flex flex-col gap-4 overflow-visible rounded-none border-none bg-transparent"
      >
        <ConfigurationWriteFeedback issue={issue} />
        {editor === null && !read.failed ? (
          <SettingsPageLoading>Loading model routing…</SettingsPageLoading>
        ) : null}
        {read.failed ? (
          <ConfigurationReadFailed page="model routing" onRetry={read.retry} />
        ) : null}
        <div ref={editorRef} className="contents">
          {editor}
        </div>
      </SettingsPanelShell>
    </RoutingPersonalComputerStatus>
  );
}

/** The matching Personal computer supplies its existing notices and Undo handoff. */
function RoutingPersonalComputerStatus(props: {
  readonly physicalBinding: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly children: ReactNode;
}): ReactNode {
  const previous = useContext(PersonalPageContext);
  const ambient = useHostBinding();
  const personal = useConfigurationIsPersonal();
  const canEdit = useCanEditConfiguration();
  const binding = props.physicalBinding;
  const status = useEnvironmentStatusRead(
    binding?.hostClient ?? null,
    binding?.hostId ?? null,
    personal && canEdit && binding !== null,
  );
  const active =
    personal &&
    canEdit &&
    binding !== null &&
    status.data?.principal?.kind === "personal";
  const notices = useEnvironmentNoticesRead(active);
  const value = routingPersonalContext({
    previous,
    binding,
    status,
    notices: notices.data?.notices ?? NO_NOTICES,
    active,
  });
  return (
    <HostRuntimeContext.Provider value={value !== previous ? binding : ambient}>
      <PersonalPageContext.Provider value={value}>
        {props.children}
      </PersonalPageContext.Provider>
    </HostRuntimeContext.Provider>
  );
}

function routingPersonalContext(input: {
  readonly previous: PersonalPageContextValue | null;
  readonly binding: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly status: EnvironmentRead<EnvironmentStatusResponseV13>;
  readonly notices: readonly EnvironmentNotice[];
  readonly active: boolean;
}): PersonalPageContextValue | null {
  const { previous, binding, status, notices, active } = input;
  if (!active || previous === null || binding === null) return previous;
  return {
    ...previous,
    hostId: binding.hostId,
    client: binding.hostClient,
    hostName:
      binding.hostId === null
        ? ""
        : (binding.hostClient.resolveHostById(binding.hostId)?.label ?? ""),
    state: personalHostStateOf(status),
    notices: notices.filter((notice) => notice.kind === "fallback_policy"),
  };
}

/** A cancelled read can restore old success; confirmation needs a newer update on this key. */
function useRoutingBindingConfirmation(
  evidence: string | null,
  hostId: string | null,
  viewerId: string,
  placement: EnvironmentHostRead,
): boolean {
  const queryClient = useQueryClient();
  const keyIdentity =
    hostId === null
      ? null
      : queryClient.defaultQueryOptions({
          queryKey: hostEnvironmentBindingQueryKey(hostId, viewerId),
        }).queryHash;
  const subscribe = useCallback(
    (notify: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type === "updated" && event.query.queryHash === keyIdentity)
          notify();
      }),
    [keyIdentity, queryClient],
  );
  const snapshot = useCallback(
    () =>
      keyIdentity === null
        ? 0
        : (queryClient.getQueryCache().get(keyIdentity)?.state
            .dataUpdateCount ?? 0),
    [keyIdentity, queryClient],
  );
  const updates = useSyncExternalStore(subscribe, snapshot, snapshot);
  const identity =
    evidence === null ? null : JSON.stringify([evidence, keyIdentity]);
  const [observed, setObserved] = useState({ identity, generation: 0 });
  const [armed, setArmed] = useState<{ proof: string; updates: number } | null>(
    null,
  );
  const changed = observed.identity !== identity;
  const generation = observed.generation + (changed ? 1 : 0);
  if (changed) setObserved({ identity, generation });
  const proof =
    identity === null ? null : JSON.stringify([identity, generation]);
  const refetch = placement.kind === "binding" ? placement.query.refetch : null;
  useEffect(() => {
    if (proof === null || hostId === null || refetch === null) return;
    let current = true;
    const key = hostEnvironmentBindingQueryKey(hostId, viewerId);
    if (
      queryClient.defaultQueryOptions({ queryKey: key }).queryHash !==
      keyIdentity
    )
      return;
    void queryClient
      .cancelQueries({
        queryKey: key,
        exact: true,
      })
      .then(() => {
        if (
          !current ||
          queryClient.defaultQueryOptions({
            queryKey: hostEnvironmentBindingQueryKey(hostId, viewerId),
          }).queryHash !== keyIdentity
        )
          return;
        setArmed({
          proof,
          updates: queryClient.getQueryState(key)?.dataUpdateCount ?? 0,
        });
        return refetch();
      })
      .catch(ignoreError);
    return () => {
      current = false;
    };
  }, [hostId, keyIdentity, proof, queryClient, refetch, viewerId]);
  if (
    proof === null ||
    hostId === null ||
    placement.kind !== "binding" ||
    armed?.proof !== proof
  )
    return false;
  const state = queryClient.getQueryState(
    hostEnvironmentBindingQueryKey(hostId, viewerId),
  );
  return (
    state !== undefined &&
    updates > armed.updates &&
    state.dataUpdatedAt === placement.query.dataUpdatedAt
  );
}

function routingBindingEvidence(input: {
  readonly environmentId: string | null;
  readonly viewerId: string;
  readonly hostId: string | null;
  readonly requesterHostId: string | null;
  readonly canExecute: boolean;
  readonly statusSupported: boolean | null;
  readonly listed: EnvironmentHostSummary | undefined;
  readonly placement: EnvironmentHostRead;
  readonly statusIdentity: string | null;
}): string | null {
  const {
    environmentId,
    viewerId,
    hostId,
    requesterHostId,
    canExecute,
    statusSupported,
    listed,
    placement,
    statusIdentity,
  } = input;
  if (
    environmentId === null ||
    hostId === null ||
    requesterHostId !== hostId ||
    !canExecute ||
    statusSupported !== true ||
    viewerId.length === 0 ||
    listed === undefined
  ) {
    return null;
  }
  return JSON.stringify([
    environmentId,
    viewerId,
    hostId,
    listed.kind,
    listed.enrolledByUserId,
    listed.boundAt,
    listed.hasLocalRow,
    placement.kind,
    statusIdentity,
  ]);
}

function routingStatusIdentity(
  status: EnvironmentStatusResponseV13 | undefined,
): string | null {
  return status === undefined
    ? null
    : JSON.stringify([
        status.principal?.kind ?? null,
        status.bindingGeneration,
        status.stoppedAt,
      ]);
}

/** Only the physical computer bound to this environment supplies live facts. */
function useMatchingRoutingBinding() {
  const source = useConfigurationSource();
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const binding = useHostBinding();
  const physicalHostId = useReactiveLocalHostId();
  const physicalClient = useHostClientForHostId(physicalHostId);
  const requesterHostId = useRequesterHostId(physicalClient);
  const viewerId = useCloudChatViewerId();
  const readiness = useReactiveHostReadiness(physicalClient);
  const statusSupported = useHostMethodSupport(
    physicalHostId,
    "environment.status",
  );
  const placement = useEnvironmentHostReadQuery(
    physicalClient,
    physicalHostId,
    environmentId !== null &&
      physicalHostId !== null &&
      requesterHostId === physicalHostId &&
      statusSupported === true,
  );
  const status = useEnvironmentStatusQuery(physicalHostId, {
    client: physicalClient,
    options: { enabled: false },
  });
  const hosts = useConfigurationHostListQuery({
    environmentId: environmentId ?? "",
    enabled: environmentId !== null && physicalHostId !== null,
    poll: true,
  });
  const listed = !hosts.isError
    ? hosts.data?.hosts.find((host) => host.hostId === physicalHostId)
    : undefined;
  const evidence = routingBindingEvidence({
    environmentId,
    viewerId,
    hostId: physicalHostId,
    requesterHostId,
    canExecute: readiness.canExecute,
    statusSupported,
    listed,
    placement,
    statusIdentity: routingStatusIdentity(status.data),
  });
  const confirmed = useRoutingBindingConfirmation(
    evidence,
    physicalHostId,
    viewerId,
    placement,
  );
  const matching =
    confirmed &&
    placement.kind === "binding" &&
    !placement.query.isError &&
    !placement.query.isFetching &&
    placement.query.data?.environment.environmentId === environmentId;
  return useMemo(
    () =>
      matching &&
      binding !== null &&
      physicalClient !== null &&
      physicalHostId !== null
        ? { ...binding, hostId: physicalHostId, hostClient: physicalClient }
        : null,
    [binding, matching, physicalClient, physicalHostId],
  );
}

function useRoutingComputerPreview(
  groups: FallbackPolicy["tierGroups"],
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
) {
  const client = binding?.hostClient ?? null;
  const hostId = binding?.hostId ?? null;
  const preview = useConfigurationRoutingPreviewQuery(groups, client, hostId);
  const line = useHostMethodSchemaVersion(
    hostId,
    "providers.fallbackPolicy.previewTierGroups",
  );
  const canSimulate =
    line !== null &&
    ((line.major === 1 && line.minor >= 1) || line.major === 2);
  const catalog = useFallbackCatalogOptionsForClient(client, groups);
  return { binding, hostId, preview, canSimulate, catalog };
}

function validRoutingDraft(
  policy: FallbackPolicy,
  revision: number | null,
): boolean {
  return (
    (revision !== null ||
      policy.tierGroups.some((group) => group.candidates.length > 0)) &&
    fallbackPolicySchema.safeParse(policy).success
  );
}

function RoutingInFlightCount(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly id: string;
}): ReactNode {
  const viewerId = useCloudChatViewerId();
  const query = useFallbackInFlightCountQueryForClient(props.client, viewerId);
  const count = query.data?.inFlightCount ?? 0;
  return (
    <p
      id={props.id}
      className={count === 0 ? "sr-only" : "text-ui-xs text-muted-foreground"}
    >
      {count === 0 ? null : `${String(count)} in progress right now.`}
    </p>
  );
}

function useRoutingTestSession(hasBinding: boolean) {
  const [testing, setTesting] = useState(false);
  const [hadBinding, setHadBinding] = useState(hasBinding);
  if (hasBinding !== hadBinding) {
    setHadBinding(hasBinding);
    if (!hasBinding) setTesting(false);
  }
  return { testing, setTesting };
}

function TeamRoutingEditor(props: {
  readonly snapshot: TeamRoutingSnapshot;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly physicalBinding: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly prepareResetFocus: (environmentId: string) => () => void;
}): ReactNode {
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const { put, remove } = useConfigurationItemMutations();
  const isPending = put.isPending || remove.isPending;
  const panelId = useId();
  const countId = useId();
  const testButton = useRef<HTMLButtonElement | null>(null);
  const [policy, setPolicy] = useState(props.snapshot.policy);
  const [groups, setGroups] = useState<readonly KeyedGroup[]>(() =>
    toKeyedGroups(props.snapshot.policy.tierGroups),
  );
  const draftRef = useRef({ policy, groups });
  useLayoutEffect(() => {
    draftRef.current = { policy, groups };
  }, [policy, groups]);
  const [order, setOrder] = useState<readonly FallbackRungKind[]>(() =>
    fallbackDisplayOrder(policy.ladder),
  );
  const {
    binding: physicalBinding,
    hostId,
    preview,
    canSimulate,
    catalog,
  } = useRoutingComputerPreview(
    canEdit ? policy.tierGroups : props.snapshot.policy.tierGroups,
    props.physicalBinding,
  );
  const { testing, setTesting } = useRoutingTestSession(
    physicalBinding !== null,
  );
  const inFlight =
    physicalBinding === null ? null : (
      <RoutingInFlightCount client={physicalBinding.hostClient} id={countId} />
    );
  const labelFor = (profileId: string): string =>
    props.snapshot.profiles.find((profile) =>
      profile.profileIds.includes(profileId),
    )?.name ?? "Unavailable account";
  const changed =
    JSON.stringify(policy) !== JSON.stringify(props.snapshot.policy);
  const valid = validRoutingDraft(policy, props.snapshot.revision);
  const editGroups = (
    next: FallbackPolicy,
    nextGroups: readonly KeyedGroup[],
  ): void => {
    setPolicy(next);
    setGroups(nextGroups);
  };
  const restoreDefaults = (): void => {
    if (source.kind !== "pool") return;
    if (props.snapshot.revision === null) {
      const defaults = props.snapshot.policy;
      setPolicy(defaults);
      setGroups(toKeyedGroups(defaults.tierGroups));
      setOrder(fallbackDisplayOrder(defaults.ladder));
      return;
    }
    const environmentId = source.environmentId;
    const focusAfterSave = props.prepareResetFocus(environmentId);
    void remove
      .mutateAsync(
        {
          environmentId,
          kind: "fallback_policy",
          key: "fallback",
          os: null,
          revision: props.snapshot.revision,
        },
        {
          onSuccess: (result) => props.onIssue(configurationWriteIssue(result)),
        },
      )
      .then((result) => {
        if (result.outcome === "saved") focusAfterSave();
      })
      .catch(ignoreError);
  };
  const save = (): void => {
    if (source.kind !== "pool") return;
    put.mutate(
      {
        environmentId: source.environmentId,
        kind: "fallback_policy",
        key: "fallback",
        os: null,
        value: { document: z.json().parse(policy) },
        revision: props.snapshot.revision,
        from: null,
      },
      { onSuccess: (result) => props.onIssue(configurationWriteIssue(result)) },
    );
  };
  const renderTestPanel = (
    goToRow: (tierIndex: number, candidateIndex: number) => void,
  ): ReactNode => (
    <HostRuntimeContext.Provider value={physicalBinding}>
      <TeamViewingHostReadContext.Provider value>
        <FallbackTestModelPanel
          id={panelId}
          policy={policy}
          committedTiers={{
            tierGroups: policy.tierGroups,
            defaultTierGroupId: policy.defaultTierGroupId,
          }}
          catalog={catalog}
          conflicts={findTierConflicts(
            policy.tierGroups,
            catalog.catalogsByHarness,
          )}
          labelFor={labelFor}
          simulates={canSimulate}
          unsimulatedPreview={preview.data?.candidates ?? null}
          onClose={() => {
            setTesting(false);
            testButton.current?.focus();
          }}
          onGoToRow={goToRow}
        />
      </TeamViewingHostReadContext.Provider>
    </HostRuntimeContext.Provider>
  );
  if (!canEdit)
    return (
      <>
        {inFlight}
        <TeamRoutingReadOnly
          policy={props.snapshot.policy}
          profiles={props.snapshot.profiles}
          revision={props.snapshot.revision}
        />
      </>
    );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-ui-sm font-medium">Route automatically</span>
        <Switch
          aria-label="Route automatically"
          aria-describedby={physicalBinding === null ? undefined : countId}
          checked={policy.enabled}
          disabled={isPending}
          onCheckedChange={(enabled) => setPolicy({ ...policy, enabled })}
        />
      </div>
      {inFlight}
      {props.snapshot.revision === null ? (
        <p className="text-ui-xs text-muted-foreground">
          Each computer uses its default model tiers until you save a tier here.
        </p>
      ) : null}
      <p className="text-ui-xs text-muted-foreground">
        Accounts:{" "}
        {props.snapshot.profiles
          .filter((profile) => profile.enabled)
          .map((profile) => profile.name)
          .join(", ") || "None linked"}
        .
      </p>
      <fieldset disabled={isPending} className="flex min-w-0 flex-col gap-4">
        <FallbackLadderEditor
          displayOrder={order}
          enabled={new Set(policy.ladder)}
          profileStepHint={
            props.snapshot.profiles.filter((profile) => profile.enabled)
              .length < 2
              ? "No other accounts to switch to yet."
              : null
          }
          tierStepHint={null}
          onToggle={(rung, next) => {
            const enabled = new Set(policy.ladder);
            if (next) enabled.add(rung);
            else enabled.delete(rung);
            const nextOrder = next
              ? fallbackDisplayOrderEnabling(order, rung)
              : order;
            if (nextOrder !== order) setOrder(nextOrder);
            setPolicy({
              ...policy,
              ladder: [...fallbackLadderFrom(nextOrder, enabled)],
            });
          }}
          onMove={(from, to) => {
            const next = moveFallbackRung(order, from, to);
            if (next === order) return;
            setOrder(next);
            setPolicy({
              ...policy,
              ladder: [...fallbackLadderFrom(next, new Set(policy.ladder))],
            });
          }}
        />
        <FallbackBehaviorGroup
          policy={policy}
          onChange={setPolicy}
          status={null}
        />
        <FallbackTierGroupsEditor
          policy={policy}
          groups={groups}
          preview={preview.data?.candidates ?? null}
          labelFor={labelFor}
          catalog={catalog}
          patternsSupported
          conflicts={findTierConflicts(
            policy.tierGroups,
            catalog.catalogsByHarness,
          )}
          previewPending={preview.isFetching}
          previewUnavailable={preview.isError}
          onRetryPreview={() => {
            if (hostId !== null) redialHostForRetry(hostId);
            void preview.refetch();
          }}
          onChange={editGroups}
          onCommit={editGroups}
          onUndo={(inverse) => {
            const current = draftRef.current;
            const next = applyGroupsInverse(current.groups, inverse);
            if (next === current.groups) return;
            const base =
              inverse.kind === "group" &&
              inverse.wasDefault &&
              inverse.defaultChoiceGeneration ===
                tierGroupDefaultChoiceGeneration() &&
              current.policy.defaultTierGroupId === null
                ? { ...current.policy, defaultTierGroupId: inverse.group.id }
                : current.policy;
            setGroups(next);
            setPolicy(withTierGroups(base, next));
          }}
          onRestoreDefaults={restoreDefaults}
          restorePending={remove.isPending}
          noEnvironmentPolicy={props.snapshot.revision === null}
          status={null}
          headerAction={
            <FallbackTestModelButton
              offered={physicalBinding !== null && canSimulate}
              open={testing}
              panelId={panelId}
              buttonRef={testButton}
              onToggle={() => setTesting(!testing)}
            />
          }
          testPanel={
            testing && physicalBinding !== null ? renderTestPanel : null
          }
        />
        <FallbackOverridesMatrix
          policy={policy}
          rungOrder={order}
          onChange={setPolicy}
          onReset={(reason) =>
            setPolicy(
              reason === null
                ? clearPolicyOverrides(policy)
                : clearPolicyOverride(policy, reason),
            )
          }
          onUndo={() => {}}
          undo={null}
          attentionReason={null}
          previewUnconfirmed={false}
          status={null}
        />
      </fieldset>
      <TeamRoutingSave
        valid={valid}
        changed={changed}
        isPending={isPending}
        onReset={props.snapshot.revision === null ? restoreDefaults : null}
        onSave={save}
      />
    </div>
  );
}

function TeamRoutingReadOnly(props: {
  readonly policy: FallbackPolicy;
  readonly profiles: TeamRoutingSnapshot["profiles"];
  readonly revision: number | null;
}): ReactNode {
  if (props.revision === null)
    return (
      <p className="text-ui-sm text-muted-foreground">
        Each computer uses its default model tiers.
      </p>
    );
  return (
    <section className="flex flex-col gap-3 text-ui-sm">
      <FallbackPolicySummary
        policy={props.policy}
        tierLabels={null}
        accounts={
          <p>
            Accounts:{" "}
            {props.profiles.map((profile) => profile.name).join(", ") || "None"}
            .
          </p>
        }
      />
    </section>
  );
}

function TeamRoutingSave(props: {
  readonly valid: boolean;
  readonly changed: boolean;
  readonly isPending: boolean;
  readonly onReset: (() => void) | null;
  readonly onSave: () => void;
}): ReactNode {
  return (
    <>
      {!props.valid ? (
        <p role="status" className="text-ui-xs text-warning-foreground">
          Complete the model routing settings before saving.
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {props.onReset === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.isPending || !props.changed}
            onClick={props.onReset}
          >
            Reset to default
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          disabled={!props.changed || !props.valid || props.isPending}
          onClick={props.onSave}
        >
          Save{props.isPending ? <MutedAgentSpinner /> : null}
        </Button>
      </div>
    </>
  );
}
