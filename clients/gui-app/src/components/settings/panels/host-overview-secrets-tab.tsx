/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  readHostVariables,
  type HostVariables,
} from "@traycer-clients/shared/environment/configuration-hosts";
import type { ListedSecret } from "@traycer-clients/shared/environment/configuration-secrets";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { SandboxSecretsPanel } from "@/components/hosts/sandbox-card";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { HostOverviewTabSections } from "@/components/settings/panels/host-overview-tabs";
import { isListedSecret } from "@/components/settings/secrets/listed-secrets";
import { Button } from "@/components/ui/button";
import { useInventoryAnswer } from "@/components/settings/panels/use-overview-inventory";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  environmentCloudQuery,
  useEnvironmentCloudRead,
  useEnvironmentCloudOwnRead,
} from "@/hooks/environment/use-environment-cloud";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useEnvironmentSecretsReachComputers } from "@/hooks/environment/team/use-environment-secret-access";
import {
  secretNotOnComputerLine,
  secretSandboxesOnlyLine,
} from "@/lib/sandboxes/secrets-page-copy";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";

export function HostOverviewComputerInventory(props: {
  readonly binding: EnvironmentHostBinding;
}): ReactNode {
  return (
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
  );
}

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
        <HostOverviewComputerInventory binding={props.binding} />
      )}
    </HostOverviewTabSections>
  );
}

/**
 * The selected computer must still be listed to supply its
 * reported variable names. Never read shell settings or variable values.
 */
function EnvironmentInventory({
  binding,
}: {
  readonly binding: EnvironmentHostBinding;
}): ReactNode {
  const { environmentId, ownerKind } = binding.environment;
  const cacheKeyIdentity = ["variables", binding.hostId];
  const hosts = useEnvironmentCloudOwnRead({
    method: "environment.host.list",
    params: { environmentId },
    cacheKeyIdentity,
    read: (cloud) => readHostVariables(cloud, environmentId, binding.hostId),
    enabled: true,
    poll: true,
  });
  const viewer = useCloudChatViewerId();
  const membership = useInventoryAnswer(
    environmentCloudQuery(
      "environment.host.list",
      { environmentId },
      viewer,
      cacheKeyIdentity,
    ).queryKey,
    hosts,
    binding.hostId,
  );
  const host = membership?.data;
  const listed =
    host?.kind === "personal" &&
    !(ownerKind === "user" && host.hasLocalRow === true);
  if (!listed || membership === null)
    return <InventoryWait query={hosts} unavailable={membership !== null} />;
  return (
    <InventoryNames
      key={membership.version}
      current={membership.isCurrent}
      environmentId={environmentId}
      viewer={viewer}
      host={host}
    />
  );
}

// Losing membership must remove the observer so a queued retry cannot run
// against an unconfirmed computer.
function InventoryNames({
  current,
  environmentId,
  viewer,
  host,
}: {
  readonly environmentId: string;
  readonly current: () => boolean;
  readonly viewer: string;
  readonly host: HostVariables;
}): ReactNode {
  const client = useQueryClient();
  const read = useEnvironmentCloudRead();
  const reach = useEnvironmentSecretsReachComputers(environmentId);
  // Until the server gives secrets to computers, nothing here speaks of it.
  const report = reach ? tellingReport(host.computerSecrets) : null;
  const method = "environment.secrets.list";
  // A shared revision change invalidates both lists before the next render.
  // Keep this gate local to Overview, including refetches and queued retries.
  const scope = environmentCloudQuery(method, { environmentId }, viewer, [
    "overview",
    host.hostId,
  ]);
  const secrets = useQuery(
    queryOptions({
      ...getConditionPollEpisodeCoordinator(client).pollOptionsFor(
        method,
        true,
      ),
      ...scope,
      enabled: current,
      queryFn: (query) =>
        current()
          ? read(method, { environmentId }, query)
          : Promise.resolve(null),
    }),
  );
  const names =
    useInventoryAnswer(scope.queryKey, secrets, host.hostId)?.data ?? null;
  if (names === null)
    return <InventoryWait query={secrets} unavailable={false} />;

  const removed = new Set(names.removed.map((entry) => entry.id));
  const live = names.secrets.filter(
    (secret) =>
      isListedSecret(secret) &&
      !secret.revoked &&
      !removed.has(secret.secretId),
  );
  const variables = host.variableNames;
  return (
    <div className="flex min-w-0 flex-col gap-4 text-ui-sm wrap-anywhere">
      <section className="flex flex-col gap-2" aria-label="Secret names">
        <h3 className="font-medium">Secret names</h3>
        {report === null ? (
          <p className="text-muted-foreground">
            Viewing these names doesn’t grant this host access.
          </p>
        ) : null}
        {live.length === 0 ? (
          <p className="text-muted-foreground">No secrets listed.</p>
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
                {report === null ? null : (
                  <NotOnComputerLine secret={secret} report={report} />
                )}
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

/** A computer that holds no secrets and names none it lacks tells nothing of them. */
function tellingReport(
  report: HostVariables["computerSecrets"],
): HostVariables["computerSecrets"] {
  return report?.set === null && report.missing.length === 0 ? null : report;
}

/** Why this computer doesn't have a secret; nothing for one it has. */
function NotOnComputerLine(props: {
  readonly secret: ListedSecret;
  readonly report: NonNullable<HostVariables["computerSecrets"]>;
}): ReactNode {
  const { secretId, computerRelease } = props.secret;
  const lacked = props.report.missing.find(
    (missing) => missing.secretId === secretId,
  );
  let line: string | null = null;
  if (lacked !== undefined) line = secretNotOnComputerLine(lacked.code);
  else if (computerRelease !== undefined) {
    line = secretSandboxesOnlyLine(computerRelease);
  }
  return line === null ? null : (
    <span
      className="text-ui-xs text-muted-foreground"
      data-testid="secret-not-on-computer"
    >
      {line}
    </span>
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
        Secrets and variables are unavailable for this computer.
      </p>
    );
  }
  if (read.failed) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 text-ui-sm"
      >
        Couldn't load secrets and variables.
        <Button type="button" variant="outline" size="sm" onClick={read.retry}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <p role="status" className="text-ui-sm text-muted-foreground">
      Loading secrets and variables…
    </p>
  );
}
