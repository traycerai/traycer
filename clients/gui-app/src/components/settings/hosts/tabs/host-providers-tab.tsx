import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import { sourceBadgeLabel } from "@/components/settings/panels/model-provider-connect-model";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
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
  { id: "cli", label: "CLI & Args" },
  { id: "env", label: "Env" },
  { id: "permissions", label: "Permissions" },
  { id: "model-providers", label: "Model Providers" },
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
  readonly onSelect: (providerId: string, segment: HostProviderSegment) => void;
}

function segmentsForProvider(
  providerId: ProviderId,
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

function resolveActiveProvider(args: {
  readonly requested: string | null;
  readonly requestedSegment: HostProviderSegment | null;
  readonly focusKey: string | null;
  readonly enabledProviders: readonly ProviderId[];
  readonly overrides: readonly HostOverrideRow[];
}): ProviderId {
  const { requested, requestedSegment, focusKey, enabledProviders, overrides } =
    args;
  if (requested !== null) {
    const mapped = providerIdOfHarness(requested) ?? requested;
    return enabledProviders.find((id) => id === mapped) ?? enabledProviders[0];
  }
  if (requestedSegment !== null && overrides.length > 0) {
    if (focusKey !== null) {
      const byFocus = enabledProviders.find((pid) => {
        const hid = harnessIdOfProvider(pid);
        return overrides.some(
          (row) =>
            SEGMENT_BY_KIND[row.kind] === requestedSegment &&
            harnessIdOfOverride(row.kind, row.key) === hid &&
            matchesOverrideFocusKey(row, focusKey),
        );
      });
      if (byFocus !== undefined) return byFocus;
    }
    const bySegment = enabledProviders.find((pid) => {
      const hid = harnessIdOfProvider(pid);
      return overrides.some(
        (row) =>
          SEGMENT_BY_KIND[row.kind] === requestedSegment &&
          harnessIdOfOverride(row.kind, row.key) === hid,
      );
    });
    if (bySegment !== undefined) return bySegment;
  }
  return enabledProviders[0];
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
  readonly activeProvider: ProviderId;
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
  activeHarnessId: string,
) {
  const countsByProvider = new Map<ProviderId, number>();
  const countsBySegment = new Map<HostProviderSegment, number>();
  for (const row of overrides) {
    const harnessId = harnessIdOfOverride(row.kind, row.key);
    if (harnessId === null) continue;
    const pid = providerIdOfHarness(harnessId);
    if (pid !== null) {
      countsByProvider.set(pid, (countsByProvider.get(pid) ?? 0) + 1);
    }
    if (harnessId === activeHarnessId) {
      const seg = SEGMENT_BY_KIND[row.kind];
      if (seg !== undefined) {
        countsBySegment.set(seg, (countsBySegment.get(seg) ?? 0) + 1);
      }
    }
  }
  return { countsByProvider, countsBySegment };
}

function HostProviderPickerMenu(props: {
  readonly activeProvider: ProviderId;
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

  const showMenuSearch =
    enabledProviders.length > PROVIDER_MENU_SEARCH_THRESHOLD;
  const normalizedMenuQuery = menuQuery.trim().toLowerCase();
  const visibleMenuProviders = enabledProviders.filter(
    (pid) =>
      normalizedMenuQuery.length === 0 ||
      PROVIDER_DISPLAY_NAMES[pid].toLowerCase().includes(normalizedMenuQuery),
  );
  const activeProviderCount = countsByProvider.get(activeProvider) ?? 0;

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
          <HarnessIcon harnessId={providerIdToGuiHarnessId(activeProvider)} />
          <span>{PROVIDER_DISPLAY_NAMES[activeProvider]}</span>
          {activeProviderCount > 0 ? (
            <span data-host-override-count-badge="">{activeProviderCount}</span>
          ) : null}
          <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        data-host-provider-menu-content=""
        className="w-60"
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
                placeholder="Search providers"
                aria-label="Search providers"
                autoComplete="off"
                spellCheck={false}
                size="xs"
                className="h-8 pl-8"
              />
            </div>
          </div>
        ) : null}
        {visibleMenuProviders.length === 0 ? (
          <p className="px-2.5 py-2 text-ui-xs text-muted-foreground">
            No provider matches
          </p>
        ) : (
          visibleMenuProviders.map((pid) => {
            const count = countsByProvider.get(pid) ?? 0;
            return (
              <DropdownMenuItem
                key={pid}
                aria-current={pid === activeProvider ? "true" : undefined}
                onSelect={() => {
                  transferFocusOnClose.current = true;
                  const nextSegs = segmentsForProvider(pid);
                  const nextSeg = resolveActiveSegment(activeSegment, nextSegs);
                  onSelect(pid, nextSeg);
                  setMenuOpen(false);
                  setMenuQuery("");
                }}
                className="flex items-center justify-between gap-2"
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
              </DropdownMenuItem>
            );
          })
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

/**
 * Host `Providers` tab (seam 2): stacked provider dropdown above 7 segments
 * (`CLI & Args`, `Env`, `Permissions`, `Model Providers`, `Connectors`,
 * `Plugins`, `Skills`), cleanly partitioned into cloud-authoritative overrides
 * (works offline and on suspended sandboxes with zero wakes) and host-live
 * reads (only when the host is already online/awake).
 */
function isCloudQuerySettled(
  query: { readonly isSuccess: boolean; readonly isFetching: boolean },
  isInvalidated: boolean | undefined,
): boolean {
  return query.isSuccess && !query.isFetching && isInvalidated !== true;
}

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
  const segmentBarRef = useRef<HTMLDivElement | null>(null);

  const envItems = envItemsQuery.data ?? EMPTY_ITEMS;
  const overrides = overridesQuery.data ?? EMPTY_OVERRIDES;
  const hasExistingAuth = useHostProviderExistingAuth({
    environmentId,
    items: envItems,
    itemsReady: envItemsQuery.isSuccess,
    liveReadable: readiness.liveReadable,
    liveProviders: liveProvidersQuery.data?.providers,
  });

  const enabledProviders = useMemo(() => {
    const list = ORDERED_PROVIDERS.filter((entry) =>
      resolveCloudProviderEnabled({
        providerId: entry.providerId,
        items: envItems,
        hasExistingAuth: hasExistingAuth(entry.providerId),
      }),
    ).map((entry) => entry.providerId);
    return list.length > 0 ? list : (["claude-code"] as const);
  }, [envItems, hasExistingAuth]);

  const activeProvider = resolveActiveProvider({
    requested: props.providerId,
    requestedSegment: props.segment,
    focusKey,
    enabledProviders,
    overrides,
  });
  const availableSegments = segmentsForProvider(activeProvider);
  const activeSegment = resolveActiveSegment(props.segment, availableSegments);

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
    params: { providerId: activeProvider },
    cacheKeyIdentity: undefined,
    options: {
      enabled:
        readiness.liveReadable &&
        readiness.client !== null &&
        activeProvider === "opencode" &&
        activeSegment === "model-providers",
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

  const activeHarnessId = harnessIdOfProvider(activeProvider);
  const { countsByProvider, countsBySegment } = computeOverrideCounts(
    overrides,
    activeHarnessId,
  );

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

  if (environmentId === null) return null;

  const overridesCacheState = queryClient.getQueryState(
    hostOverrideQueryKeys.host(environmentId, hostId, viewerId),
  );
  const overridesReady = isCloudQuerySettled(
    overridesQuery,
    overridesCacheState?.isInvalidated,
  );
  const envItemsReady = isCloudQuerySettled(envItemsQuery, false);
  // Hoisted out of JSX so `react/jsx-no-leaked-render` never rewrites `&&` to `... ? ... : null`.
  const liveStateLoading =
    liveProvidersActive &&
    (liveProvidersQuery.isLoading || liveProvidersQuery.isPending);

  return (
    <div className="flex flex-col gap-4" data-testid="host-providers-tab">
      <div className="flex flex-col items-start gap-2.5">
        <HostProviderPickerMenu
          activeProvider={activeProvider}
          activeSegment={activeSegment}
          enabledProviders={enabledProviders}
          countsByProvider={countsByProvider}
          onTransferFocusToSegments={() =>
            segmentBarRef.current?.querySelector("button")?.focus()
          }
          onSelect={onSelect}
        />

        <div
          ref={segmentBarRef}
          role="tablist"
          aria-label="Provider settings"
          className="flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-border/60 bg-foreground/3 p-1"
          data-testid="host-provider-segments"
        >
          {availableSegments.map((seg) => {
            const count = countsBySegment.get(seg.id) ?? 0;
            const selected = seg.id === activeSegment;
            return (
              <button
                key={seg.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`host-provider-segment-${seg.id}`}
                data-host-override-focus-ring=""
                onClick={() => onSelect(activeProvider, seg.id)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-ui-xs font-medium whitespace-nowrap transition-colors",
                  selected
                    ? "bg-foreground/10 text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span>{seg.label}</span>
                {count > 0 ? (
                  <span data-host-override-count-badge="">{count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <div>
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
            activeHarnessId={activeHarnessId}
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
      </div>
    </div>
  );
}
