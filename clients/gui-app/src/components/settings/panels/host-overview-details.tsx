/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import { CopyTextButton } from "@/components/copy-text-button";
import { SandboxAdded, SandboxSize } from "@/components/hosts/sandbox-card";
import { HostScopeConnecting } from "@/components/settings/host-scope/host-scope-gate";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import {
  abbreviateIdentifier,
  hostAddedDay,
} from "@/components/settings/panels/host-overview-installation-model";
import {
  describeOverviewDegrade,
  type OverviewDegradeReason,
} from "@/components/settings/panels/host-overview-model";
import {
  OsServiceActions,
  OsServiceState,
  type OsServiceSectionProps,
} from "@/components/settings/panels/host-overview-os-service-section";
import {
  osServiceNeedsRegistering,
  type OsServiceConfirms,
} from "@/components/settings/panels/use-os-service-confirms";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import {
  describeVerification,
  isSignatureVerified,
  type InstallationDetailsRecord,
} from "@/components/settings/panels/host-settings-installation-details";
import { formatInstallDate } from "@/components/settings/panels/host-settings-panel-model";
import { SettingsGroup } from "@/components/settings/settings-group";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

export interface HostOverviewDetailsProps {
  readonly hostId: string;
  readonly hostName: string;
  /** When the account got this host, or `null` when it has no record of it. */
  readonly createdAt: string | null;
  /** The sandbox's own facts, or `null` for a computer. */
  readonly sandbox: HostScopeSandbox | null;
  readonly usable: boolean;
  /** The host is connecting or restarting: an answer is coming. */
  readonly connecting: boolean;
  /** `host.getInstallationInfo` support, or why it is missing. */
  readonly installInfoDegrade: OverviewDegradeReason | null;
  readonly record: InstallationDetailsRecord | null;
  readonly recordLoading: boolean;
  /** The record read itself failed. That is not the same as no record. */
  readonly recordReadFailed: boolean;
  /** `null` while the host cannot be reached. */
  readonly service: OsServiceSectionProps | null;
  readonly serviceConfirms: OsServiceConfirms;
}

/**
 * Overview ▸ Host details: one list of what the account knows and what the
 * host says of its own install and background service. The header already has
 * the state, the platform and the version, so they are not repeated.
 */
export function HostOverviewDetails(
  props: HostOverviewDetailsProps,
): ReactNode {
  const compact = useSettingsDensity() === "compact";
  const added = props.createdAt === null ? null : hostAddedDay(props.createdAt);
  const summary = props.sandbox?.summary ?? null;
  const inset = compact ? "px-4 py-3" : "px-5 py-4";
  return (
    <SettingsGroup
      group={HOST_OVERVIEW.definitions.installationTab}
      showTitle
      tone="default"
      dataTestId="host-overview-details"
      fill={false}
    >
      <div className="@container">
        <dl
          className={cn(
            "grid grid-cols-1 gap-x-4 text-ui-sm @sm:grid-cols-[minmax(8rem,auto)_minmax(0,1fr)]",
            compact ? "gap-y-1.5" : "gap-y-2",
            inset,
          )}
        >
          <Detail label="Host ID" testId="host-overview-about-host-id">
            <Identifier value={props.hostId} copyLabel="Copy host ID" />
          </Detail>
          {added === null && summary === null ? null : (
            <Detail label="Added" testId="host-overview-about-added">
              {summary === null ? (
                added
              ) : (
                <SandboxAdded summary={summary} day={added} />
              )}
            </Detail>
          )}
          {summary === null ? null : (
            <Detail label="Size" testId="host-overview-size">
              <SandboxSize
                summary={summary}
                teamOwned={props.sandbox?.teamOwned ?? false}
              />
            </Detail>
          )}
          {props.usable && !props.connecting ? (
            <>
              <InstallDetails {...props} />
              {props.service === null ? null : (
                <ServiceDetail
                  service={props.service}
                  confirms={props.serviceConfirms}
                />
              )}
            </>
          ) : null}
        </dl>
      </div>
      {props.connecting ? (
        <div className={cn("border-t border-border/40", inset)}>
          <HostScopeConnecting hostName={props.hostName} />
        </div>
      ) : null}
    </SettingsGroup>
  );
}

function InstallDetails(props: HostOverviewDetailsProps): ReactNode {
  const { record } = props;
  if (record === null || props.installInfoDegrade !== null) {
    return (
      <Detail label="Installed" testId="host-overview-installation-missing">
        <span className="text-muted-foreground">
          {missingRecordWords(props)}
        </span>
      </Detail>
    );
  }
  const showBuild =
    record.runtimeVersion !== null && record.runtimeVersion !== record.version;
  const { archiveSha256 } = record;
  return (
    <>
      <Detail label="Installed" testId="settings-host-installed">
        {`${formatInstallDate(record.installedAt)}, ${installSourceWords(record.source)}`}
      </Detail>
      {showBuild ? (
        <Detail label="Build" testId="settings-host-install-build">
          <span className="font-mono text-code-xs">{record.version}</span>
        </Detail>
      ) : null}
      <Detail label="Verified" testId="settings-host-verification">
        {isSignatureVerified(record) && record.signatureVerifiedAt !== null ? (
          formatInstallDate(record.signatureVerifiedAt)
        ) : (
          <span className="text-warning-foreground">
            {describeVerification(record)}
          </span>
        )}
      </Detail>
      {archiveSha256 === null || archiveSha256.length === 0 ? null : (
        <Detail label="SHA-256" testId="settings-host-install-sha256">
          <Identifier value={archiveSha256} copyLabel="Copy SHA-256" />
        </Detail>
      )}
    </>
  );
}

/** A failed read, a missing method and a host with no record each say so. */
function missingRecordWords(props: HostOverviewDetailsProps): string {
  if (props.installInfoDegrade !== null)
    return describeOverviewDegrade(props.installInfoDegrade, props.hostName);
  if (props.recordReadFailed) return "Couldn't be read";
  return props.recordLoading
    ? "Reading…"
    : "From a checkout or an unpacked tree, so there is no install record";
}

function installSourceWords(
  source: InstallationDetailsRecord["source"],
): string {
  if (source.kind === "registry") return "from the registry";
  return source.value.length > 0 ? `from ${source.value}` : "from a local file";
}

function ServiceDetail(props: {
  readonly service: OsServiceSectionProps;
  readonly confirms: OsServiceConfirms;
}): ReactNode {
  const { service } = props;
  return (
    <Detail label="Background service" testId="host-overview-service">
      {service.degrade === null ? (
        <div className="flex min-w-0 flex-col items-start gap-1">
          <OsServiceState section={service} />
          {/* Needs attention has Register then, and there is nothing to
              deregister. */}
          {osServiceNeedsRegistering(service) ? null : (
            <OsServiceActions section={service} confirms={props.confirms} />
          )}
        </div>
      ) : (
        <span className="text-muted-foreground">
          {describeOverviewDegrade(service.degrade, service.hostName)}
        </span>
      )}
    </Detail>
  );
}

function Detail(props: {
  readonly label: string;
  readonly testId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    // On a narrow pane the value goes under its label, so each pair needs a gap
    // of its own rather than the list's.
    <div className="min-w-0 @sm:col-span-full @sm:grid @sm:grid-cols-subgrid @sm:items-baseline">
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 wrap-anywhere" data-testid={props.testId}>
        {props.children}
      </dd>
    </div>
  );
}

/** Head and tail of a long value; the button copies all of it. */
function Identifier(props: {
  readonly value: string;
  readonly copyLabel: string;
}): ReactNode {
  return (
    // Around the button too, whose focus shows the whole value to a keyboard.
    <TooltipWrapper
      label={props.value}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      <span className="inline-flex max-w-full items-center gap-1">
        <span className="font-mono text-code-xs">
          {abbreviateIdentifier(props.value)}
        </span>
        <CopyTextButton
          value={props.value}
          label={null}
          ariaLabel={props.copyLabel}
          disabled={false}
        />
      </span>
    </TooltipWrapper>
  );
}
