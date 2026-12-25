import type { ComponentProps, ReactNode } from "react";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import {
  Cloud,
  Laptop,
  ArrowUpRight,
  Blocks,
  GitBranch,
  Terminal,
  Users,
  type LucideIcon,
} from "lucide-react";
import { SandboxActivityGroup } from "@/components/hosts/sandbox-activity";
import {
  SandboxCostsPanel,
  SandboxInstallationGroup,
  SandboxSecretsPanel,
} from "@/components/hosts/sandbox-card";
import { HostSessionsPreview } from "@/components/hosts/sandbox-reported-sessions";
import { HostDangerZone } from "@/components/settings/host-scope/host-danger-zone";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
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
import { namedHostSessions } from "@/lib/host/named-host-sessions";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";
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
  readonly sandbox: HostScopeSandbox | null;
  /** What the host reports as open on it; `null` when it does not say. */
  readonly sessions: HostStatusSessions | null;
  readonly inventoryBinding: EnvironmentHostBinding | null;
  readonly about: HostOverviewAboutSource | null;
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
  const summary = props.sandbox?.summary ?? null;
  return (
    <HostOverviewTabSections>
      {props.isLocalSettingsHost && props.sandbox === null ? (
        <LocalUpgradeCard hostId={props.hostId} hostName={props.hostName} />
      ) : null}

      {props.sandbox === null ? null : (
        <HostOverviewSandboxFacts sandbox={props.sandbox} />
      )}
      {props.sessions === null ? null : (
        <HostOverviewRunningGroup
          hostId={props.hostId}
          sessions={props.sessions}
        />
      )}
      {summary === null ? null : <SandboxActivityGroup summary={summary} />}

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

      <HostSettingsLinks
        hostId={props.hostId}
        hostName={props.hostName}
        hasOverrides={
          props.environmentId !== null && !props.isLocalSettingsHost
        }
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
      />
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
function HostSettingsLinks(props: {
  readonly hostId: string;
  readonly hostName: string;
  /** The host can differ from an environment's Providers and Variables. */
  readonly hasOverrides: boolean;
}): ReactNode {
  const openOverrides = (tab: "providers" | "variables"): void => {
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
  const compact = useSettingsDensity() === "compact";
  return (
    <section className="flex min-w-0 flex-col">
      <h3
        className={cn(
          "wrap-anywhere px-1 font-semibold text-ui-xs text-muted-foreground",
          compact ? "mb-1" : "mb-1.5",
        )}
      >
        Settings for {props.hostName}
      </h3>
      <div className="divide-y divide-border/40 overflow-clip rounded-lg border border-border/60 bg-card/40">
        {props.hasOverrides ? (
          <>
            <HostSettingsLink
              id="providers"
              icon={Blocks}
              label="Providers"
              detail="CLI paths and overrides"
              hostName={props.hostName}
              onOpen={() => openOverrides("providers")}
            />
            <HostSettingsLink
              id="variables"
              icon={Terminal}
              label="Variables & shells"
              detail="Variables and shell overrides"
              hostName={props.hostName}
              onOpen={() => openOverrides("variables")}
            />
          </>
        ) : null}
        <HostSettingsLink
          id="worktrees"
          icon={GitBranch}
          label="Worktrees"
          detail="Worktrees Traycer created"
          hostName={props.hostName}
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
        />
      </div>
    </section>
  );
}

function HostSettingsLink(props: {
  readonly id: string;
  readonly icon: LucideIcon;
  readonly label: string;
  readonly detail: string;
  readonly hostName: string;
  readonly onOpen: () => void;
}): ReactNode {
  const compact = useSettingsDensity() === "compact";
  const Icon = props.icon;
  return (
    <button
      type="button"
      data-testid={`host-settings-link-${props.id}`}
      onClick={props.onOpen}
      className={cn(
        "flex w-full min-w-0 items-center gap-3 text-left text-ui-sm hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        compact ? "px-4 py-2.5" : "px-5 py-3.5",
      )}
    >
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 wrap-anywhere">
        {props.label}
        <span className="block text-ui-xs text-muted-foreground">
          {props.detail}
        </span>
      </span>
      <span className="flex max-w-1/2 min-w-0 items-center gap-1 text-ui-xs font-medium text-primary">
        <span className="truncate">Manage for {props.hostName}</span>
        <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
      </span>
    </button>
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
  const compact = useSettingsDensity() === "compact";
  const showFallbackRow =
    props.sandbox !== null ||
    (!props.usable && !props.connecting && props.hasPageContext);

  return (
    <div
      className="divide-y divide-border/40 overflow-clip rounded-lg border border-border/60 bg-card/40 empty:hidden"
      data-testid="host-overview-core-card"
    >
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
        />
      ) : null}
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

/** The sessions open on the host that the viewer may see by name. */
function HostOverviewRunningGroup(props: {
  readonly hostId: string;
  readonly sessions: HostStatusSessions;
}): ReactNode {
  const count = namedHostSessions(props.sessions).length;
  if (count === 0) return null;
  return (
    <SettingsGroup
      group={HOST_OVERVIEW.definitions.runningSessions}
      showTitle
      titleStatus={<span className="tabular-nums">{count}</span>}
      tone="default"
      dataTestId="host-overview-running"
      fill={false}
    >
      <div className="flex min-w-0 flex-col gap-2 px-5 py-4">
        <HostSessionsPreview
          hostId={props.hostId}
          sessions={props.sessions}
          itemRef={null}
          unnamed={false}
        >
          {({ list, showAll }) => (
            <>
              {list}
              {showAll}
            </>
          )}
        </HostSessionsPreview>
      </div>
    </SettingsGroup>
  );
}

function HostOverviewSandboxFacts(props: {
  readonly sandbox: HostScopeSandbox;
}): ReactNode {
  return (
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
        <SandboxCostsPanel sandbox={props.sandbox} />
        <SandboxSecretsPanel
          hostState={props.hostHealthState}
          sandbox={props.sandbox}
        />
      </>
    );
  }
  return props.inventoryBinding === null ? null : (
    <HostOverviewComputerInventory binding={props.inventoryBinding} />
  );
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

function HostEnvironmentOfflineOrSandboxRow(props: {
  readonly hostId: string;
  readonly hostName: string;
  readonly isSandbox: boolean;
  readonly isLocalSettingsHost: boolean;
  readonly isTeamEnvironment: boolean;
  readonly environmentName: string;
  readonly canEdit: boolean;
}): ReactNode {
  const upgradeCardShown = useLocalUpgradeCardShown(props.hostId);
  const icon = renderEnvironmentIcon(
    props.isLocalSettingsHost,
    props.isTeamEnvironment,
  );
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

  return (
    <div className="shrink-0" data-testid="host-settings-source">
      <SettingsRow
        row={HOST_OVERVIEW.definitions.settingsRow}
        status={
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {icon}
            <span>{statusText}</span>
          </div>
        }
        control={control}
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
