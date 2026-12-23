import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { useQueryClient, type QueryStatus } from "@tanstack/react-query";
import { ChevronDown, Search } from "lucide-react";
import {
  harnessIdOfOverride,
  overrideKeyName,
  type HostOverrideKind,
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
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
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
import { Button } from "@/components/ui/button";
import { NoMatchState } from "@/components/ui/empty-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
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
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  ORDERED_PROVIDERS,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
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
import { HostSkillsSegment } from "./providers/host-skills-segment";
import { useHostProviderExistingAuth } from "./host-provider-standing";
import {
  useHostLiveReadiness,
  useHostTabMeta,
  type HostLiveReadiness,
} from "./providers/use-host-live-readiness";

const PROVIDER_MENU_SEARCH_THRESHOLD = 8;
const EMPTY_ITEMS: readonly ConfigurationItem[] = [];
const EMPTY_OVERRIDES: readonly HostOverrideRow[] = [];

const SEGMENT_ORDER: readonly {
  readonly id: HostProviderSegment;
  readonly label: string;
}[] = [
  { id: "cli", label: "CLI and arguments" },
  { id: "env", label: "Variables" },
  { id: "permissions", label: "Permissions" },
  { id: "model-providers", label: "Model providers" },
  { id: "connectors", label: "Connectors" },
  { id: "plugins", label: "Plugins" },
  { id: "skills", label: "Skills" },
];

const SEGMENT_BY_KIND: Readonly<
  Partial<Record<HostOverrideKind, HostProviderSegment>>
> = {
  cli_path: "cli",
  provider_options: "cli",
  env_override: "env",
  host_env_override: "env",
  provider_auto_judge: "permissions",
  model_provider_config: "model-providers",
  mcp_server_toggle: "connectors",
  host_mcp_server: "connectors",
  skill_provider_toggle: "skills",
  host_skill: "skills",
};

export interface HostProvidersTabProps {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly canEdit: boolean;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
  readonly focusKey: string | null;
  /**
   * `list` is the Providers page's host view: the same provider list as its
   * Environment view. `menu` is the compact picker inside Hosts.
   */
  readonly layout: "menu" | "list";
  readonly onSelect: (providerId: string, segment: HostProviderSegment) => void;
}

function segmentsForProvider(
  providerId: ProviderId | null,
): readonly { readonly id: HostProviderSegment; readonly label: string }[] {
  return SEGMENT_ORDER.filter(
    (entry) => entry.id !== "model-providers" || providerId === "opencode",
  );
}

function matchesOverrideFocusKey(
  row: HostOverrideRow,
  focusKey: string,
): boolean {
  const normalized = overrideKeyName(row.kind, row.key);
  return (
    normalized === focusKey ||
    row.key === focusKey ||
    (row.kind === "skill_provider_toggle" &&
      (normalized === `store:${focusKey}` ||
        normalized === `builtin:${focusKey}`))
  );
}

function resolveProviderTarget(args: {
  readonly requested: string | null;
  /** The provider list names its destination: never swap in another provider. */
  readonly pinRequested: boolean;
  readonly requestedSegment: HostProviderSegment | null;
  readonly focusKey: string | null;
  readonly enabledProviders: readonly ProviderId[];
  readonly overrides: readonly HostOverrideRow[];
}): ProviderId | null {
  const { requested, requestedSegment, focusKey, enabledProviders, overrides } =
    args;
  if (requested !== null) {
    const mapped = providerIdOfHarness(requested);
    // A focus key or the provider list pins a named destination.
    if (focusKey !== null || args.pinRequested) {
      return mapped;
    }
    return (
      enabledProviders.find((id) => id === mapped) ??
      enabledProviders.at(0) ??
      null
    );
  }
  if (requestedSegment !== null) {
    const matching = new Set(
      overrides
        .filter(
          (row) =>
            SEGMENT_BY_KIND[row.kind] === requestedSegment &&
            (focusKey === null || matchesOverrideFocusKey(row, focusKey)),
        )
        .map((row) => harnessIdOfOverride(row.kind, row.key)),
    );
    const matches = (pid: ProviderId): boolean =>
      matching.has(harnessIdOfProvider(pid));
    const enabled = enabledProviders.find(matches);
    if (enabled !== undefined) return enabled;
    if (focusKey !== null) {
      return (
        ORDERED_PROVIDERS.find(({ providerId }) => matches(providerId))
          ?.providerId ?? null
      );
    }
  }
  return enabledProviders.at(0) ?? null;
}

interface ProviderEditorInput {
  readonly scopeKey: string;
  readonly requested: string | null;
  readonly enabledTarget: ProviderId | null;
  readonly enabledProviders: readonly ProviderId[];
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

/** A newly linked plan may add a picker option without replacing an open draft. */
function useProviderEditor(args: ProviderEditorInput): {
  readonly activeProvider: ProviderId | null;
  readonly fetchingProviders: boolean;
  readonly clearFallback: () => void;
} {
  const [openFallback, setOpenFallback] = useState<{
    readonly scopeKey: string;
    readonly providerId: ProviderId;
  } | null>(null);
  const { scopeKey, enabledTarget, enabledProviders } = args;
  const requested =
    args.requested === null ? null : providerIdOfHarness(args.requested);
  const fetchingProviders = providerReadsPending(args, requested);
  const retained =
    openFallback?.scopeKey === scopeKey &&
    enabledProviders.includes(openFallback.providerId);
  const needsFallback =
    requested !== null && enabledTarget !== null && enabledTarget !== requested;
  let next = retained ? openFallback : null;
  if (next === null && needsFallback && !fetchingProviders) {
    next = { scopeKey, providerId: enabledTarget };
  }
  if (openFallback !== next) setOpenFallback(next);
  return {
    activeProvider: next?.providerId ?? (needsFallback ? null : enabledTarget),
    fetchingProviders,
    clearFallback: () => setOpenFallback(null),
  };
}

function unavailableProviderMessage(args: {
  readonly targetProvider: ProviderId | null;
  readonly requested: string | null;
  readonly focusKey: string | null;
  readonly itemsStatus: QueryStatus;
  readonly overridesStatus: QueryStatus;
  readonly fetchingProviders: boolean;
  /** On the provider list, a named provider that is off on this host says so. */
  readonly layout: HostProvidersTabProps["layout"];
  readonly hostDisplayName: string;
}): string {
  const resolvingOverride = args.requested === null && args.focusKey !== null;
  if (
    args.itemsStatus === "error" ||
    (resolvingOverride && args.overridesStatus === "error")
  ) {
    return "Couldn’t load provider settings.";
  }
  if (
    args.itemsStatus === "pending" ||
    args.fetchingProviders ||
    (resolvingOverride && args.overridesStatus === "pending")
  ) {
    return "Loading providers…";
  }
  if (args.targetProvider !== null && args.layout === "list") {
    return `${PROVIDER_DISPLAY_NAMES[args.targetProvider]} is off on ${args.hostDisplayName}.`;
  }
  if (args.targetProvider !== null) {
    return `Enable ${PROVIDER_DISPLAY_NAMES[args.targetProvider]} in this environment’s Providers settings to view its overrides.`;
  }
  return args.focusKey === null
    ? "No providers are enabled for this environment."
    : "This override is unavailable.";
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
  return availableSegments[0].id;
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

function computeOverrideCounts(
  overrides: readonly HostOverrideRow[],
  activeProvider: ProviderId | null,
) {
  const countsByProvider = new Map<ProviderId, number>();
  const countsBySegment = new Map<HostProviderSegment, number>();
  for (const row of overrides) {
    const harnessId = harnessIdOfOverride(row.kind, row.key);
    if (harnessId === null) continue;
    const pid = providerIdOfHarness(harnessId);
    if (pid === null) continue;
    countsByProvider.set(pid, (countsByProvider.get(pid) ?? 0) + 1);
    if (pid === activeProvider) {
      const seg = SEGMENT_BY_KIND[row.kind];
      if (seg !== undefined) {
        countsBySegment.set(seg, (countsBySegment.get(seg) ?? 0) + 1);
      }
    }
  }
  return { countsByProvider, countsBySegment };
}

function HostProviderPickerMenu(props: {
  readonly activeProvider: ProviderId | null;
  readonly activeSegment: HostProviderSegment;
  readonly enabledProviders: readonly ProviderId[];
  readonly countsByProvider: ReadonlyMap<ProviderId, number>;
  readonly onTransferFocusToSegments: () => void;
  readonly onSelect: (providerId: string, segment: HostProviderSegment) => void;
}): ReactNode {
  const {
    activeProvider,
    activeSegment,
    enabledProviders,
    countsByProvider,
    onSelect,
  } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuQuery, setMenuQuery] = useState("");
  const transferFocusOnClose = useRef(false);

  if (enabledProviders.length === 0) return null;

  const showMenuSearch =
    enabledProviders.length > PROVIDER_MENU_SEARCH_THRESHOLD;
  const normalizedMenuQuery = showMenuSearch
    ? menuQuery.trim().toLowerCase()
    : "";
  const visibleMenuProviders = enabledProviders.filter(
    (pid) =>
      normalizedMenuQuery.length === 0 ||
      PROVIDER_DISPLAY_NAMES[pid].toLowerCase().includes(normalizedMenuQuery),
  );
  const activeProviderCount =
    activeProvider === null ? 0 : (countsByProvider.get(activeProvider) ?? 0);

  return (
    <DropdownMenu
      open={menuOpen}
      onOpenChange={(next) => {
        setMenuOpen(next);
        if (!next) setMenuQuery("");
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="host-provider-menu-trigger"
        >
          {activeProvider === null ? (
            "Choose provider"
          ) : (
            <>
              <HarnessIcon
                harnessId={providerIdToGuiHarnessId(activeProvider)}
              />
              <span>{PROVIDER_DISPLAY_NAMES[activeProvider]}</span>
            </>
          )}
          {activeProviderCount > 0 ? (
            <span data-host-override-count-badge="">{activeProviderCount}</span>
          ) : null}
          <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        data-host-provider-menu-content=""
        className="w-[min(var(--radix-dropdown-menu-content-available-width),15rem)] min-w-0"
        onCloseAutoFocus={(event) => {
          if (transferFocusOnClose.current) {
            transferFocusOnClose.current = false;
            event.preventDefault();
            props.onTransferFocusToSegments();
          }
        }}
      >
        {showMenuSearch ? (
          <div className="p-1.5">
            <div
              data-host-override-focus-within=""
              className="relative flex items-center rounded-md"
            >
              <Search
                className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="text"
                value={menuQuery}
                onChange={(event) => setMenuQuery(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
                placeholder="Search enabled providers…"
                aria-label="Search enabled providers"
                autoComplete="off"
                spellCheck={false}
                size="xs"
                className="h-8 pl-8"
              />
            </div>
          </div>
        ) : null}
        {visibleMenuProviders.length === 0 ? (
          <NoMatchState
            things="enabled providers"
            query={menuQuery}
            note={null}
            onClear={() => setMenuQuery("")}
            size="inline"
            testId={undefined}
          />
        ) : (
          <DropdownMenuRadioGroup value={activeProvider ?? ""}>
            {visibleMenuProviders.map((pid) => {
              const count = countsByProvider.get(pid) ?? 0;
              return (
                <DropdownMenuRadioItem
                  key={pid}
                  value={pid}
                  onSelect={() => {
                    transferFocusOnClose.current = true;
                    const nextSegs = segmentsForProvider(pid);
                    const nextSeg = resolveActiveSegment(
                      activeSegment,
                      nextSegs,
                    );
                    onSelect(pid, nextSeg);
                    setMenuOpen(false);
                    setMenuQuery("");
                  }}
                  className="justify-between gap-2"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <HarnessIcon harnessId={providerIdToGuiHarnessId(pid)} />
                    <span className="truncate">
                      {PROVIDER_DISPLAY_NAMES[pid]}
                    </span>
                  </span>
                  {count > 0 ? (
                    <span data-host-override-count-badge="">{count}</span>
                  ) : null}
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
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
  readonly meta: HostTabMetaView;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrides: readonly HostOverrideRow[];
  readonly readiness: HostLiveReadiness;
  readonly liveState: ProviderCliState | null;
  readonly liveStateLoading: boolean;
  readonly nativeModelProviders: readonly HostNativeModelProvider[];
  readonly nativeDiscovery: "loading" | "ready" | "unavailable";
  readonly antigravityContext: AntigravityAccountTabContext | null;
  readonly antigravitySelection: AntigravityAccountSelection | null;
}): ReactNode {
  switch (props.activeSegment) {
    case "cli":
      return (
        <HostCliSegment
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
            nativeDiscovery: props.nativeDiscovery,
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
    case "skills":
      return (
        <HostSkillsSegment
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
          readiness={props.readiness}
          liveState={props.liveState}
          antigravityContext={props.antigravityContext}
          antigravitySelection={props.antigravitySelection}
        />
      );
  }
}

interface HostTabMetaView {
  readonly hostName: string;
  readonly hostDisplayName: string;
  readonly hostOs: "linux" | "macos" | "windows" | null;
  readonly environmentName: string;
}

function isCloudQuerySettled(
  query: { readonly isSuccess: boolean; readonly isFetching: boolean },
  isInvalidated: boolean | undefined,
): boolean {
  return query.isSuccess && !query.isFetching && isInvalidated !== true;
}

function nativeModelDiscoveryState(input: {
  readonly activeProvider: ProviderId | null;
  readonly liveReadable: boolean;
  readonly isError: boolean;
  readonly data: { readonly result: { readonly ok: boolean } } | undefined;
}): "loading" | "ready" | "unavailable" {
  if (input.activeProvider !== "opencode") return "ready";
  if (!input.liveReadable || input.isError) return "unavailable";
  if (input.data === undefined) return "loading";
  if (!input.data.result.ok) return "unavailable";
  return "ready";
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
  const sectionRef = useRef<HTMLButtonElement>(null);

  const envItems = envItemsQuery.data ?? EMPTY_ITEMS;
  const overrides = overridesQuery.data ?? EMPTY_OVERRIDES;
  const { hasExistingAuth, fetchingFor, identityGeneration } =
    useHostProviderExistingAuth({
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

  const targetProvider = resolveProviderTarget({
    requested: props.providerId,
    pinRequested: props.layout === "list",
    requestedSegment: props.segment,
    focusKey,
    enabledProviders,
    overrides,
  });
  const { activeProvider, fetchingProviders, clearFallback } =
    useProviderEditor({
      scopeKey: JSON.stringify([
        viewerId,
        identityGeneration,
        environmentId,
        hostId,
        props.providerId,
        props.segment,
        focusKey,
      ]),
      requested: props.providerId,
      enabledProviders,
      enabledTarget:
        enabledProviders.find((id) => id === targetProvider) ?? null,
      items: envItems,
      itemsFetching: envItemsQuery.isFetching,
      authFetchingFor: fetchingFor,
      liveFetching: liveProvidersActive && liveProvidersQuery.isFetching,
    });
  const availableSegments = segmentsForProvider(activeProvider);
  const activeSegment = resolveActiveSegment(props.segment, availableSegments);
  // The provider list records where it opened, so switching to the
  // Environment view keeps the same provider and tab.
  const { layout } = props;
  const requestedProvider = props.providerId;
  useEffect(() => {
    if (layout !== "list" || requestedProvider !== null) return;
    if (activeProvider !== null) onSelect(activeProvider, activeSegment);
  }, [activeProvider, activeSegment, layout, onSelect, requestedProvider]);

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

  const nativeDiscovery = nativeModelDiscoveryState({
    activeProvider,
    liveReadable: readiness.liveReadable,
    isError: liveModelProvidersQuery.isError,
    data: liveModelProvidersQuery.data,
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

  const listLayout = props.layout === "list";
  // The provider list shows no counts.
  const { countsByProvider, countsBySegment } = computeOverrideCounts(
    listLayout ? EMPTY_OVERRIDES : overrides,
    activeProvider,
  );

  if (environmentId === null) return null;

  const picker = listLayout ? null : (
    <HostProviderPickerMenu
      activeProvider={activeProvider}
      activeSegment={activeSegment}
      enabledProviders={enabledProviders}
      countsByProvider={countsByProvider}
      onTransferFocusToSegments={() => sectionRef.current?.focus()}
      onSelect={(providerId, segment) => {
        // Choosing the remembered provider can leave the parent props unchanged.
        clearFallback();
        onSelect(providerId, segment);
      }}
    />
  );

  if (activeProvider === null) {
    return (
      <HostProviderUnavailable
        layout={props.layout}
        loading={fetchingProviders}
        targetProvider={targetProvider}
        enabledProviders={enabledProviders}
        picker={picker}
        message={unavailableProviderMessage({
          targetProvider,
          requested: props.providerId,
          focusKey,
          itemsStatus: envItemsQuery.status,
          overridesStatus: overridesQuery.status,
          fetchingProviders,
          layout: props.layout,
          hostDisplayName: meta.hostDisplayName,
        })}
        onSelect={(providerId) => {
          clearFallback();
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
      layout={props.layout}
      providerId={activeProvider}
      picker={picker}
      sectionRef={sectionRef}
      availableSegments={availableSegments}
      activeSegment={activeSegment}
      countsBySegment={countsBySegment}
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
            nativeDiscovery={nativeDiscovery}
            antigravityContext={antigravityContext}
            antigravitySelection={antigravitySelection}
          />
        </HostProviderFocusKeyProvider>
      </HostOverridesGate>
    </HostProviderSections>
  );
  return (
    <HostProvidersFrame
      layout={props.layout}
      enabledProviders={enabledProviders}
      activeProvider={activeProvider}
      onSelect={(providerId) => {
        clearFallback();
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
  readonly layout: HostProvidersTabProps["layout"];
  readonly loading: boolean;
  readonly targetProvider: ProviderId | null;
  readonly enabledProviders: readonly ProviderId[];
  readonly picker: ReactNode;
  readonly message: string;
  readonly onSelect: (providerId: ProviderId) => void;
}): ReactNode {
  const mobile = useIsMobileViewport();
  const status = (
    <p role="status" className="text-ui-sm text-muted-foreground">
      {props.message}
    </p>
  );
  if (props.layout === "list" && props.loading) {
    return (
      <div data-testid="host-providers-tab">
        <SettingsPageLoading>{props.message}</SettingsPageLoading>
      </div>
    );
  }
  if (
    props.layout === "list" &&
    props.targetProvider !== null &&
    props.enabledProviders.length > 0
  ) {
    return (
      <div className="md:h-full" data-testid="host-providers-tab">
        <HostProvidersFrame
          layout="list"
          enabledProviders={props.enabledProviders}
          activeProvider={props.targetProvider}
          onSelect={props.onSelect}
        >
          <div className="flex min-w-0 flex-1 flex-col gap-4 md:min-h-0">
            <SettingsDetailHeader
              title={
                mobile ? PROVIDER_DISPLAY_NAMES[props.targetProvider] : null
              }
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
      className={cn("flex flex-col gap-4", props.layout === "list" && "p-5")}
      data-testid="host-providers-tab"
    >
      <div className="flex flex-col items-start gap-2.5 empty:hidden">
        {props.picker}
      </div>
      {status}
    </div>
  );
}

/** The `list` layout puts the Environment view's provider list beside the sections. */
function HostProvidersFrame(props: {
  readonly layout: HostProvidersTabProps["layout"];
  readonly enabledProviders: readonly ProviderId[];
  readonly activeProvider: ProviderId;
  readonly onSelect: (providerId: ProviderId) => void;
  readonly children: ReactNode;
}): ReactNode {
  if (props.layout === "menu") return props.children;
  return (
    <div className="flex flex-col md:h-full md:min-h-0">
      <div className="flex-1 md:min-h-0">
        <ProvidersLayout
          providerId={props.activeProvider}
          // A host view opens on a provider, as Manage for <host> does.
          phone={{ kind: "list", revealKey: 0, onReopen: () => undefined }}
          statusFilter={false}
          rows={props.enabledProviders.map((providerId) => ({
            providerId,
            enabled: true,
            subtitle: null,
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
  readonly layout: HostProvidersTabProps["layout"];
  readonly providerId: ProviderId;
  readonly picker: ReactNode;
  readonly sectionRef: Ref<HTMLButtonElement>;
  readonly availableSegments: typeof SEGMENT_ORDER;
  readonly activeSegment: HostProviderSegment;
  readonly countsBySegment: ReadonlyMap<HostProviderSegment, number>;
  readonly onSelect: (segment: HostProviderSegment) => void;
  readonly children: ReactNode;
}): ReactNode {
  const {
    layout,
    providerId,
    availableSegments,
    activeSegment,
    countsBySegment,
    onSelect,
  } = props;
  const { mobile, dropdown, pickerProps, slotProps } =
    useProviderSectionLayout();
  const inListLayout = layout === "list";
  const activeLabel =
    availableSegments.find(({ id }) => id === activeSegment)?.label ??
    activeSegment;

  return (
    <div
      className={cn("flex flex-1 flex-col gap-4", inListLayout && "md:min-h-0")}
      data-testid="host-providers-tab"
    >
      {inListLayout ? (
        <SettingsDetailHeader
          title={mobile ? PROVIDER_DISPLAY_NAMES[providerId] : null}
          description={PROVIDER_DESCRIPTIONS[providerId]}
          badge={null}
          action={null}
          footer={null}
        />
      ) : (
        <div className="flex flex-col items-start gap-2.5 empty:hidden">
          {props.picker}
        </div>
      )}

      <div className={cn("flex flex-1 flex-col", inListLayout && "md:min-h-0")}>
        <Tabs
          value={activeSegment}
          onValueChange={(value) => {
            const match = availableSegments.find(({ id }) => id === value);
            if (match !== undefined) onSelect(match.id);
          }}
          className={cn(
            "flex flex-1 flex-col gap-0",
            inListLayout && "md:min-h-0",
          )}
        >
          <div {...pickerProps} className="contents">
            {mobile ? null : (
              <div {...slotProps}>
                <TabsList
                  variant="line"
                  aria-label="Provider settings"
                  data-testid="host-provider-segments"
                  className="w-max min-w-full shrink-0 justify-start"
                >
                  {availableSegments.map((seg) => {
                    const count = countsBySegment.get(seg.id) ?? 0;
                    const selected = seg.id === activeSegment;
                    return (
                      <TabsTrigger
                        key={seg.id}
                        value={seg.id}
                        ref={selected && !dropdown ? props.sectionRef : null}
                        data-testid={`host-provider-segment-${seg.id}`}
                        className="flex-none"
                      >
                        <span>{seg.label}</span>
                        {count > 0 ? (
                          <span data-host-override-count-badge="">{count}</span>
                        ) : null}
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
              </div>
            )}
            {dropdown ? (
              <ProviderSectionSelect
                triggerRef={props.sectionRef}
                tabs={availableSegments.map(({ id }) => id)}
                activeTab={activeSegment}
                labelFor={(id) => {
                  const name =
                    availableSegments.find((entry) => entry.id === id)?.label ??
                    id;
                  const count = countsBySegment.get(id) ?? 0;
                  return count > 0 ? name + " (" + count + ")" : name;
                }}
                onSelect={onSelect}
              />
            ) : null}
          </div>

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
              inListLayout && "-mx-5 px-5 pb-5 md:min-h-0 md:overflow-y-auto",
            )}
          >
            {props.children}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
