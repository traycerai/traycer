import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { ProviderRowDetails } from "@/components/settings/details/provider-row-details";
import { PROVIDERS } from "@/components/settings/panels/providers-settings.definitions";
import {
  ProviderPackVersionManagerPanel,
  type EnvironmentPackAction,
  type EnvironmentPackPinSelection,
} from "@/components/settings/panels/provider-pack-version-manager-panel";
import { useProviderPackVersionManagerSupport } from "@/components/settings/panels/provider-pack-version-manager-capability";
import { managedVersionsUnavailableMessage } from "@/components/settings/panels/provider-pack-version-manager-model";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { Switch } from "@/components/ui/switch";
import type { HostRpcRegistry } from "@/lib/host";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { configurationPackValueSchema } from "@/hooks/environment/team/configuration-item-values";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  environmentCloudQuery,
  useEnvironmentCloudMutation,
} from "@/hooks/environment/use-environment-cloud";
import { environmentMutationKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  useCanEditConfiguration,
  useCanEditConfigurationNow,
  useConfigurationSource,
} from "./configuration-source";

interface PackPolicyValue {
  readonly pinnedVersion: string | null;
  readonly autoDownload: boolean;
}

const DEFAULT_PACK_POLICY: PackPolicyValue = {
  pinnedVersion: null,
  autoDownload: true,
};

/**
 * The viewed computer's pack facts for the version menu. Null when no
 * computer is being viewed, or its list cannot be trusted (offline or error).
 */
export interface EnvironmentPackHostMenu {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly packId: ProviderCliState["packId"];
  readonly managedVersions: ProviderCliState["managedVersions"];
  readonly managedVersionsUnavailable: ProviderCliState["managedVersionsUnavailable"];
  readonly macosRequirement: ProviderCliState["macosRequirement"];
}

type VersionMenuData =
  | {
      readonly kind: "panel";
      readonly packId: string;
      readonly packDisplayName: string;
      readonly managedVersions: NonNullable<
        ProviderCliState["managedVersions"]
      >;
      readonly refusedVersions: NonNullable<
        ProviderCliState["macosRequirement"]
      >["refusedVersions"];
      readonly runningMacos: string | null;
    }
  | {
      readonly kind: "unavailable";
      readonly packId: string;
      readonly packDisplayName: string;
      readonly message: string;
    };

/**
 * Same hide rule as the host candidate table: no host, or a provider with no
 * managed pack, hides the chevron. Every other failure is a sentence inside
 * the menu. Mounting the panel with a null host would spin forever on
 * "Checking host support…", which that table refuses to do.
 */
function environmentVersionMenuData(args: {
  readonly hostId: string | null;
  readonly supportsVersionManager: boolean | null;
  readonly packId: ProviderCliState["packId"];
  readonly managedVersions: ProviderCliState["managedVersions"];
  readonly managedVersionsUnavailable: ProviderCliState["managedVersionsUnavailable"];
  readonly macosRequirement: ProviderCliState["macosRequirement"];
}): VersionMenuData | null {
  if (args.hostId === null) return null;
  if (args.packId === null || args.packId === undefined) return null;
  const packDisplayName = `${args.packId} CLI`;
  if (args.supportsVersionManager === false) {
    return {
      kind: "unavailable",
      packId: args.packId,
      packDisplayName,
      message: managedVersionsUnavailableMessage("host-unsupported"),
    };
  }
  if (args.managedVersions === null || args.managedVersions === undefined) {
    const unavailable = args.managedVersionsUnavailable;
    if (unavailable === null || unavailable === undefined) return null;
    return {
      kind: "unavailable",
      packId: args.packId,
      packDisplayName,
      message: managedVersionsUnavailableMessage(unavailable.reason),
    };
  }
  return {
    kind: "panel",
    packId: args.packId,
    packDisplayName,
    managedVersions: args.managedVersions,
    refusedVersions: args.macosRequirement?.refusedVersions ?? [],
    runningMacos: args.macosRequirement?.runningMacos ?? null,
  };
}

/**
 * Environment CLI is one selected row: Managed, plus the pack version.
 * A path belongs to one computer, so this table has no path field and no
 * PATH or custom-binary candidates. The version cell is the Managed version
 * menu. Automatic updates stay the Updates group under the table.
 */
function ManagedCliRow(props: {
  readonly providerName: string;
  readonly version: ReactNode;
  readonly trailing: ReactNode;
  readonly radioDisabled: boolean;
}): ReactNode {
  return (
    <div
      className="overflow-clip rounded-lg border border-border/60 bg-card/40"
      data-testid="environment-cli-managed"
    >
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-3 border-b border-border/50 bg-foreground/3 px-4 py-2 text-ui-xs font-medium text-muted-foreground">
        <span />
        <span>Path</span>
        <span className="text-right">Version</span>
      </div>
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-ui-sm">
        <input
          type="radio"
          name="environment-cli-managed"
          checked
          disabled={props.radioDisabled}
          aria-label={`Managed ${props.providerName} CLI`}
          onChange={() => undefined}
        />
        <span className="font-medium text-foreground">Managed</span>
        <div className="flex items-center justify-end gap-1.5">
          {props.version}
          {props.trailing}
        </div>
      </div>
    </div>
  );
}

function readPackPolicy(item: ConfigurationItem | null): PackPolicyValue {
  if (item === null) return DEFAULT_PACK_POLICY;
  return configurationPackValueSchema.parse(item.value);
}

/** A cloud revision that arrived after the one this editor last accepted. */
function revisionIsNewer(next: number | null, known: number | null): boolean {
  if (next === null) return false;
  if (known === null) return true;
  return next > known;
}

function VersionMenuTrigger(props: {
  readonly data: VersionMenuData;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly versionLabel: string;
  readonly environmentPin: EnvironmentPackPinSelection;
}): ReactNode {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const insets = useSafeAreaCollisionPadding();
  const [dialogContainer, setDialogContainer] = useState<HTMLElement | null>(
    null,
  );
  return (
    <Popover
      onOpenChange={(next) => {
        if (!next) return;
        setDialogContainer(
          triggerRef.current?.closest<HTMLElement>(
            '[data-slot="dialog-content"]',
          ) ?? null,
        );
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          size="xs"
          aria-label={`${props.data.packDisplayName} version`}
        >
          <span className="font-mono">{props.versionLabel}</span>
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        layout="bare"
        align="end"
        container={dialogContainer ?? undefined}
        collisionBoundary={dialogContainer ?? undefined}
        collisionPadding={
          dialogContainer === null
            ? {
                top: Math.max(8, insets.top),
                right: Math.max(8, insets.right),
                bottom: Math.max(8, insets.bottom),
                left: Math.max(8, insets.left),
              }
            : 8
        }
        className="flex max-h-[min(var(--radix-popover-content-available-height,70vh),70vh,32rem)] w-[min(90vw,26rem)] flex-col overflow-hidden"
      >
        {props.data.kind === "unavailable" ? (
          <div className="px-4 py-3" data-testid="version-manager-unavailable">
            <p className="text-ui-sm font-medium text-foreground">
              {props.data.packDisplayName} versions are unavailable
            </p>
            <p className="mt-1 text-ui-xs text-muted-foreground">
              {props.data.message}
            </p>
          </div>
        ) : (
          <ProviderPackVersionManagerPanel
            packId={props.data.packId}
            packDisplayName={props.data.packDisplayName}
            managedVersions={props.data.managedVersions}
            refusedVersions={props.data.refusedVersions}
            runningMacos={props.data.runningMacos}
            hostId={props.hostId}
            client={props.client}
            environmentPin={props.environmentPin}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function ManagedVersionMenu(props: {
  readonly providerName: string;
  readonly packId: string;
  readonly pinnedVersion: string | null;
  readonly host: EnvironmentPackHostMenu | null;
  readonly radioDisabled: boolean;
  readonly environmentPin: EnvironmentPackPinSelection;
}): ReactNode {
  const hostId = props.host?.hostId ?? null;
  const supportsVersionManager = useProviderPackVersionManagerSupport(hostId);
  const data = environmentVersionMenuData({
    hostId,
    supportsVersionManager,
    packId: props.host?.packId,
    managedVersions: props.host?.managedVersions,
    managedVersionsUnavailable: props.host?.managedVersionsUnavailable,
    macosRequirement: props.host?.macosRequirement,
  });
  const versionLabel = props.pinnedVersion ?? "Latest";
  return (
    <ManagedCliRow
      providerName={props.providerName}
      radioDisabled={props.radioDisabled}
      version={
        data === null || hostId === null ? (
          <span className="text-right font-mono text-ui-xs text-muted-foreground">
            {versionLabel}
          </span>
        ) : (
          <VersionMenuTrigger
            data={data}
            hostId={hostId}
            client={props.host?.client ?? null}
            versionLabel={versionLabel}
            environmentPin={props.environmentPin}
          />
        )
      }
      trailing={
        /* Which computers have not followed the pin, and why. */
        <ProviderRowDetails
          kind="pack_policy"
          itemKey={props.packId}
          title={`${props.providerName} CLI`}
        />
      }
    />
  );
}

function PackUpdatesGroup(props: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}): ReactNode {
  return (
    <SettingsGroup
      group={PROVIDERS.definitions.packUpdates}
      showTitle
      tone="default"
      dataTestId="environment-pack-updates-group"
      fill={false}
    >
      <SettingsRow
        row={PROVIDERS.definitions.packUpdatesAutoDownload}
        status={null}
        control={
          <div className="flex items-center gap-2">
            {props.pending ? <MutedAgentSpinner /> : null}
            <Switch
              checked={props.checked}
              disabled={props.disabled}
              aria-label="Download updates automatically"
              data-testid="environment-pack-updates-switch"
              onCheckedChange={props.onCheckedChange}
            />
          </div>
        }
      />
    </SettingsGroup>
  );
}

/** A create followed by deletion can return the very same empty array. */
function usePackPolicyReadback(environmentId: string, packId: string) {
  const viewerId = useCloudChatViewerId();
  const { queryKey } = environmentCloudQuery(
    "environment.configuration.items",
    { environmentId },
    viewerId,
    ["providers"],
  );
  const queryClient = useQueryClient();
  const subscribe = useQueryEntrySubscribe(queryKey);
  const snapshot = () => {
    const state =
      queryClient.getQueryState<readonly ConfigurationItem[]>(queryKey);
    if (
      state?.status !== "success" ||
      state.fetchStatus !== "idle" ||
      state.isInvalidated ||
      state.data === undefined ||
      state.data.some(
        (item) => item.kind === "pack_policy" && item.key === packId,
      )
    )
      return 0;
    return state.dataUpdateCount;
  };
  const absence = useSyncExternalStore(subscribe, snapshot, snapshot);
  return { queryKey, absence };
}

export function TeamPackItem(props: {
  readonly providerName: string;
  readonly packId: string;
  readonly item: ConfigurationItem | null;
  readonly host: EnvironmentPackHostMenu | null;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const mayWrite = useCanEditConfigurationNow();
  const slot = useWriteSlot<EnvironmentPackAction>();
  const queries = useQueryClient();
  const { queryKey, absence } = usePackPolicyReadback(
    source.kind === "pool" ? source.environmentId : "",
    props.packId,
  );
  const itemRevision = props.item?.revision ?? null;
  const read = {
    value: readPackPolicy(props.item),
    revision: itemRevision,
    readRevision: itemRevision,
    updates: absence,
  };
  const [accepted, setAccepted] = useState(read);
  const confirmedAbsent =
    itemRevision === null &&
    accepted.revision !== null &&
    absence > accepted.updates;
  if (itemRevision !== accepted.readRevision || confirmedAbsent) {
    setAccepted(
      itemRevision !== null && revisionIsNewer(accepted.revision, itemRevision)
        ? { ...accepted, readRevision: itemRevision }
        : read,
    );
  }
  const { value: stored, revision } = accepted;
  const put = useEnvironmentCloudMutation({
    method: "environment.configuration.items.put",
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    errorMessage: "Couldn't save these settings.",
    invalidateMethods: [],
    onSuccess: (result, request) => {
      if (result.outcome === "saved") {
        // Sample before invalidating so even an immediate answer counts.
        const updates = queries.getQueryState(queryKey)?.dataUpdateCount ?? 0;
        const writtenRevision = result.revision ?? request.revision;
        const value = configurationPackValueSchema.parse(request.value);
        setAccepted((current) => {
          if (
            (current !== accepted && current.readRevision === null) ||
            revisionIsNewer(current.revision, writtenRevision)
          ) {
            return current;
          }
          return { ...current, value, revision: writtenRevision, updates };
        });
      }
      invalidateConfigurationReads(queries, request.environmentId, [
        "environment.configuration.items",
      ]);
    },
  });
  const pending = slot.holder !== null;

  // Both controls write this environment pack_policy item. The switch sends
  // the stored pin with the new autoDownload. Choosing a version sends the
  // stored autoDownload with the new pin. The viewed computer supplies only
  // the list of versions.
  const writePack = (
    action: EnvironmentPackAction,
    sent: PackPolicyValue,
  ): void => {
    const release = slot.take(action);
    if (release === null) return;
    if (!mayWrite() || source.kind !== "pool") {
      release();
      return;
    }
    const environmentId = source.environmentId;
    void (async () => {
      try {
        if (!mayWrite()) return;
        const result = await put.mutateAsync({
          environmentId,
          kind: "pack_policy",
          key: props.packId,
          os: null,
          value: {
            pinnedVersion: sent.pinnedVersion,
            autoDownload: sent.autoDownload,
          },
          revision,
          from: null,
        });
        props.onOutcome(result);
      } catch {
        // useEnvironmentCloudMutation already reports the failure.
      } finally {
        release();
      }
    })();
  };
  const writeUpdates = (autoDownload: boolean): void => {
    writePack("updates", { pinnedVersion: stored.pinnedVersion, autoDownload });
  };
  const writePin = (pinnedVersion: string | null): void => {
    writePack(pinnedVersion === null ? "clear" : `pin:${pinnedVersion}`, {
      pinnedVersion,
      autoDownload: stored.autoDownload,
    });
  };

  return (
    <>
      <ManagedVersionMenu
        providerName={props.providerName}
        packId={props.packId}
        pinnedVersion={stored.pinnedVersion}
        host={props.host}
        radioDisabled={!canEdit || pending}
        environmentPin={{
          pinnedVersion: stored.pinnedVersion,
          onSelectVersion: writePin,
          pending: slot.holder,
        }}
      />
      <PackUpdatesGroup
        checked={stored.autoDownload}
        disabled={!canEdit || pending}
        pending={slot.holder === "updates"}
        onCheckedChange={writeUpdates}
      />
    </>
  );
}
