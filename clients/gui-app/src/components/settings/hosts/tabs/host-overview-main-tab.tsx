import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { OverviewCardDetailsLine } from "@/components/settings/details/overview-card-details-line";
import { useCanEditConfigurationNow } from "@/components/settings/environment/configuration-source";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  SETUP_STEPS,
  setupView,
  type SetupView,
} from "@/components/settings/host-scope/host-access-model";
import { hostChoiceOwner } from "@/components/settings/host-scope/host-choice-consequence";
import {
  MoveProgressLine,
  MoveRetryButton,
  type MoveProgress,
} from "@/components/settings/move/move-progress-line";
import { statusPlanesSupported } from "@/components/settings/move/status-planes-supported";
import { planesOfferStopSharing } from "@/components/settings/move/status-planes";
import { STOP_SHARING_CONFIRM } from "@/components/settings/move/stop-sharing-copy";
import { StopSharingSession } from "@/components/settings/move/stop-sharing-session";
import { moveItemCounts } from "@/components/settings/panels/host-overview-settings-card-model";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  moveAttemptUnderWay,
  moveAwaitsConsent,
  moveHasStopped,
  moveIsPastTheAccept,
  moveStoppedReason,
} from "@/lib/environment/move-in-progress";
import { hostQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import {
  useMoveSheetStore,
  type MoveSheetTarget,
} from "@/stores/settings/move-sheet-store";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  Cloud,
  Laptop,
  Network,
  ArrowUpRight,
  Blocks,
  Terminal,
  Users,
} from "lucide-react";
import {
  SandboxCostsPanel,
  SandboxInstallationGroup,
  SandboxSecretsPanel,
} from "@/components/hosts/sandbox-card";
import { HostDangerZone } from "@/components/settings/host-scope/host-danger-zone";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import { HostScopeConnecting } from "@/components/settings/host-scope/host-scope-gate";
import { HostAutoUpdateRow } from "@/components/settings/host-scope/host-registry-updates";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import type { UpdateHostVersionPolicyMutation } from "@/components/settings/host-scope/use-host-registry-update-mutation";
import {
  LocalUpgradeCard,
  useLocalUpgradeCardShown,
} from "@/components/settings/move/one-plan/local-upgrade-card";
import { HostEnvironmentSection } from "@/components/settings/panels/host-environment-section";
import { HostOverviewAboutThisHost } from "@/components/settings/panels/host-overview-about-this-host";
import type { HostOverviewAboutSource } from "@/components/settings/panels/host-overview-installation-model";
import type { OverviewDegradeReason } from "@/components/settings/panels/host-overview-model";
import {
  OsServiceSection,
  type OsServiceSectionProps,
} from "@/components/settings/panels/host-overview-os-service-section";
import { HostOverviewComputerInventory } from "@/components/settings/panels/host-overview-secrets-tab";
import { HostOverviewNotice } from "@/components/settings/panels/host-overview-status-card";
import { HostOverviewTabSections } from "@/components/settings/panels/host-overview-tabs";
import { HostOverviewAnswerCard } from "@/components/settings/panels/host-overview-updates";
import type { HostRowVersionFacts } from "@/components/settings/hosts/hosts-page-model";
import {
  VersionPicker,
  type VersionPickerProps,
} from "@/components/settings/panels/host-overview-version-picker";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import {
  InstallRecordGroup,
  type InstallationDetailsRecord,
} from "@/components/settings/panels/host-settings-installation-details";
import { LocalPackageManagerUpgradeHint } from "@/components/settings/panels/host-settings-package-manager-upgrade-hint";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { Button } from "@/components/ui/button";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";

/**
 * Why the version list is withheld; the Auto-update switch stays. `null` when
 * it is not withheld, and when updates are not manageable here: the answer
 * card states that reason itself, directly above.
 */
export type HostVersionFallback =
  | { readonly kind: "connecting"; readonly hostName: string }
  | { readonly kind: "unreachable"; readonly hostName: string }
  | null;

export interface HostOverviewMainTabProps {
  readonly duplicateNameCount: number;
  readonly scope: HostScope;
  readonly hostId: string;
  readonly hostName: string;
  readonly hostHealthState: HostHealthState;
  readonly usable: boolean;
  readonly connecting: boolean;
  readonly shownFromRow: boolean;
  readonly hasPageContext: boolean;
  readonly canEdit: boolean;
  readonly environmentId: string | null;
  readonly environmentName: string;
  readonly isTeamEnvironment: boolean;
  readonly isLocalSettingsHost: boolean;
  readonly retryInventory: (() => void) | null;
  readonly answerCard: ComponentProps<typeof HostOverviewAnswerCard> | null;
  readonly updateRow: ReactNode;
  readonly autoUpdate: {
    readonly item: HostListItem;
    readonly mutation: UpdateHostVersionPolicyMutation;
    readonly writable: boolean;
    readonly facts: HostRowVersionFacts | null;
  } | null;
  readonly versions: VersionPickerProps | null;
  readonly inFlight: boolean;
  readonly versionFallback: HostVersionFallback;
  readonly sandbox: HostScopeSandbox | null;
  readonly inventoryBinding: EnvironmentHostBinding | null;
  readonly about: HostOverviewAboutSource | null;
  readonly installInfoDegrade: OverviewDegradeReason | null;
  readonly record: InstallationDetailsRecord | null;
  readonly recordLoading: boolean;
  readonly recordReadFailed: boolean;
  readonly service: OsServiceSectionProps | null;
  readonly showPackageManagerHint: boolean;
}

export function HostOverviewMainTab(
  props: HostOverviewMainTabProps,
): ReactNode {
  return (
    <HostOverviewTabSections>
      {props.isLocalSettingsHost && props.sandbox === null ? (
        <LocalUpgradeCard hostId={props.hostId} hostName={props.hostName} />
      ) : null}

      <HostOverviewCoreCard
        duplicateNameCount={props.duplicateNameCount}
        scope={props.scope}
        hostId={props.hostId}
        hostName={props.hostName}
        usable={props.usable}
        connecting={props.connecting}
        shownFromRow={props.shownFromRow}
        hasPageContext={props.hasPageContext}
        canEdit={props.canEdit}
        environmentName={props.environmentName}
        isTeamEnvironment={props.isTeamEnvironment}
        isLocalSettingsHost={props.isLocalSettingsHost}
        sandbox={props.sandbox}
        retryInventory={props.retryInventory}
      />

      {props.environmentId !== null && !props.isLocalSettingsHost ? (
        <HostConfigurationLinks
          hostId={props.hostId}
          hostName={props.hostName}
        />
      ) : null}

      <HostOverviewUpdatesGroup
        answerCard={props.answerCard}
        updateRow={props.updateRow}
        autoUpdate={props.autoUpdate}
        versions={props.versions}
        inFlight={props.inFlight}
        versionFallback={props.versionFallback}
      />

      <HostOverviewInventoryGroup
        sandbox={props.sandbox}
        hostHealthState={props.hostHealthState}
        inventoryBinding={props.inventoryBinding}
      />

      <HostOverviewInstallationSection
        scope={props.scope}
        usable={props.usable}
        connecting={props.connecting}
        hostName={props.hostName}
        about={props.about}
        installInfoDegrade={props.installInfoDegrade}
        record={props.record}
        recordLoading={props.recordLoading}
        recordReadFailed={props.recordReadFailed}
        service={props.service}
        showPackageManagerHint={props.showPackageManagerHint}
      />
    </HostOverviewTabSections>
  );
}

function HostConfigurationLinks(props: {
  readonly hostId: string;
  readonly hostName: string;
}): ReactNode {
  const open = (tab: "providers" | "variables"): void => {
    const page = useHostsPageStore.getState();
    const api = getSystemTabModalApi();
    // Filtered comparisons keep their Save and next queue on Hosts.
    if (page.hostFilter !== null || page.differs || api === null) {
      page.selectTab(tab);
      return;
    }
    api.openSettings({
      section: tab === "providers" ? "providers" : "shell",
      tab: "host-overrides",
      hostId: props.hostId,
      draft: null,
      resetToGeneral: false,
    });
  };
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="wrap-anywhere text-ui-sm font-medium">
        Settings for {props.hostName}
      </h3>
      <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60">
        {(["providers", "variables"] as const).map((tab) => {
          const Icon = tab === "providers" ? Blocks : Terminal;
          return (
            <button
              key={tab}
              type="button"
              data-testid={`host-settings-link-${tab}`}
              onClick={() => open(tab)}
              className="flex w-full min-w-0 items-center gap-3 px-4 py-2.5 text-left text-ui-sm hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <Icon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 wrap-anywhere">
                {tab === "providers" ? "Providers" : "Variables & shells"}
                <span className="block text-ui-xs text-muted-foreground">
                  {tab === "providers"
                    ? "CLI paths and overrides"
                    : "Variables and shell overrides"}
                </span>
              </span>
              <span className="flex max-w-1/2 min-w-0 items-center gap-1 text-ui-xs font-medium text-primary">
                <span className="truncate">Manage for {props.hostName}</span>
                <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function HostOverviewCoreCard(props: {
  readonly duplicateNameCount: number;
  readonly scope: HostScope;
  readonly hostId: string;
  readonly hostName: string;
  readonly usable: boolean;
  readonly connecting: boolean;
  readonly shownFromRow: boolean;
  readonly hasPageContext: boolean;
  readonly canEdit: boolean;
  readonly environmentName: string;
  readonly isTeamEnvironment: boolean;
  readonly isLocalSettingsHost: boolean;
  readonly sandbox: HostScopeSandbox | null;
  readonly retryInventory: (() => void) | null;
}): ReactNode {
  const remoteAccessReach = props.isTeamEnvironment
    ? `Members of ${props.environmentName} can reach ${props.hostName}`
    : `Reach ${props.hostName} from your other devices`;
  const showFallbackRow =
    props.sandbox !== null ||
    (!props.usable && !props.connecting && props.hasPageContext);

  return (
    <div
      className="divide-y divide-border/60 rounded-xl border border-border/60 bg-card/40 px-4 py-1"
      data-testid="host-overview-core-card"
    >
      <div className="py-2 empty:hidden">
        {props.sandbox === null ? (
          <HostEnvironmentSection
            scope={props.scope}
            hostName={props.hostName}
            shownFromRow={props.shownFromRow}
          />
        ) : null}
        {showFallbackRow ? (
          <HostEnvironmentOfflineOrSandboxRow
            hostId={props.hostId}
            hostName={props.hostName}
            isSandbox={props.sandbox !== null}
            sandboxScope={
              props.sandbox !== null &&
              props.usable &&
              !props.shownFromRow &&
              !props.isTeamEnvironment &&
              props.canEdit
                ? props.scope
                : null
            }
            isLocalSettingsHost={props.isLocalSettingsHost}
            isTeamEnvironment={props.isTeamEnvironment}
            environmentName={props.environmentName}
            canEdit={props.canEdit}
          />
        ) : null}
        {props.retryInventory === null ? null : (
          <div
            role="status"
            className="mt-2 flex flex-wrap items-center gap-2 text-ui-sm"
          >
            Couldn’t confirm the settings for this computer.
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={props.retryInventory}
            >
              Retry loading settings
            </Button>
          </div>
        )}
      </div>

      {props.duplicateNameCount > 1 ? (
        <p className="py-2 text-ui-xs text-muted-foreground">{`${props.duplicateNameCount} hosts share this name`}</p>
      ) : null}

      <div
        className="flex min-w-0 items-center gap-3 py-3 text-ui-sm"
        data-testid="host-overview-remote-access-row"
      >
        <Network
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium text-foreground">Remote access</span>
          <span className="text-ui-xs text-muted-foreground">
            {remoteAccessReach}
          </span>
        </div>
      </div>
    </div>
  );
}

function HostOverviewUpdatesGroup(props: {
  readonly answerCard: ComponentProps<typeof HostOverviewAnswerCard> | null;
  readonly updateRow: ReactNode;
  readonly autoUpdate: HostOverviewMainTabProps["autoUpdate"];
  readonly versions: VersionPickerProps | null;
  readonly inFlight: boolean;
  readonly versionFallback: HostVersionFallback;
}): ReactNode {
  return (
    <div
      data-settings-anchor={
        HOST_OVERVIEW.definitions.updatesTab.anchor ?? undefined
      }
      data-testid="host-overview-updates-section"
      className="flex flex-col gap-3.5"
    >
      {props.answerCard === null ? null : (
        <HostOverviewAnswerCard {...props.answerCard} />
      )}
      {props.updateRow}
      {props.autoUpdate === null ? null : (
        <div className="rounded-md border border-border/40 px-4 py-3">
          <HostAutoUpdateRow
            item={props.autoUpdate.item}
            mutation={props.autoUpdate.mutation}
            writable={props.autoUpdate.writable}
            facts={props.autoUpdate.facts}
            className=""
          />
        </div>
      )}
      {props.versions === null ? null : (
        <VersionPicker {...props.versions} checkNowShown={!props.inFlight} />
      )}
      {props.versionFallback?.kind === "connecting" ? (
        <HostScopeConnecting hostName={props.versionFallback.hostName} />
      ) : null}
      {props.versionFallback?.kind === "unreachable" ? (
        <p className="text-ui-sm text-muted-foreground">
          Connect to {props.versionFallback.hostName} to choose a version.
        </p>
      ) : null}
    </div>
  );
}

function HostOverviewInventoryGroup(props: {
  readonly sandbox: HostScopeSandbox | null;
  readonly hostHealthState: HostHealthState;
  readonly inventoryBinding: EnvironmentHostBinding | null;
}): ReactNode {
  if (props.sandbox !== null) {
    return (
      <>
        <SettingsGroup
          group={HOST_OVERVIEW.definitions.sandboxFacts}
          showTitle
          tone="default"
          dataTestId="host-overview-sandbox-facts"
          fill={false}
        >
          <div className="flex min-w-0 flex-col gap-3 px-5 py-4">
            <SandboxInstallationGroup sandbox={props.sandbox} />
          </div>
        </SettingsGroup>
        <SandboxCostsPanel sandbox={props.sandbox} />
        <SandboxSecretsPanel
          hostState={props.hostHealthState}
          sandbox={props.sandbox}
        />
      </>
    );
  }
  if (props.inventoryBinding !== null) {
    return <HostOverviewComputerInventory binding={props.inventoryBinding} />;
  }
  return null;
}

function HostOverviewInstallationSection(props: {
  readonly scope: HostScope;
  readonly usable: boolean;
  readonly connecting: boolean;
  readonly hostName: string;
  readonly about: HostOverviewAboutSource | null;
  readonly installInfoDegrade: OverviewDegradeReason | null;
  readonly record: InstallationDetailsRecord | null;
  readonly recordLoading: boolean;
  readonly recordReadFailed: boolean;
  readonly service: OsServiceSectionProps | null;
  readonly showPackageManagerHint: boolean;
}): ReactNode {
  return (
    <div
      data-settings-anchor={
        HOST_OVERVIEW.definitions.installationTab.anchor ?? undefined
      }
      data-testid="host-overview-installation-section"
      className="flex flex-col gap-5"
    >
      {props.about === null ? null : (
        <HostOverviewAboutThisHost {...props.about} />
      )}
      <HostOverviewInstallationHostGroups
        usable={props.usable}
        connecting={props.connecting}
        hostName={props.hostName}
        installInfoDegrade={props.installInfoDegrade}
        record={props.record}
        recordLoading={props.recordLoading}
        recordReadFailed={props.recordReadFailed}
        service={props.service}
      />
      {props.showPackageManagerHint ? <LocalPackageManagerUpgradeHint /> : null}
      <HostDangerZone scope={props.scope} />
    </div>
  );
}

function renderEnvironmentIcon(
  isLocalSettingsHost: boolean,
  isTeamEnvironment: boolean,
): ReactNode {
  if (isLocalSettingsHost) {
    return (
      <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    );
  }
  if (isTeamEnvironment) {
    return (
      <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    );
  }
  return (
    <Cloud className="size-4 shrink-0 text-muted-foreground" aria-hidden />
  );
}

function activePersonalSandbox(
  sandbox: HostScopeSandbox,
  hostId: string,
): boolean {
  if (
    sandbox.ownerKind !== "user" ||
    sandbox.teamOwned ||
    sandbox.state !== "awake" ||
    sandbox.frozen ||
    sandbox.cachedListOnly ||
    sandbox.lifecycleFromRegistry
  )
    return false;
  const { summary } = sandbox;
  return (
    summary?.hostId === hostId &&
    summary.kind === "agent" &&
    !summary.burst &&
    !summary.setupBuild &&
    summary.createdBy === null &&
    summary.wakePayer === null
  );
}

function canManageSandbox(
  scope: HostScope,
  hostId: string,
  viewer: string | null,
): boolean {
  const host = scope.host;
  if (
    host === null ||
    host.hostId !== hostId ||
    scope.hostId !== hostId ||
    host.sandbox === null
  )
    return false;
  const owner = hostChoiceOwner(host);
  return (
    viewer !== null &&
    owner.kind === "user" &&
    owner.id === viewer &&
    activePersonalSandbox(host.sandbox, hostId)
  );
}

interface SandboxMoveCapabilities {
  readonly statusSupported: boolean;
  readonly canRejoinMethods: boolean;
  readonly canStopMethods: boolean;
}

// The general Move executor refuses sandboxes. Only the reviewed Stop and
// the fixed Personal plan/stage/start path are supported for their owner.
function useSandboxMoveCapabilities(
  client: NonNullable<HostScope["client"]>,
  hostId: string,
): SandboxMoveCapabilities {
  const version = useHostNegotiatedMethodVersion(client, "environment.status");
  const plan = useHostSupportsMethod(hostId, "environment.move.plan");
  const stage = useHostSupportsMethod(hostId, "environment.move.stage");
  const start = useHostSupportsMethod(hostId, "environment.move.start");
  const preview = useHostSupportsMethod(hostId, "environment.move.stopPreview");
  const stop = useHostSupportsMethod(hostId, "environment.move.stop");
  const statusSupported = statusPlanesSupported(version);
  const canRejoinMethods = statusSupported && plan && stage && start;
  return {
    statusSupported,
    canRejoinMethods,
    canStopMethods: canRejoinMethods && preview && stop,
  };
}

type SandboxEnvironmentReading =
  | { readonly kind: "fallback"; readonly keepRejoinSheet: boolean }
  | { readonly kind: "stop"; readonly keepRejoinSheet: false }
  | {
      readonly kind: "personal";
      readonly canReopenProgress: boolean;
      readonly keepRejoinSheet: boolean;
    }
  | {
      readonly kind: "local";
      readonly canRejoin: boolean;
      readonly canReopenProgress: boolean;
      readonly keepRejoinSheet: boolean;
    }
  | {
      readonly kind: "progress";
      readonly status: EnvironmentStatusResponseV14;
      readonly progress: MoveProgress;
      readonly isLocal: boolean;
      readonly keepRejoinSheet: true;
    }
  | {
      readonly kind: "setup";
      readonly status: EnvironmentStatusResponseV14;
      readonly setup: SetupView;
      readonly isLocal: boolean;
      readonly canReopenProgress: boolean;
      readonly keepRejoinSheet: true;
    };

function progressReadingFromStatus(
  status: EnvironmentStatusResponseV14,
  isLocal: boolean,
): SandboxEnvironmentReading {
  const { applied, total } = moveItemCounts(status);
  const progress: MoveProgress = moveHasStopped(status)
    ? {
        kind: "move_stopped",
        reason:
          moveStoppedReason(status.setup?.state ?? "") ?? "it couldn't finish",
        left: total - applied,
      }
    : { kind: "moving", applied, total };
  return {
    kind: "progress",
    status,
    progress,
    isLocal,
    keepRejoinSheet: true,
  };
}

function localOrPersonalReadingFromStatus(
  status: EnvironmentStatusResponseV14,
  capabilities: SandboxMoveCapabilities,
  isLocalCohort: boolean,
): SandboxEnvironmentReading {
  const underWay = moveAttemptUnderWay(status);
  const personalAttemptUnderWay =
    underWay && status.move?.target?.kind === "personal";
  if (isLocalCohort || status.principal === null) {
    const canRejoin =
      capabilities.canRejoinMethods &&
      !underWay &&
      (isLocalCohort || moveAwaitsConsent(status));
    return {
      kind: "local",
      canRejoin,
      canReopenProgress: personalAttemptUnderWay,
      keepRejoinSheet: canRejoin || underWay,
    };
  }
  if (
    capabilities.canStopMethods &&
    !underWay &&
    planesOfferStopSharing(status.planes)
  ) {
    return { kind: "stop", keepRejoinSheet: false };
  }
  return {
    kind: "personal",
    canReopenProgress: personalAttemptUnderWay,
    keepRejoinSheet: personalAttemptUnderWay,
  };
}

function sandboxEnvironmentReadingFromStatus(
  status: EnvironmentStatusResponseV14,
  capabilities: SandboxMoveCapabilities,
): SandboxEnvironmentReading {
  if (status.principal?.kind === "team") {
    return { kind: "fallback", keepRejoinSheet: false };
  }
  const isLocalCohort = localRowCohort(status).kind === "local";
  const isLocal = isLocalCohort || status.principal === null;
  if (moveIsPastTheAccept(status)) {
    return progressReadingFromStatus(status, isLocal);
  }
  const setup = setupView(status.setup);
  if (setup !== null) {
    const canReopenProgress =
      moveAttemptUnderWay(status) && status.move?.target?.kind === "personal";
    return {
      kind: "setup",
      status,
      setup,
      isLocal,
      canReopenProgress,
      keepRejoinSheet: true,
    };
  }
  return localOrPersonalReadingFromStatus(status, capabilities, isLocalCohort);
}

function useSandboxEnvironmentReading(
  client: NonNullable<HostScope["client"]>,
  hostId: string,
): SandboxEnvironmentReading {
  const capabilities = useSandboxMoveCapabilities(client, hostId);
  const read = useEnvironmentStatusRead(
    client,
    hostId,
    capabilities.statusSupported,
  );
  if (!capabilities.statusSupported || !read.supported) {
    return { kind: "fallback", keepRejoinSheet: false };
  }
  if (read.isError || read.data === null) {
    return { kind: "fallback", keepRejoinSheet: true };
  }
  return sandboxEnvironmentReadingFromStatus(read.data, capabilities);
}

function closeOwnedMoveSheet(openedTargetRef: {
  current: MoveSheetTarget | null;
}): void {
  const opened = openedTargetRef.current;
  if (opened === null) return;
  openedTargetRef.current = null;
  const sheet = useMoveSheetStore.getState();
  if (sheet.target === opened) sheet.closeSheet();
}

function PersonalSandboxStopRow(props: {
  readonly client: NonNullable<HostScope["client"]>;
  readonly hostId: string;
  readonly hostName: string;
}): ReactNode {
  const { client, hostId, hostName } = props;
  const [open, setOpen] = useState(false);
  const canEditNow = useCanEditConfigurationNow();
  return (
    <>
      <EnvironmentSourceRow
        local={false}
        team={false}
        text="Personal"
        control={
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="overview-stop-sharing"
            onClick={() => {
              if (canEditNow()) setOpen(true);
            }}
          >
            {STOP_SHARING_CONFIRM}
          </Button>
        }
      />
      <StopSharingSession
        client={client}
        hostId={hostId}
        hostName={hostName}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

function ReopenProgressButton(props: {
  readonly shown: boolean;
  readonly onReopen: () => void;
}): ReactNode {
  if (!props.shown) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="host-environment-move-progress"
      onClick={props.onReopen}
    >
      View progress
    </Button>
  );
}

function PersonalSandboxProgressRow(props: {
  readonly client: NonNullable<HostScope["client"]>;
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV14;
  readonly progress: MoveProgress;
  readonly isLocal: boolean;
  readonly showReopen: boolean;
  readonly onReopenProgress: () => void;
}): ReactNode {
  const statusForLine =
    props.progress.kind === "moving" && props.status.moveDestination === null
      ? { ...props.status, moveDestination: { kind: "personal" as const } }
      : props.status;
  return (
    <div className="shrink-0" data-testid="host-settings-source">
      <SettingsRow
        row={HOST_OVERVIEW.definitions.settingsRow}
        status={
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {renderEnvironmentIcon(props.isLocal, false)}
            <MoveProgressLine
              client={props.client}
              hostId={props.hostId}
              hostName={props.hostName}
              status={statusForLine}
              progress={props.progress}
            />
            {props.progress.kind === "move_stopped" ? (
              <OverviewCardDetailsLine
                client={props.client}
                hostId={props.hostId}
                hostName={props.hostName}
                status={props.status}
              />
            ) : null}
          </div>
        }
        control={
          <ReopenProgressButton
            shown={props.showReopen}
            onReopen={props.onReopenProgress}
          />
        }
      />
    </div>
  );
}

function PersonalSandboxSetupRow(props: {
  readonly client: NonNullable<HostScope["client"]>;
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV14;
  readonly setup: SetupView;
  readonly isLocal: boolean;
  readonly showReopen: boolean;
  readonly onReopenProgress: () => void;
}): ReactNode {
  const runningLabel =
    SETUP_STEPS[props.setup.stepIndex]?.label ?? "Setting up this host";
  return (
    <div className="shrink-0" data-testid="host-settings-source">
      <SettingsRow
        row={HOST_OVERVIEW.definitions.settingsRow}
        status={
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {renderEnvironmentIcon(props.isLocal, false)}
            {props.setup.kind === "stopped" ? (
              <>
                <span
                  className="text-warning-foreground"
                  data-testid="host-settings-card-setup-stopped"
                >
                  {props.setup.text}
                </span>
                <MoveRetryButton
                  client={props.client}
                  hostId={props.hostId}
                  variant="ghost"
                />
              </>
            ) : (
              <span data-testid="host-settings-card-setup-running">
                {runningLabel}
              </span>
            )}
            <OverviewCardDetailsLine
              client={props.client}
              hostId={props.hostId}
              hostName={props.hostName}
              status={props.status}
            />
          </div>
        }
        control={
          <ReopenProgressButton
            shown={props.showReopen}
            onReopen={props.onReopenProgress}
          />
        }
      />
    </div>
  );
}

function PersonalSandboxEnvironment(props: {
  readonly client: NonNullable<HostScope["client"]>;
  readonly hostId: string;
  readonly hostName: string;
  readonly fallback: ReactNode;
}): ReactNode {
  const { client, hostId, hostName } = props;
  const queryClient = useQueryClient();
  const canEditNow = useCanEditConfigurationNow();
  const reading = useSandboxEnvironmentReading(client, hostId);
  const progressOpen = useMoveProgressDialogStore(
    (state) => state.target?.hostId === hostId,
  );
  const openedTargetRef = useRef<MoveSheetTarget | null>(null);
  // The Personal sheet lives above Settings. Retire just this opening if the
  // owner, selection, permission or rejoin eligibility ends while reviewing it.
  useLayoutEffect(() => {
    if (!reading.keepRejoinSheet) closeOwnedMoveSheet(openedTargetRef);
  }, [reading.keepRejoinSheet]);
  useLayoutEffect(
    () => () => {
      closeOwnedMoveSheet(openedTargetRef);
    },
    [],
  );
  const reopenProgress = (): void => {
    if (!canEditNow()) return;
    useMoveProgressDialogStore.getState().openDialog({ hostId, hostName });
    queueMicrotask(() => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(hostId, "environment.status"),
      });
    });
  };
  switch (reading.kind) {
    case "fallback":
      return props.fallback;
    case "stop":
      return (
        <PersonalSandboxStopRow
          client={client}
          hostId={hostId}
          hostName={hostName}
        />
      );
    case "personal": {
      const canReopen = reading.canReopenProgress && !progressOpen;
      return (
        <EnvironmentSourceRow
          local={false}
          team={false}
          text="Personal"
          control={
            <ReopenProgressButton shown={canReopen} onReopen={reopenProgress} />
          }
        />
      );
    }
    case "progress":
      return (
        <PersonalSandboxProgressRow
          client={client}
          hostId={hostId}
          hostName={hostName}
          status={reading.status}
          progress={reading.progress}
          isLocal={reading.isLocal}
          showReopen={!progressOpen}
          onReopenProgress={reopenProgress}
        />
      );
    case "setup": {
      const showReopen = reading.canReopenProgress && !progressOpen;
      return (
        <PersonalSandboxSetupRow
          client={client}
          hostId={hostId}
          hostName={hostName}
          status={reading.status}
          setup={reading.setup}
          isLocal={reading.isLocal}
          showReopen={showReopen}
          onReopenProgress={reopenProgress}
        />
      );
    }
    case "local": {
      let control: ReactNode = null;
      if (reading.canRejoin) {
        control = (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="host-environment-move-personal"
            onClick={() => {
              if (!canEditNow()) return;
              const target: MoveSheetTarget = { hostId, hostName };
              openedTargetRef.current = target;
              useMoveSheetStore.getState().openSheet(target);
            }}
          >
            Move to Personal…
          </Button>
        );
      } else if (reading.canReopenProgress && !progressOpen) {
        control = <ReopenProgressButton shown onReopen={reopenProgress} />;
      }
      return (
        <EnvironmentSourceRow
          local
          team={false}
          text={`Local · settings stay on ${hostName}`}
          control={control}
        />
      );
    }
  }
}

function HostEnvironmentOfflineOrSandboxRow(props: {
  readonly sandboxScope: HostScope | null;
  readonly hostId: string;
  readonly hostName: string;
  readonly isSandbox: boolean;
  readonly isLocalSettingsHost: boolean;
  readonly isTeamEnvironment: boolean;
  readonly environmentName: string;
  readonly canEdit: boolean;
}): ReactNode {
  const upgradeCardShown = useLocalUpgradeCardShown(props.hostId);
  const viewer = useAuthStore(signedInUserId);
  const statusText = props.isLocalSettingsHost
    ? `Local · settings stay on ${props.hostName}`
    : props.environmentName;

  let control: ReactNode = null;
  if (!props.isSandbox) {
    if (props.isLocalSettingsHost) {
      if (!upgradeCardShown) {
        control = (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled
            data-testid="host-environment-move-when-online"
          >
            Move when online
          </Button>
        );
      }
    } else if (props.isTeamEnvironment) {
      // Offline team computers can still be reclaimed to Local via authn-v3 (`Team → Local`).
      control = (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!props.canEdit}
          data-testid="host-environment-move-to"
          onClick={() =>
            openMoveDialog({
              hostId: props.hostId,
              from: "team",
              to: null,
            })
          }
        >
          Move to…
        </Button>
      );
    } else {
      control = (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled
          data-testid="host-environment-move-when-online"
        >
          Move when online
        </Button>
      );
    }
  }

  const row = (
    <EnvironmentSourceRow
      local={props.isLocalSettingsHost}
      team={props.isTeamEnvironment}
      text={statusText}
      control={control}
    />
  );
  const scope = props.sandboxScope;
  if (
    scope === null ||
    scope.client === null ||
    !canManageSandbox(scope, props.hostId, viewer)
  )
    return row;
  return (
    <PersonalSandboxEnvironment
      key={props.hostId}
      client={scope.client}
      hostId={props.hostId}
      hostName={props.hostName}
      fallback={row}
    />
  );
}

function EnvironmentSourceRow(props: {
  readonly local: boolean;
  readonly team: boolean;
  readonly text: string;
  readonly control: ReactNode;
}): ReactNode {
  return (
    <div className="shrink-0" data-testid="host-settings-source">
      <SettingsRow
        row={HOST_OVERVIEW.definitions.settingsRow}
        status={
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {renderEnvironmentIcon(props.local, props.team)}
            <span>{props.text}</span>
          </div>
        }
        control={props.control}
      />
    </div>
  );
}

function HostOverviewInstallationHostGroups(props: {
  readonly usable: boolean;
  readonly connecting: boolean;
  readonly hostName: string;
  readonly installInfoDegrade: OverviewDegradeReason | null;
  readonly record: InstallationDetailsRecord | null;
  readonly recordLoading: boolean;
  readonly recordReadFailed: boolean;
  readonly service: OsServiceSectionProps | null;
}): ReactNode {
  if (props.connecting) {
    return <HostScopeConnecting hostName={props.hostName} />;
  }
  if (!props.usable) {
    return (
      <p
        className="text-ui-sm text-muted-foreground"
        data-testid="host-overview-installation-needs-connection"
      >
        The install record and OS service are read from {props.hostName}, so
        they need a connection.
      </p>
    );
  }
  if (
    props.installInfoDegrade === "unsupported" &&
    props.service?.degrade === "unsupported"
  ) {
    return (
      <HostOverviewNotice testId="host-overview-installation-unsupported">
        {`Update ${props.hostName} to see its activity here.`}
      </HostOverviewNotice>
    );
  }
  return (
    <>
      <InstallRecordGroup
        hostName={props.hostName}
        degrade={props.installInfoDegrade}
        record={props.record}
        loading={props.recordLoading}
        readFailed={props.recordReadFailed}
      />
      {props.service === null ? null : <OsServiceSection {...props.service} />}
    </>
  );
}
