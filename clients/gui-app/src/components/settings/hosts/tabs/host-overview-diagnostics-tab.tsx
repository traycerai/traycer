/**
 * Docs: see ../../SETTINGS.md (Hosts ▸ Diagnostics).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { SandboxActivityGroup } from "@/components/hosts/sandbox-activity";
import {
  SandboxDiagnosticsFacts,
  SandboxSecretsPanel,
} from "@/components/hosts/sandbox-card";
import { openEnvironmentPage } from "@/components/settings/environment/open-environment-page";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { HostDiagnosticsTab } from "@/components/settings/panels/diagnostics-settings-panel";
import { SecretsMissingOnComputer } from "@/components/settings/panels/host-overview-secrets-tab";
import { HostOverviewTabSections } from "@/components/settings/panels/host-overview-tabs";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { Button } from "@/components/ui/button";
import { secretsNotOnComputerLine } from "@/lib/sandboxes/secrets-page-copy";
import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

/** Secrets, a sandbox's own record, then the logs every host has. */
export function HostOverviewDiagnosticsTab(props: {
  readonly scope: HostScope;
  readonly hostName: string;
  readonly hostHealthState: HostHealthState;
  readonly environmentName: string;
  readonly sandbox: HostScopeSandbox | null;
  /** The computer's confirmed environment, whose secrets it should hold. */
  readonly binding: EnvironmentHostBinding | null;
}): ReactNode {
  const { binding, sandbox } = props;
  return (
    <HostOverviewTabSections>
      {sandbox === null && binding !== null ? (
        <ComputerSecretsGroup
          hostName={props.hostName}
          environmentName={props.environmentName}
          binding={binding}
        />
      ) : null}
      {sandbox === null ? null : (
        <SandboxRecord
          sandbox={sandbox}
          hostHealthState={props.hostHealthState}
        />
      )}
      <HostDiagnosticsTab scope={props.scope} />
    </HostOverviewTabSections>
  );
}

function SandboxRecord(props: {
  readonly sandbox: HostScopeSandbox;
  readonly hostHealthState: HostHealthState;
}): ReactNode {
  const { sandbox } = props;
  const compact = useSettingsDensity() === "compact";
  return (
    <>
      {/* Without a summary the facts below say so once. */}
      {sandbox.summary === null ? null : (
        <SandboxSecretsPanel
          hostState={props.hostHealthState}
          sandbox={sandbox}
        />
      )}
      <SettingsGroup
        group={HOST_OVERVIEW.definitions.sandboxFacts}
        showTitle
        tone="default"
        dataTestId="host-overview-sandbox-facts"
        fill={false}
      >
        <div className={compact ? "px-4 py-3" : "px-5 py-4"}>
          <SandboxDiagnosticsFacts sandbox={sandbox} />
        </div>
      </SettingsGroup>
      {sandbox.summary === null ? null : (
        <SandboxActivityGroup summary={sandbox.summary} />
      )}
    </>
  );
}

/** The environment's secrets this computer lacks; nothing while it has them. */
function ComputerSecretsGroup(props: {
  readonly hostName: string;
  readonly environmentName: string;
  readonly binding: EnvironmentHostBinding;
}): ReactNode {
  const compact = useSettingsDensity() === "compact";
  const { environmentId, ownerKind } = props.binding.environment;
  return (
    <SecretsMissingOnComputer binding={props.binding}>
      {(missing) =>
        missing.length === 0 ? null : (
          <SettingsGroup
            group={HOST_OVERVIEW.definitions.secretsTab}
            showTitle
            tone="default"
            dataTestId="host-overview-missing-secrets"
            fill={false}
          >
            <div
              className={cn(
                "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-ui-sm",
                compact ? "px-4 py-2.5" : "px-5 py-3",
              )}
            >
              <span className="min-w-1/2 flex-1 wrap-anywhere">
                {missingSecretsTitle(
                  missing.length,
                  props.environmentName,
                  props.hostName,
                )}
                <span className="block text-ui-xs text-muted-foreground">
                  {secretsNotOnComputerLine(missing)}
                </span>
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  openEnvironmentPage({
                    configurationId:
                      ownerKind === "user"
                        ? PERSONAL_CONFIGURATION_ID
                        : environmentId,
                    pageId: "secrets",
                  })
                }
              >
                View secrets
              </Button>
            </div>
          </SettingsGroup>
        )
      }
    </SecretsMissingOnComputer>
  );
}

function missingSecretsTitle(
  count: number,
  environmentName: string,
  hostName: string,
): string {
  return count === 1
    ? `1 secret from ${environmentName} isn't on ${hostName}`
    : `${count} secrets from ${environmentName} aren't on ${hostName}`;
}
