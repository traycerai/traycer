/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { EnvironmentHostRecordV12 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { SandboxSecretsPanel } from "@/components/hosts/sandbox-card";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { HostOverviewTabSections } from "@/components/settings/panels/host-overview-tabs";
import { isListedSecret } from "@/components/settings/secrets/listed-secrets";
import { Button } from "@/components/ui/button";
import { useInventoryAnswer } from "@/components/settings/panels/use-overview-inventory";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useSecretsRead } from "@/hooks/environment/use-environment-secrets-calls";

export function HostOverviewSecretsTab(
  props:
    | {
        readonly hostState: HostHealthState;
        readonly sandbox: HostScopeSandbox;
      }
    | { readonly binding: EnvironmentHostBinding },
): ReactNode {
  return (
    <HostOverviewTabSections>
      {"sandbox" in props ? (
        <SandboxSecretsPanel
          hostState={props.hostState}
          sandbox={props.sandbox}
        />
      ) : (
        <EnvironmentInventory
          key={JSON.stringify([
            props.binding.hostId,
            props.binding.environment.environmentId,
            props.binding.environment.ownerId,
            "sharingGeneration" in props.binding
              ? props.binding.sharingGeneration
              : null,
          ])}
          binding={props.binding}
        />
      )}
    </HostOverviewTabSections>
  );
}

/**
 * The viewer's host list excludes revoked hosts and supplies this binding's
 * reported variable names. Never read shell settings or variable values.
 */
function EnvironmentInventory({
  binding,
}: {
  readonly binding: EnvironmentHostBinding;
}): ReactNode {
  const { environmentId, ownerKind } = binding.environment;
  const hosts = useConfigurationHostListQuery({
    environmentId,
    enabled: true,
    poll: true,
  });
  const viewer = useCloudChatViewerId();
  const membership = useInventoryAnswer(
    environmentCloudQuery(
      "environment.host.list",
      { environmentId },
      viewer,
      [],
    ).queryKey,
    hosts,
    binding.hostId,
  );
  const host = membership?.hosts.find((row) => row.hostId === binding.hostId);
  const listed =
    host?.kind === "personal" &&
    !(ownerKind === "user" && host.hasLocalRow === true);
  if (!listed)
    return <InventoryWait query={hosts} unavailable={membership !== null} />;
  return (
    <InventoryNames environmentId={environmentId} viewer={viewer} host={host} />
  );
}

// Losing membership must remove the observer so a queued retry cannot run
// against an unconfirmed computer.
function InventoryNames({
  environmentId,
  viewer,
  host,
}: {
  readonly environmentId: string;
  readonly viewer: string;
  readonly host: EnvironmentHostRecordV12;
}): ReactNode {
  const secrets = useSecretsRead({
    method: "environment.secrets.list",
    params: { environmentId },
    enabled: true,
    poll: true,
  });
  const names = useInventoryAnswer(
    environmentCloudQuery(
      "environment.secrets.list",
      { environmentId },
      viewer,
      [],
    ).queryKey,
    secrets,
    host.hostId,
  );
  if (names === null)
    return <InventoryWait query={secrets} unavailable={false} />;

  const removed = new Set(names.removed.map((entry) => entry.id));
  const live = names.secrets.filter(
    (secret) =>
      isListedSecret(secret) &&
      !secret.revoked &&
      !removed.has(secret.secretId),
  );
  const variables = host.applied
    .filter(
      (item) =>
        item.state === "applied" && item.itemKey.startsWith("variable:"),
    )
    .map((item) => item.itemKey.slice("variable:".length));
  return (
    <div className="flex min-w-0 flex-col gap-4 text-ui-sm wrap-anywhere">
      <section className="flex flex-col gap-2" aria-label="Environment secrets">
        <h3 className="font-medium">Environment secrets</h3>
        <p className="text-muted-foreground">
          Viewing these names doesn’t grant this host access.
        </p>
        {live.length === 0 ? (
          <p className="text-muted-foreground">
            No secrets in this environment.
          </p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {live.map((secret) => (
              <li key={secret.secretId} className="flex flex-col gap-1 p-3">
                <span className="font-mono">{secret.name}</span>
                {secret.variables.length > 0 ? (
                  <span className="text-ui-xs text-muted-foreground">
                    {secret.variables.length === 1 ? "Variable" : "Variables"} ·{" "}
                    {secret.variables.join(", ")}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="flex flex-col gap-2" aria-label="Applied variables">
        <h3 className="font-medium">Applied variables</h3>
        {variables.length === 0 ? (
          <p className="text-muted-foreground">
            This host hasn't reported any applied variables.
          </p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {variables.map((name) => (
              <li key={name} className="p-3 font-mono">
                {name}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function InventoryWait({
  query,
  unavailable,
}: {
  readonly query: Pick<UseQueryResult, "isEnabled" | "isError" | "refetch">;
  readonly unavailable: boolean;
}): ReactNode {
  const read = useBoundedRead({
    isPending: !unavailable && query.isEnabled,
    isError: query.isError,
    refetch: query.refetch,
  });
  if (!query.isEnabled || unavailable) {
    return (
      <p role="status" className="text-ui-sm text-muted-foreground">
        Environment details are unavailable for this host.
      </p>
    );
  }
  if (read.failed) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 text-ui-sm"
      >
        Couldn't load environment secrets and variables.
        <Button type="button" variant="outline" size="sm" onClick={read.retry}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <p role="status" className="text-ui-sm text-muted-foreground">
      Loading environment secrets and variables…
    </p>
  );
}
