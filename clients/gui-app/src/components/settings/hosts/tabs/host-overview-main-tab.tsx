import type { ComponentProps, ReactNode } from "react";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { providerIdOfHarness } from "@traycer/protocol/host/environment/item-identity";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  ChevronRight,
  Cloud,
  Laptop,
  Network,
  Pencil,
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
  formatOverrideSummaryBreadcrumb,
  sortHostOverrideSummaryEntries,
} from "@/components/settings/hosts/hosts-page-model";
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
import {
  HostOverviewTabSections,
  HostOverrideCountBadge,
} from "@/components/settings/panels/host-overview-tabs";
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
import type { HostOverrideSummaryEntry } from "@/hooks/environment/use-host-overrides-summary-query";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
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

interface NameRow {
  readonly shortId: string | null;
  readonly count: number;
  readonly onRename: (() => void) | null;
}

export interface HostOverviewMainTabProps {
  readonly nameRow: NameRow | null;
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
  readonly overrideEntries: readonly HostOverrideSummaryEntry[];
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
        nameRow={props.nameRow}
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

      <HostOverviewUpdatesGroup
        answerCard={props.answerCard}
        updateRow={props.updateRow}
        autoUpdate={props.autoUpdate}
        versions={props.versions}
        inFlight={props.inFlight}
        versionFallback={props.versionFallback}
      />

      <HostOverviewDiffersSection
        isLocalSettingsHost={props.isLocalSettingsHost}
        environmentName={props.environmentName}
        overrideEntries={props.overrideEntries}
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

function HostOverviewCoreCard(props: {
  readonly nameRow: NameRow | null;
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
      <div className="py-2">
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

      {props.nameRow === null ? null : (
        <div
          data-testid="host-overview-name-row"
          className="flex min-w-0 items-center gap-3 py-3 text-ui-sm"
        >
          <Pencil
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium text-foreground">Name</span>
            <span className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
              <span className="truncate">{props.hostName}</span>
              <span className="shrink-0 font-mono">
                {props.nameRow.shortId}
              </span>
            </span>
            {props.nameRow.count > 1 ? (
              <span className="text-ui-xs text-muted-foreground">{`${props.nameRow.count} hosts share this name`}</span>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={props.nameRow.onRename === null}
            onClick={props.nameRow.onRename ?? undefined}
          >
            Rename…
          </Button>
        </div>
      )}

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

function HostOverviewDiffersSection(props: {
  readonly isLocalSettingsHost: boolean;
  readonly environmentName: string;
  readonly overrideEntries: readonly HostOverrideSummaryEntry[];
}): ReactNode {
  const selectTab = useHostsPageStore((s) => s.selectTab);
  const selectProvider = useHostsPageStore((s) => s.selectProvider);
  if (props.isLocalSettingsHost) return null;
  const sortedDiffs = sortHostOverrideSummaryEntries(props.overrideEntries);
  if (sortedDiffs.length === 0) return null;

  const handleNavigateToDiff = (entry: HostOverrideSummaryEntry): void => {
    if (
      entry.tab === "providers" &&
      entry.harnessId !== null &&
      entry.segment !== null
    ) {
      const providerId =
        providerIdOfHarness(entry.harnessId) ?? entry.harnessId;
      const focusKey =
        entry.kind === "cli_path" || entry.kind === "provider_options"
          ? entry.kind
          : entry.key;
      selectProvider(providerId, entry.segment);
      useHostsPageStore.setState({ tab: "providers", focusKey });
      return;
    }
    selectTab(entry.tab);
    useHostsPageStore.setState({
      focusKey: entry.kind === "shell" ? "control:shell" : entry.key,
    });
  };

  return (
    <section
      aria-label={`Differs from ${props.environmentName}`}
      data-testid="host-overview-differs-section"
      className="flex flex-col gap-2"
    >
      <div className="flex items-center gap-2 px-0.5">
        <h3 className="text-ui-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {`Differs from ${props.environmentName}`}
        </h3>
        <HostOverrideCountBadge
          count={sortedDiffs.length}
          testId="host-overview-differs-count"
        />
      </div>
      <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60 bg-card/40">
        {sortedDiffs.map((entry) => (
          <button
            key={`${entry.kind}:${entry.key}:${entry.harnessId ?? ""}`}
            type="button"
            data-testid={`host-overview-diff-row-${entry.kind}-${entry.key}`}
            onClick={() => handleNavigateToDiff(entry)}
            className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left text-ui-sm transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="min-w-0 truncate font-medium text-foreground">
                {entry.label}
              </span>
              <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
                {formatOverrideSummaryBreadcrumb(entry)}
              </span>
            </div>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
          </button>
        ))}
      </div>
    </section>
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
