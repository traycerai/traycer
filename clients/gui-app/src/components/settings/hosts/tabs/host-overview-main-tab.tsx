import { useTeamMoveSource } from "@/hooks/environment/computer-placement";
import { useClaimPlacementRead } from "@/hooks/auth/use-team-computers";
import { ClaimPlacementRow } from "@/components/settings/team/claim-placement-row";
import { useHostSelectionKey } from "@/components/settings/environment/configuration-source";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { OwnSettingsLabel } from "@/components/settings/environment/host-value-source";
import type { ComponentProps, ReactNode } from "react";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  Activity,
  Blocks,
  ChevronRight,
  GitBranch,
  MemoryStick,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { SandboxDetailsMissing } from "@/components/hosts/sandbox-card";
import { HostScopeConnecting } from "@/components/settings/host-scope/host-scope-gate";
import { HostAutoUpdateRow } from "@/components/settings/host-scope/host-registry-updates";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import type { UpdateHostVersionPolicyMutation } from "@/components/settings/host-scope/use-host-registry-update-mutation";
import {
  LocalUpgradeCard,
  useLocalUpgradeCardShown,
} from "@/components/settings/move/one-plan/local-upgrade-card";
import { HostEnvironmentSection } from "@/components/settings/panels/host-environment-section";
import { HostOverviewAttention } from "@/components/settings/panels/host-overview-attention";
import { HostOverviewDetails } from "@/components/settings/panels/host-overview-details";
import {
  EnvironmentKindIcon,
  HostOverviewRow,
} from "@/components/settings/panels/host-overview-row";
import { formatSandboxDate } from "@/lib/sandboxes/sandbox-row-lines";
import { useSampledNow } from "@/lib/relative-time";
import { HostCostRow } from "@/components/settings/panels/host-cost-row";
import { HostStaysOnRow } from "@/components/settings/panels/host-stays-on-row";
import type { OverviewDegradeReason } from "@/components/settings/panels/host-overview-model";
import type { OsServiceSectionProps } from "@/components/settings/panels/host-overview-os-service-section";
import { useOsServiceConfirms } from "@/components/settings/panels/use-os-service-confirms";
import { HostOverviewTabSections } from "@/components/settings/panels/host-overview-tabs";
import { HostOverviewAnswerCard } from "@/components/settings/panels/host-overview-updates";
import type { HostRowVersionFacts } from "@/components/settings/hosts/hosts-page-model";
import {
  VersionPicker,
  type VersionPickerProps,
} from "@/components/settings/panels/host-overview-version-picker";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import type { InstallationDetailsRecord } from "@/components/settings/panels/host-settings-installation-details";
import { LocalPackageManagerUpgradeHint } from "@/components/settings/panels/host-settings-package-manager-upgrade-hint";
import { Button } from "@/components/ui/button";
import type { HostOverrideSummaryEntry } from "@/hooks/environment/use-host-overrides-summary-query";
import {
  hostRunningLine,
  type HostRunningState,
} from "@/components/settings/hosts/tabs/host-running-state";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { openHostSettings } from "@/stores/settings/hosts-page-store";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";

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
  readonly usable: boolean;
  readonly connecting: boolean;
  readonly shownFromRow: boolean;
  readonly hasPageContext: boolean;
  readonly canEdit: boolean;
  readonly environmentId: string | null;
  readonly environmentName: string;
  readonly isTeamEnvironment: boolean;
  readonly isLocalSettingsHost: boolean;
  /** Opens the settings of a still-local computer seen from Personal. */
  readonly onOpenOwnSettings: (() => void) | null;
  readonly retryInventory: (() => void) | null;
  readonly sandbox: HostScopeSandbox | null;
  /** What the host has different from its environment; `null` while not known. */
  readonly overrides: readonly HostOverrideSummaryEntry[] | null;
  readonly running: HostRunningState;
  readonly onOpenRunning: () => void;
  readonly createdAt: string | null;
  readonly installInfoDegrade: OverviewDegradeReason | null;
  readonly record: InstallationDetailsRecord | null;
  readonly recordLoading: boolean;
  readonly recordReadFailed: boolean;
  readonly service: OsServiceSectionProps | null;
}

export interface HostOverviewUpdatesTabProps {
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
  readonly showPackageManagerHint: boolean;
}

export function HostOverviewMainTab(
  props: HostOverviewMainTabProps,
): ReactNode {
  const serviceConfirms = useOsServiceConfirms(props.service);
  const local = props.isLocalSettingsHost && props.sandbox === null;
  const claim = useClaimPlacementRead(props.hostId, local);
  return (
    <HostOverviewTabSections>
      {local &&
      !claim.isLoading &&
      (claim.data === undefined ||
        claim.data === null ||
        claim.data.state === "local") ? (
        <LocalUpgradeCard hostId={props.hostId} hostName={props.hostName} />
      ) : null}
      <HostOverviewAttention
        hostId={props.hostId}
        hostName={props.hostName}
        isLocalMachine={props.scope.host?.isLocalMachine ?? false}
        isSandbox={props.sandbox !== null}
        service={props.service}
        serviceConfirms={serviceConfirms}
      />
      <HostOverviewCoreCard {...props} />
      <HostSettingsLinks {...props} />
      <HostOverviewDetails {...props} serviceConfirms={serviceConfirms} />
      {serviceConfirms.dialogs}
    </HostOverviewTabSections>
  );
}

export function HostOverviewUpdatesTab(
  props: HostOverviewUpdatesTabProps,
): ReactNode {
  const compact = useSettingsDensity() === "compact";
  return (
    <HostOverviewTabSections>
      <div
        data-testid="host-overview-updates-section"
        className="flex flex-col gap-4"
      >
        {props.answerCard === null ? null : (
          <HostOverviewAnswerCard {...props.answerCard} />
        )}
        {props.updateRow}
        {props.autoUpdate === null ? null : (
          <div
            className={cn(
              "rounded-lg border border-border/60 bg-card/40",
              compact ? "px-4 py-2.5" : "px-5 py-3.5",
            )}
          >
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
        {props.showPackageManagerHint ? (
          <LocalPackageManagerUpgradeHint />
        ) : null}
      </div>
    </HostOverviewTabSections>
  );
}

/** The pages that hold this host's own settings and its worktrees. */
function HostSettingsLinks(props: HostOverviewMainTabProps): ReactNode {
  const scopeKey = useHostSelectionKey();
  const phone = useIsMobileViewport();
  const openOverrides = (tab: "providers" | "variables") =>
    openHostSettings({
      scopeKey,
      hostName: props.hostName,
      hostId: props.hostId,
      section: tab === "providers" ? "providers" : "shell",
    });
  const compact = useSettingsDensity() === "compact";
  const { overrides, environmentName } = props;
  const own = new Set(overrides?.map((row) => row.harnessId));
  const providers = ORDERED_PROVIDERS.map((p) => p.providerId)
    .filter((providerId) => own.has(harnessIdOfProvider(providerId)))
    .map((providerId) => PROVIDER_DISPLAY_NAMES[providerId]);
  const from = overrides === null ? null : `From ${environmentName}`;

  return (
    <section className="flex min-w-0 flex-col">
      <div
        className={cn(
          "flex min-w-0 items-center justify-between gap-3 px-1",
          compact ? "mb-1" : "mb-1.5",
        )}
      >
        <h3 className="min-w-0 wrap-anywhere font-semibold text-ui-xs text-muted-foreground">
          Settings for {props.hostName}
        </h3>
        {props.onOpenOwnSettings === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="host-open-own-settings"
            onClick={props.onOpenOwnSettings}
          >
            Open this host’s settings
          </Button>
        )}
      </div>
      <div className="divide-y divide-border/40 overflow-clip rounded-lg border border-border/60 bg-card/40">
        {props.environmentId !== null && !props.isLocalSettingsHost ? (
          <>
            <HostOverviewLinkRow
              testId="host-settings-link-providers"
              icon={Blocks}
              label="Providers"
              onOpen={() => openOverrides("providers")}
            >
              {providers.length > 0 ? (
                <OwnSettingsLabel>
                  {phone ? "Own" : "Own settings"}: {providers.join(", ")}
                </OwnSettingsLabel>
              ) : (
                from
              )}
            </HostOverviewLinkRow>
            <HostOverviewLinkRow
              testId="host-settings-link-variables"
              icon={Terminal}
              label="Variables & shells"
              onOpen={() => openOverrides("variables")}
            >
              {own.has(null) ? (
                <OwnSettingsLabel>Own settings</OwnSettingsLabel>
              ) : (
                from
              )}
            </HostOverviewLinkRow>
          </>
        ) : null}
        <HostOverviewLinkRow
          testId="host-settings-link-worktrees"
          icon={GitBranch}
          label="Worktrees"
          onOpen={() => {
            carryViewedHostIntoSettingsScope(props.hostId);
            getSystemTabModalApi()?.openSettings({
              section: "worktrees",
              tab: null,
              hostId: null,
              draft: null,
              resetToGeneral: false,
            });
          }}
        >
          {null}
        </HostOverviewLinkRow>
      </div>
    </section>
  );
}

/** A whole row that opens another page or tab, with what it says of it. */
function HostOverviewLinkRow(props: {
  readonly testId: string;
  readonly icon: LucideIcon;
  readonly label: string;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const compact = useSettingsDensity() === "compact";
  const Icon = props.icon;
  return (
    <button
      type="button"
      data-testid={props.testId}
      onClick={props.onOpen}
      className={cn(
        "flex w-full min-w-0 items-center gap-3 text-left text-ui-sm hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        compact ? "px-4 py-2.5" : "px-5 py-3.5",
      )}
    >
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2 md:gap-x-4">
        <span className="font-medium">{props.label}</span>
        <span className="min-w-0 wrap-anywhere text-muted-foreground">
          {props.children}
        </span>
      </span>
      <ChevronRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
      />
    </button>
  );
}

function HostOverviewCoreCard(props: HostOverviewMainTabProps): ReactNode {
  const compact = useSettingsDensity() === "compact";
  const showFallbackRow =
    props.sandbox !== null ||
    (!props.usable && !props.connecting && props.hasPageContext);

  return (
    <div
      className="divide-y divide-border/40 overflow-clip rounded-lg border border-border/60 bg-card/40 empty:hidden"
      data-testid="host-overview-core-card"
    >
      <HostOverviewLinkRow
        testId="host-overview-running"
        icon={Activity}
        label={HOST_OVERVIEW.definitions.runningTab.label}
        onOpen={props.onOpenRunning}
      >
        {hostRunningLine(props.running)}
      </HostOverviewLinkRow>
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
          isLocalSettingsHost={props.isLocalSettingsHost}
          isTeamEnvironment={props.isTeamEnvironment}
          environmentName={props.environmentName}
          canEdit={props.canEdit}
          environmentId={props.environmentId}
        />
      ) : null}
      <HostStaysOnRow
        isLocalMachine={props.scope.host?.isLocalMachine ?? false}
        sandbox={props.sandbox}
      />
      <ProgramStatus sandbox={props.sandbox} />
      <SandboxCoreRows sandbox={props.sandbox} />
      {props.retryInventory === null ? null : (
        <div
          role="status"
          className={cn(
            "flex flex-wrap items-center gap-2 text-ui-sm",
            compact ? "px-4 py-2.5" : "px-5 py-3",
          )}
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
      {props.duplicateNameCount > 1 ? (
        <p
          className={cn(
            "text-ui-xs text-muted-foreground",
            compact ? "px-4 py-2" : "px-5 py-2.5",
          )}
        >{`${props.duplicateNameCount} hosts share this name`}</p>
      ) : null}
    </div>
  );
}

function ProgramStatus({
  sandbox,
}: {
  readonly sandbox: HostScopeSandbox | null;
}): ReactNode {
  if (
    sandbox?.state !== "suspended" ||
    sandbox.lifecycleFromRegistry ||
    sandbox.cachedListOnly ||
    sandbox.summary?.programState === undefined ||
    (sandbox.summary.programState === "saved" &&
      typeof sandbox.summary.programsUntil !== "number")
  )
    return null;
  return <SleepingPrograms sandbox={sandbox.summary} />;
}

function SleepingPrograms(props: {
  readonly sandbox: NonNullable<HostScopeSandbox["summary"]>;
}): ReactNode {
  const now = useSampledNow();
  const { programsUntil, programState, destroyAt } = props.sandbox;
  let status = "Files only";
  let detail = "Paused programs and unsaved work are lost.";
  if (
    programState === "saved" &&
    typeof destroyAt === "number" &&
    destroyAt === programsUntil &&
    destroyAt <= now
  ) {
    status = "Deletion due";
    detail = "Scheduled deletion also removes files.";
  } else if (programState === "pending") {
    status = "Saving programs…";
    detail = "If programs can’t resume, unsaved work is lost.";
  } else if (
    programState === "saved" &&
    typeof programsUntil === "number" &&
    programsUntil > now
  ) {
    status = `Programs kept until ${formatSandboxDate(programsUntil, true)}`;
    detail =
      programsUntil === destroyAt
        ? "Scheduled deletion also removes files."
        : "After that, only files are kept.";
  }
  return (
    <HostOverviewRow
      row={HOST_OVERVIEW.definitions.sleepingProgramsRow}
      icon={
        <MemoryStick
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
      }
    >
      <div className="flex flex-col gap-1 text-end">
        <span className="font-medium text-foreground">{status}</span>
        <span className="text-ui-xs">{detail}</span>
      </div>
    </HostOverviewRow>
  );
}

/** Cost, or that the sandbox's own record isn't here to say it. */
function SandboxCoreRows(props: {
  readonly sandbox: HostScopeSandbox | null;
}): ReactNode {
  const compact = useSettingsDensity() === "compact";
  const { sandbox } = props;
  if (sandbox === null) return null;
  if (sandbox.summary !== null) return <HostCostRow sandbox={sandbox} />;
  return (
    <div className={compact ? "px-4 py-2.5" : "px-5 py-4"}>
      <SandboxDetailsMissing state={sandbox.state} />
    </div>
  );
}

function environmentKind(
  isLocalSettingsHost: boolean,
  isTeamEnvironment: boolean,
): "local" | "personal" | "team" {
  if (isLocalSettingsHost) return "local";
  return isTeamEnvironment ? "team" : "personal";
}

function HostEnvironmentOfflineOrSandboxRow(props: {
  readonly hostId: string;
  readonly hostName: string;
  readonly isSandbox: boolean;
  readonly isLocalSettingsHost: boolean;
  readonly isTeamEnvironment: boolean;
  readonly environmentName: string;
  readonly canEdit: boolean;
  readonly environmentId: string | null;
}): ReactNode {
  const source = useTeamMoveSource(props.environmentId);
  const upgradeCardShown = useLocalUpgradeCardShown(props.hostId);
  const statusText = props.isLocalSettingsHost
    ? "Local"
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
          disabled={!props.canEdit && !source}
          data-testid="host-environment-move-to"
          onClick={() =>
            openMoveDialog({
              hostId: props.hostId,
              from: "team",
              ...(source ? { sourceEnvironmentId: source } : {}),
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

  const content = (
    <>
      <span className="min-w-0 wrap-anywhere">{statusText}</span>
      {control}
    </>
  );
  return (
    <div className="shrink-0" data-testid="host-settings-source">
      <HostOverviewRow
        row={HOST_OVERVIEW.definitions.settingsRow}
        icon={
          <EnvironmentKindIcon
            kind={environmentKind(
              props.isLocalSettingsHost,
              props.isTeamEnvironment,
            )}
          />
        }
      >
        {props.isLocalSettingsHost && !props.isSandbox ? (
          <ClaimPlacementRow hostId={props.hostId}>{content}</ClaimPlacementRow>
        ) : (
          content
        )}
      </HostOverviewRow>
    </div>
  );
}
