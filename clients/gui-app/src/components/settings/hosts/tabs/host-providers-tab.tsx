import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient, type QueryStatus } from "@tanstack/react-query";
import {
  harnessIdOfOverride,
  isOwnHostSetting,
  type HostOverrideRow,
} from "@traycer-clients/shared/environment/host-overrides";
import {
  harnessIdOfProvider,
  providerIdOfHarness,
} from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  stripAntigravityNativeCapabilitiesForPreV1016,
  type ProviderCliState,
  type ProviderId,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { removedProfilesForProvider } from "@/components/providers/provider-profile-model";
import {
  CloudModelProvidersSection,
  type HostNativeModelProvider,
} from "@/components/settings/environment/cloud-model-providers-section";
import { CloudProviderPermissionsSection } from "@/components/settings/environment/cloud-provider-permissions-section";
import {
  antigravityAccountSelectionFor,
  useAntigravityAccountTabsAllowed,
  type AntigravityAccountSelection,
  type AntigravityAccountTabContext,
} from "@/components/settings/panels/antigravity-account-selection";
import { ProviderSectionSelect } from "@/components/settings/panels/provider-section-select";
import { PROVIDER_DESCRIPTIONS } from "@/components/settings/panels/provider-settings-tabs";
import { ProvidersLayout } from "@/components/settings/panels/providers-layout";
import { useProviderSectionLayout } from "@/components/settings/panels/use-provider-section-layout";
import { SettingsDetailHeader } from "@/components/settings/settings-master-detail";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { sourceBadgeLabel } from "@/components/settings/panels/model-provider-connect-model";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { useHostOverridesQuery } from "@/hooks/environment/use-host-overrides-query";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import {
  resolveCloudProviderEnabled,
  useEnvironmentItemsByIdQuery,
} from "@/hooks/environment/use-provider-environment-items";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import { cn } from "@/lib/utils";
import type { HostProviderSegment } from "@/stores/settings/hosts-page-store";
import "@/components/settings/environment/host-overrides.css";
import {
  HostCliSegment,
  HostProviderFocusKeyProvider,
} from "./providers/host-cli-segment";
import { HostConnectorsSegment } from "./providers/host-connectors-segment";
import { HostEnvSegment } from "./providers/host-env-segment";
import { HostPluginsSegment } from "./providers/host-plugins-segment";
import { HostSignInSegment } from "./providers/host-sign-in-segment";
import { useHostProviderExistingAuth } from "./host-provider-standing";
import {
  useHostLiveReadiness,
  useHostTabMeta,
  type HostLiveReadiness,
  type HostTabMeta,
} from "./providers/use-host-live-readiness";

const EMPTY_ITEMS: readonly ConfigurationItem[] = [];
const EMPTY_OVERRIDES: readonly HostOverrideRow[] = [];

const SEGMENT_ORDER: readonly {
  readonly id: HostProviderSegment;
  readonly label: string;
}[] = [
  { id: "sign-in", label: "Local sign-in" },
  { id: "cli", label: "CLI & Args" },
  { id: "env", label: "Env" },
  { id: "permissions", label: "Permissions" },
  { id: "model-providers", label: "Model Providers" },
  { id: "connectors", label: "Connectors" },
  { id: "plugins", label: "Plugins" },
];

export interface HostProvidersTabProps {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly canEdit: boolean;
  readonly remembered?: boolean;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
  readonly focusKey: string | null;
  readonly onSelect: (providerId: string, segment: HostProviderSegment) => void;
}

function segmentsForProvider(
  providerId: ProviderId | null,
): readonly { readonly id: HostProviderSegment; readonly label: string }[] {
  return SEGMENT_ORDER.filter(({ id }) => {
    if (id === "model-providers") return providerId === "opencode";
    // Traycer runs on the person's Traycer account, not on a CLI login.
    return id !== "sign-in" || providerId !== "traycer";
  });
}

interface ProviderEditorInput {
  readonly items: readonly ConfigurationItem[];
  readonly itemsFetching: boolean;
  readonly authFetchingFor: (providerId: ProviderId | null) => boolean;
  readonly liveFetching: boolean;
}

function providerReadsPending(
  args: ProviderEditorInput,
  requested: ProviderId | null,
): boolean {
  // A pending sign-in cannot override an explicit disable or opt Traycer in.
  const authCanEnable =
    requested === null ||
    resolveCloudProviderEnabled({
      providerId: requested,
      items: args.items,
      hasExistingAuth: true,
    });
  return (
    args.itemsFetching ||
    (authCanEnable && (args.authFetchingFor(requested) || args.liveFetching))
  );
}

function unavailableProviderMessage(args: {
  readonly targetProvider: ProviderId | null;
  readonly itemsStatus: QueryStatus;
  readonly fetchingProviders: boolean;
  readonly hostDisplayName: string;
}): string {
  if (args.itemsStatus === "error") return "Couldn’t load provider settings.";
  if (args.itemsStatus === "pending" || args.fetchingProviders)
    return "Loading providers…";
  if (args.targetProvider !== null) {
    return `${PROVIDER_DISPLAY_NAMES[args.targetProvider]} is off on ${args.hostDisplayName}.`;
  }
  return "No providers are enabled for this environment.";
}

function resolveActiveSegment(
  requested: HostProviderSegment | null,
  availableSegments: readonly { readonly id: HostProviderSegment }[],
): HostProviderSegment {
  if (
    requested !== null &&
    availableSegments.some((seg) => seg.id === requested)
  ) {
    return requested;
  }
  return "cli";
}

function resolveLiveProviderState(args: {
  readonly liveReadable: boolean;
  readonly data: ProvidersListResponse | undefined;
  readonly activeProvider: ProviderId | null;
  readonly antigravityTabsAllowed: boolean;
}): ProviderCliState | null {
  if (!args.liveReadable || args.data === undefined) return null;
  const raw =
    args.data.providers.find(
      (state) => state.providerId === args.activeProvider,
    ) ?? null;
  if (raw === null) return null;
  if (args.activeProvider === "antigravity" && !args.antigravityTabsAllowed) {
    return stripAntigravityNativeCapabilitiesForPreV1016(raw);
  }
  return raw;
}

function buildAntigravityContext(args: {
  readonly liveReadable: boolean;
  readonly activeProvider: ProviderId;
  readonly antigravityTabsAllowed: boolean;
  readonly liveState: ProviderCliState | null;
  readonly liveData: ProvidersListResponse | undefined;
  readonly selectedProfileId: string | null;
  readonly onSelectedProfileIdChange: (profileId: string | null) => void;
  readonly hostName: string;
}): AntigravityAccountTabContext | null {
  if (
    !args.liveReadable ||
    args.activeProvider !== "antigravity" ||
    !args.antigravityTabsAllowed ||
    args.liveState === null ||
    args.liveData === undefined
  ) {
    return null;
  }
  return {
    state: args.liveState,
    removedProfiles: removedProfilesForProvider(args.liveData, "antigravity"),
    selectedProfileId: args.selectedProfileId,
    onSelectedProfileIdChange: args.onSelectedProfileIdChange,
    onAddProfile: null,
    canAddProfile: false,
    addProfileDisabledReason: null,
    profileEnablementAvailable: false,
    profileEnablementPending: () => false,
    onSetProfileEnabled: () => undefined,
    computerName: args.hostName,
  };
}

function HostProviderActiveSegment(props: {
  readonly activeSegment: HostProviderSegment;
  readonly environmentId: string;
  readonly hostId: string;
  readonly canEdit: boolean;
  readonly focusKey: string | null;
  readonly overridesReady: boolean;
  readonly activeProvider: ProviderId;
  readonly activeHarnessId: string;
  readonly meta: HostTabMeta;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrides: readonly HostOverrideRow[];
  readonly readiness: HostLiveReadiness;
  readonly liveState: ProviderCliState | null;
  readonly liveStateLoading: boolean;
  readonly nativeModelProviders: readonly HostNativeModelProvider[];
  readonly antigravityContext: AntigravityAccountTabContext | null;
  readonly antigravitySelection: AntigravityAccountSelection | null;
}): ReactNode {
  switch (props.activeSegment) {
    case "sign-in":
      return (
        <HostSignInSegment
          environmentId={props.environmentId}
          hostId={props.hostId}
          providerId={props.activeProvider}
          meta={props.meta}
          readiness={props.readiness}
          canEdit={props.canEdit}
        />
      );
    case "cli":
      return (
        <HostCliSegment
          isMac={props.meta.hostOs === "macos"}
          environmentId={props.environmentId}
          hostId={props.hostId}
          hostDisplayName={props.meta.hostDisplayName}
          environmentName={props.meta.environmentName}
          providerId={props.activeProvider}
          canEdit={props.canEdit}
          envItems={props.envItems}
          overrides={props.overrides}
          readiness={props.readiness}
          liveState={props.liveState}
        />
      );
    case "env":
      return (
        <HostEnvSegment
          environmentId={props.environmentId}
          hostId={props.hostId}
          hostDisplayName={props.meta.hostDisplayName}
          hostOs={props.meta.hostOs}
          environmentName={props.meta.environmentName}
          providerId={props.activeProvider}
          canEdit={props.canEdit}
          focusKey={props.focusKey}
          envItems={props.envItems}
          overrides={props.overrides}
        />
      );
    case "permissions":
      return (
        <CloudProviderPermissionsSection
          environmentId={props.environmentId}
          providerId={props.activeProvider}
          items={props.envItems}
          canEdit={props.canEdit}
          mode={{
            kind: "host",
            hostId: props.hostId,
            hostDisplayName: props.meta.hostDisplayName,
            environmentName: props.meta.environmentName,
            focusJudge:
              props.focusKey === "provider_auto_judge" ||
              props.focusKey === props.activeHarnessId,
            overrideRow:
              props.overrides.find(
                (row) =>
                  row.kind === "provider_auto_judge" &&
                  row.key === props.activeHarnessId,
              ) ?? null,
          }}
        />
      );
    case "model-providers":
      return (
        <CloudModelProvidersSection
          environmentId={props.environmentId}
          providerId={props.activeProvider}
          items={props.envItems}
          canEdit={props.canEdit}
          mode={{
            kind: "host",
            hostId: props.hostId,
            hostDisplayName: props.meta.hostDisplayName,
            environmentName: props.meta.environmentName,
            overrides: props.overrides,
            focusKey: props.focusKey,
            overridesReady: props.overridesReady,
            nativeProviders: props.nativeModelProviders,
            liveClient: props.readiness.liveReadable
              ? props.readiness.client
              : null,
            offlineNote: props.readiness.offlineNote,
          }}
        />
      );
    case "connectors":
      return (
        <HostConnectorsSegment
          environmentId={props.environmentId}
          hostId={props.hostId}
          hostDisplayName={props.meta.hostDisplayName}
          environmentName={props.meta.environmentName}
          providerId={props.activeProvider}
          canEdit={props.canEdit}
          focusKey={props.focusKey}
          overridesReady={props.overridesReady}
          envItems={props.envItems}
          overrides={props.overrides}
          antigravityContext={props.antigravityContext}
          antigravitySelection={props.antigravitySelection}
        />
      );
    case "plugins":
      return (
        <HostPluginsSegment
          isCloudHost
          environmentId={props.environmentId}
          hostId={props.hostId}
          providerId={props.activeProvider}
          canEdit={props.canEdit}
          readiness={props.readiness}
          liveState={props.liveState}
          liveStateLoading={props.liveStateLoading}
          antigravityContext={props.antigravityContext}
          antigravitySelection={props.antigravitySelection}
        />
      );
  }
}

function isCloudQuerySettled(
  query: { readonly isSuccess: boolean; readonly isFetching: boolean },
  isInvalidated: boolean | undefined,
): boolean {
  return query.isSuccess && !query.isFetching && isInvalidated !== true;
}

function providerSelection(
  props: HostProvidersTabProps,
  enabledProviders: readonly ProviderId[],
  reads: ProviderEditorInput,
): {
  fetchingProviders: boolean;
  requestedId: ProviderId | null;
  targetProvider: ProviderId | null;
  activeProvider: ProviderId | null;
} {
  const requestedId =
    props.providerId === null ? null : providerIdOfHarness(props.providerId);
  const fetchingProviders = providerReadsPending(reads, requestedId);
  const targetProvider =
    requestedId === null ||
    (props.remembered === true &&
      !fetchingProviders &&
      !enabledProviders.includes(requestedId))
      ? (enabledProviders.at(0) ?? null)
      : requestedId;
  const activeProvider =
    enabledProviders.find((id) => id === targetProvider) ?? null;
  return { requestedId, targetProvider, activeProvider, fetchingProviders };
}

/** Cloud overrides stay available offline. Host-only reads never wake a sandbox. */
export function HostProvidersTab(props: HostProvidersTabProps): ReactNode {
  const { environmentId, hostId, canEdit, focusKey, onSelect } = props;
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const meta = useHostTabMeta({ environmentId, hostId });
  const readiness = useHostLiveReadiness({ environmentId, hostId });
  const envItemsQuery = useEnvironmentItemsByIdQuery({
    environmentId,
    enabled: environmentId !== null,
  });
  const overridesQuery = useHostOverridesQuery({
    environmentId,
    hostId,
    enabled: environmentId !== null,
  });

  // Strictly host-live: disabled when offline or suspended (zero dials/wakes).
  const liveProvidersActive =
    readiness.liveReadable && readiness.client !== null;
  const liveProvidersQuery = useProvidersListForClient(readiness.client, {
    enabled: liveProvidersActive,
    subscribed: liveProvidersActive,
  });

  const antigravityTabsAllowed = useAntigravityAccountTabsAllowed(
    readiness.liveReadable ? hostId : null,
  );
  const [antigravityProfileId, setAntigravityProfileId] = useState<
    string | null
  >(null);

  const envItems = envItemsQuery.data ?? EMPTY_ITEMS;
  const overrides = overridesQuery.data ?? EMPTY_OVERRIDES;
  const { hasExistingAuth, fetchingFor } = useHostProviderExistingAuth({
    environmentId,
    items: envItems,
    itemsReady: envItemsQuery.isSuccess,
    liveReadable: readiness.liveReadable,
    liveProviders: liveProvidersQuery.data?.providers,
  });

  const itemsKnown = envItemsQuery.data !== undefined;
  const enabledProviders = useMemo(() => {
    if (!itemsKnown) return [];
    return ORDERED_PROVIDERS.filter((entry) =>
      resolveCloudProviderEnabled({
        providerId: entry.providerId,
        items: envItems,
        hasExistingAuth: hasExistingAuth(entry.providerId),
      }),
    ).map((entry) => entry.providerId);
  }, [envItems, hasExistingAuth, itemsKnown]);

  const { requestedId, targetProvider, activeProvider, fetchingProviders } =
    providerSelection(props, enabledProviders, {
      items: envItems,
      itemsFetching: envItemsQuery.isFetching,
      authFetchingFor: fetchingFor,
      liveFetching: liveProvidersActive && liveProvidersQuery.isFetching,
    });
  const availableSegments = segmentsForProvider(activeProvider);
  const activeSegment = resolveActiveSegment(props.segment, availableSegments);
  // The provider list records where it opened, so switching to the
  // Environment view keeps the same provider and tab.
  useEffect(() => {
    if (
      activeProvider !== null &&
      (requestedId !== activeProvider ||
        (props.segment !== null && props.segment !== activeSegment))
    )
      onSelect(activeProvider, activeSegment);
  }, [activeProvider, activeSegment, onSelect, requestedId, props.segment]);

  const liveState = resolveLiveProviderState({
    liveReadable: readiness.liveReadable,
    data: liveProvidersQuery.data,
    activeProvider,
    antigravityTabsAllowed,
  });

  // Strictly host-live native OpenCode model-provider discovery (zero dials/wakes).
  const liveModelProvidersQuery = useHostQuery<
    HostRpcRegistry,
    "providers.listModelProviders"
  >({
    client: readiness.client,
    method: "providers.listModelProviders",
    params: { providerId: "opencode" },
    cacheKeyIdentity: undefined,
    options: {
      enabled: readsNativeModelProviders({
        liveProvidersActive,
        activeProvider,
        activeSegment,
      }),
      staleTime: 60_000,
    },
  });

  const hostSupportsModelProviderDisconnect =
    liveState !== null &&
    liveState.nativeCapabilities.modelProviders?.actions.includes(
      "disconnect",
    ) === true;

  const nativeModelProviders = useMemo<
    readonly HostNativeModelProvider[]
  >(() => {
    const result = liveModelProvidersQuery.data?.result;
    if (!readiness.liveReadable || result === undefined || !result.ok) {
      return [];
    }
    return result.providers
      .filter((entry) => entry.connected && entry.origin !== "traycer_cloud")
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        sourceLabel:
          entry.source !== null
            ? sourceBadgeLabel(entry.source, entry.configDeclaredCustom)
            : "OAuth",
        canDisconnect:
          hostSupportsModelProviderDisconnect &&
          entry.source !== "env" &&
          entry.canDisconnect,
        configDeclaredCustom: entry.configDeclaredCustom,
      }));
  }, [
    hostSupportsModelProviderDisconnect,
    liveModelProvidersQuery.data,
    readiness.liveReadable,
  ]);

  const ownProviders = new Set(
    overrides
      .filter(isOwnHostSetting)
      .map((row) => harnessIdOfOverride(row.kind, row.key)),
  );

  if (environmentId === null) return null;

  if (activeProvider === null) {
    return (
      <HostProviderUnavailable
        ownProviders={ownProviders}
        loading={fetchingProviders}
        targetProvider={targetProvider}
        enabledProviders={enabledProviders}
        message={unavailableProviderMessage({
          targetProvider,
          itemsStatus: envItemsQuery.status,
          fetchingProviders,
          hostDisplayName: meta.hostDisplayName,
        })}
        onSelect={(providerId) => {
          onSelect(
            providerId,
            resolveActiveSegment(
              props.segment,
              segmentsForProvider(providerId),
            ),
          );
        }}
      />
    );
  }

  const antigravityContext = buildAntigravityContext({
    liveReadable: readiness.liveReadable,
    activeProvider,
    antigravityTabsAllowed,
    liveState,
    liveData: liveProvidersQuery.data,
    selectedProfileId: antigravityProfileId,
    onSelectedProfileIdChange: setAntigravityProfileId,
    hostName: meta.hostName,
  });

  const antigravitySelection =
    antigravityAccountSelectionFor(antigravityContext);

  const overridesCacheState = queryClient.getQueryState(
    hostOverrideQueryKeys.host(environmentId, hostId, viewerId),
  );
  const overridesReady = isCloudQuerySettled(
    overridesQuery,
    overridesCacheState?.isInvalidated,
  );
  const envItemsReady = isCloudQuerySettled(envItemsQuery, false);
  // Hoisted out of JSX so `react/jsx-no-leaked-render` never rewrites `&&` to `... ? ... : null`.
  const liveStateLoading = liveProvidersActive && liveProvidersQuery.isPending;

  const sections = (
    <HostProviderSections
      providerId={activeProvider}
      availableSegments={availableSegments}
      activeSegment={activeSegment}
      onSelect={(segment) => onSelect(activeProvider, segment)}
    >
      <HostOverridesGate read={overridesQuery}>
        <HostProviderFocusKeyProvider
          focusKey={focusKey}
          overridesReady={overridesReady}
          envItemsReady={envItemsReady}
        >
          <HostProviderActiveSegment
            key={`${environmentId}\0${hostId}\0${activeProvider}\0${activeSegment}`}
            activeSegment={activeSegment}
            environmentId={environmentId}
            hostId={hostId}
            canEdit={canEdit}
            focusKey={focusKey}
            overridesReady={overridesReady}
            activeProvider={activeProvider}
            activeHarnessId={harnessIdOfProvider(activeProvider)}
            meta={meta}
            envItems={envItems}
            overrides={overrides}
            readiness={readiness}
            liveState={liveState}
            liveStateLoading={liveStateLoading}
            nativeModelProviders={nativeModelProviders}
            antigravityContext={antigravityContext}
            antigravitySelection={antigravitySelection}
          />
        </HostProviderFocusKeyProvider>
      </HostOverridesGate>
    </HostProviderSections>
  );
  return (
    <HostProvidersFrame
      ownProviders={ownProviders}
      enabledProviders={enabledProviders}
      activeProvider={activeProvider}
      onSelect={(providerId) => {
        onSelect(
          providerId,
          resolveActiveSegment(activeSegment, segmentsForProvider(providerId)),
        );
      }}
    >
      {sections}
    </HostProvidersFrame>
  );
}

/**
 * Until this host's overrides answer, an overridden value would read as
 * inherited and an edit would create a row instead of updating it.
 */
function HostOverridesGate(props: {
  readonly read: {
    readonly data: unknown;
    readonly isError: boolean;
    readonly refetch: () => unknown;
  };
  readonly children: ReactNode;
}): ReactNode {
  if (props.read.data !== undefined) return props.children;
  if (props.read.isError) {
    return (
      <TeamReadFailed
        message="Couldn't load this host's settings."
        onRetry={() => {
          void props.read.refetch();
        }}
      />
    );
  }
  return (
    <div role="status" aria-label="Loading this host's settings">
      <MutedAgentSpinner />
    </div>
  );
}

/** No provider to show: the provider list stays usable around the reason. */
function HostProviderUnavailable(props: {
  readonly ownProviders: ReadonlySet<string | null>;
  readonly loading: boolean;
  readonly targetProvider: ProviderId | null;
  readonly enabledProviders: readonly ProviderId[];
  readonly message: string;
  readonly onSelect: (providerId: ProviderId) => void;
}): ReactNode {
  const status = (
    <p role="status" className="text-ui-sm text-muted-foreground">
      {props.message}
    </p>
  );
  if (props.loading) {
    return (
      <div data-testid="host-providers-tab">
        <SettingsPageLoading>{props.message}</SettingsPageLoading>
      </div>
    );
  }
  if (props.targetProvider !== null && props.enabledProviders.length > 0) {
    return (
      <div className="md:h-full" data-testid="host-providers-tab">
        <HostProvidersFrame
          ownProviders={props.ownProviders}
          enabledProviders={props.enabledProviders}
          activeProvider={props.targetProvider}
          onSelect={props.onSelect}
        >
          <div className="flex min-w-0 flex-1 flex-col gap-4 md:min-h-0">
            <SettingsDetailHeader
              title={PROVIDER_DISPLAY_NAMES[props.targetProvider]}
              description={PROVIDER_DESCRIPTIONS[props.targetProvider]}
              badge={null}
              action={null}
              footer={null}
            />
            {status}
          </div>
        </HostProvidersFrame>
      </div>
    );
  }
  return (
    <div
      className={cn("flex flex-col gap-4", "p-5")}
      data-testid="host-providers-tab"
    >
      {status}
    </div>
  );
}

/** The `list` layout puts the Environment view's provider list beside the sections. */
function HostProvidersFrame(props: {
  readonly ownProviders: ReadonlySet<string | null>;
  readonly enabledProviders: readonly ProviderId[];
  readonly activeProvider: ProviderId;
  readonly onSelect: (providerId: ProviderId) => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-col md:h-full md:min-h-0">
      <div className="flex-1 md:min-h-0">
        <ProvidersLayout
          providerId={props.activeProvider}
          // A host view opens on a provider, as Manage for <host> does.
          phone={{ revealKey: 0, onReopen: () => undefined }}
          statusFilter={false}
          rows={props.enabledProviders.map((providerId) => ({
            providerId,
            enabled: true,
            subtitle: props.ownProviders.has(harnessIdOfProvider(providerId))
              ? "Own"
              : "On",
          }))}
          onSelect={props.onSelect}
        >
          {props.children}
        </ProvidersLayout>
      </div>
    </div>
  );
}

function readsNativeModelProviders(args: {
  readonly liveProvidersActive: boolean;
  readonly activeProvider: ProviderId | null;
  readonly activeSegment: HostProviderSegment;
}): boolean {
  return (
    args.liveProvidersActive &&
    args.activeProvider === "opencode" &&
    args.activeSegment === "model-providers"
  );
}

function HostProviderSections(props: {
  readonly providerId: ProviderId;
  readonly availableSegments: typeof SEGMENT_ORDER;
  readonly activeSegment: HostProviderSegment;
  readonly onSelect: (segment: HostProviderSegment) => void;
  readonly children: ReactNode;
}): ReactNode {
  const { providerId, availableSegments, activeSegment, onSelect } = props;
  const { mobile, dropdown, slotProps } = useProviderSectionLayout();
  const activeLabel =
    availableSegments.find(({ id }) => id === activeSegment)?.label ??
    activeSegment;

  return (
    <div
      className={cn("flex flex-1 flex-col gap-4", "md:min-h-0")}
      data-testid="host-providers-tab"
    >
      <SettingsDetailHeader
        title={PROVIDER_DISPLAY_NAMES[providerId]}
        description={PROVIDER_DESCRIPTIONS[providerId]}
        badge={null}
        action={null}
        footer={null}
      />

      <div className={cn("flex flex-1 flex-col", "md:min-h-0")}>
        <Tabs
          value={activeSegment}
          onValueChange={(value) => {
            const match = availableSegments.find(({ id }) => id === value);
            if (match !== undefined) onSelect(match.id);
          }}
          className={cn("flex flex-1 flex-col gap-0", "md:min-h-0")}
        >
          {mobile ? null : (
            <div {...slotProps}>
              <TabsList
                variant="line"
                aria-label="Provider settings"
                data-testid="host-provider-segments"
                className="w-max min-w-full shrink-0 justify-start"
              >
                {availableSegments.map((seg) => {
                  return (
                    <TabsTrigger
                      key={seg.id}
                      value={seg.id}
                      data-testid={`host-provider-segment-${seg.id}`}
                      className="flex-none"
                    >
                      <span>{seg.label}</span>
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </div>
          )}
          {dropdown ? (
            <ProviderSectionSelect
              tabs={availableSegments.map(({ id }) => id)}
              activeTab={activeSegment}
              labelFor={(id) => {
                const name =
                  availableSegments.find((entry) => entry.id === id)?.label ??
                  id;
                return name;
              }}
              onSelect={onSelect}
            />
          ) : null}

          <TabsContent
            value={activeSegment}
            {...(dropdown
              ? {
                  "aria-labelledby": undefined,
                  "aria-label": activeLabel,
                }
              : {})}
            className={cn(
              "mt-0 pt-4",
              "-mx-5 px-5 pb-5 md:min-h-0 md:overflow-y-auto",
            )}
          >
            {props.children}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
