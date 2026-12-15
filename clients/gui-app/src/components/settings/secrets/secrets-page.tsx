import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { memo, useCallback, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { AddSecretDialog } from "@/components/settings/secrets/add-secret-dialog";
import { RemovedSecretRow } from "@/components/settings/secrets/removed-secret-row";
import { SecretRow } from "@/components/settings/secrets/secret-row";
import { EnvironmentSecretsPage } from "@/components/settings/secrets/secrets-page-environment";
import {
  useEnvironmentSecretsForm,
  useEnvironmentSecretsWriter,
} from "@/hooks/environment/team/use-environment-secret-access";
import { isListedSecret } from "@/components/settings/secrets/listed-secrets";
import { Button } from "@/components/ui/button";
import { useEnvironmentSecretsQuery } from "@/hooks/environment/team/use-secrets-query";
import { useSecretsEnvironment } from "@/hooks/environment/use-environment-secrets-calls";
import {
  useCanEditConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { TeamSecretNames } from "@/components/settings/environment/team-secret-names";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  useBoundedRead,
  type BoundedRead,
} from "@/hooks/environment/team/use-bounded-read";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import {
  PERSONAL_SECRETS_READ_FAILED,
  SECRETS_ADD_LABEL,
} from "@/lib/sandboxes/secrets-page-copy";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

type SecretsList = ResponseOfMethod<
  HostRpcRegistry,
  "environment.secrets.list"
>;

/**
 * The list's rows: the live secrets, `null` until read, and the removed ones
 * not yet destroyed, which keep a row until they are. A removed secret is
 * never shown a second time among the live ones.
 */
function secretRows(list: SecretsList | undefined): {
  readonly secrets: SecretsList["secrets"] | null;
  readonly removing: SecretsList["removed"];
} {
  if (list === undefined) return { secrets: null, removing: [] };
  return {
    secrets: list.secrets.filter(
      (secret) =>
        isListedSecret(secret) &&
        !list.removed.some((entry) => entry.id === secret.secretId),
    ),
    removing: list.removed.filter(
      (entry) => entry.removal.outcome !== "destroyed",
    ),
  };
}

/**
 * Why the list is not shown: the configuration's own line. A remote error
 * body is never rendered to the person — it says the server's words ("the
 * destination api.example.com does not resolve"), not what this page could
 * not do.
 */
function readFailureText(personal: boolean, configurationName: string): string {
  if (personal) return PERSONAL_SECRETS_READ_FAILED;
  return `Couldn't read ${configurationName}'s secrets.`;
}

/**
 * Whom the page's lines name. A Local pick reads this computer's own settings
 * through the window's host: the same Personal page, and no team, so its
 * lines never name one.
 */
function useSecretsAudience(): {
  readonly personal: boolean;
  readonly name: string;
} {
  const configurationName = useConfigurationName();
  const source = useConfigurationSource();
  const pick = useEnvironmentPick();
  const personal = pick.kind === "personal" || source.kind === "host";
  return { personal, name: personal ? "Personal" : configurationName };
}

/** The list's ids and update stamps: a limits edit moves its key's stamp too. */
function secretsListStamp(secrets: SecretsList["secrets"] | null): string {
  if (secrets === null) return "";
  return secrets
    .map(
      (secret) =>
        `${secret.secretId}:${secret.updatedAt}:${secret.currentVersionId ?? ""}:${secret.revoked}`,
    )
    .join("|");
}

function SecretsReadFailureBanner(props: {
  readonly failed: boolean;
  readonly text: string;
  readonly onRetry: () => void;
}): ReactNode {
  if (!props.failed) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
      data-testid="secrets-page-error"
    >
      <span className="min-w-0 max-w-[72ch]">{props.text}</span>
      <Button type="button" size="sm" variant="ghost" onClick={props.onRetry}>
        Retry
      </Button>
    </div>
  );
}

interface SecretsPageProps {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  /** In place of the list when there is no secret: the configuration's text. */
  readonly emptyText: string;
  /** A host's name by its id, for a removal's per-host lines. */
  readonly hostName: (hostId: string) => string;
  /** Where the environment form puts Add secret; without it, below the list. */
  readonly onHeaderActionChange?: (action: ReactNode) => void;
}

/** What the page's bounded read watches of the list read. */
interface SecretsListRead {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly refetch: () => Promise<unknown>;
}

/**
 * The list's read, bounded. Retry redials the computer the reads go to (the
 * server pool in a build that has one), asks again for what naming the
 * environment needed, reads the keys' access again where the form has it,
 * and reads the list again.
 */
function useSecretsListRead(
  configurationClient: HostClient<HostRpcRegistry>,
  list: SecretsListRead,
  accessFailed: boolean,
  refreshAccess: (() => void) | null,
): BoundedRead {
  const { retry: retryEnvironment } =
    useSecretsEnvironment(configurationClient);
  const { refetch: refetchList } = list;
  const servingHostId = configurationClient.getActiveHostId();
  const refetch = useCallback(() => {
    if (servingHostId !== null) redialHostForRetry(servingHostId);
    retryEnvironment();
    if (refreshAccess !== null) refreshAccess();
    return refetchList();
  }, [servingHostId, retryEnvironment, refreshAccess, refetchList]);
  return useBoundedRead({
    isPending: list.isPending,
    isError: list.isError || accessFailed,
    refetch,
  });
}

/** Reads the list, versions and rotation again. Stable for a host. */
function useSecretsReread(hostId: string | null): () => void {
  const queryClient = useQueryClient();
  return useCallback((): void => {
    for (const method of SECRET_READS) {
      void queryClient
        .invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            readServingTierHostId(method, hostId, null, null),
            method,
          ),
        })
        .catch(ignoreError);
    }
  }, [queryClient, hostId]);
}

/**
 * The configuration's secrets, read through the serving tier, with Add a
 * secret and each row's Verify for editors. No value is ever read back;
 * refusals stay beside the action that caused them. Where the environment
 * takes keys by name and value, its editors get that form instead.
 *
 * Each form reads and draws its own list and is memoized, so the capabilities
 * answer that picks the form does not draw it again. Drawn then, a form could
 * show a first failure that the configuration's first revision is about to
 * ask again, and lose a Retry pressed on that banner when the next failure
 * replaces it.
 */
export function SecretsPage(props: SecretsPageProps): ReactNode {
  const canEdit = useCanEditConfiguration();
  const writer = useEnvironmentSecretsWriter(
    usePoolTierHostClient(props.client),
    canEdit,
  );
  return writer.enabled ? (
    <EnvironmentFormSecretsPage {...props} />
  ) : (
    <ReleasedSecretsPage {...props} />
  );
}

const EnvironmentFormSecretsPage = memo(function EnvironmentFormSecretsPage(
  props: SecretsPageProps,
): ReactNode {
  const configurationClient = usePoolTierHostClient(props.client);
  const list = useEnvironmentSecretsQuery(configurationClient);
  const canEdit = useCanEditConfiguration();
  // Keep the last answer beside a refetch error instead of replacing its rows
  // with an empty claim while their completion is still unknown.
  const { secrets, removing } = secretRows(list.data);
  const environment = useEnvironmentSecretsForm(
    configurationClient,
    canEdit,
    secretsListStamp(secrets),
  );
  const read = useSecretsListRead(
    configurationClient,
    list,
    environment.accessFailed,
    environment.refreshAccess,
  );
  const audience = useSecretsAudience();
  const reread = useSecretsReread(props.hostId);
  return (
    <EnvironmentSecretsPage
      client={configurationClient}
      hostId={props.hostId}
      hostName={props.hostName}
      configurationName={audience.name}
      networkPolicy={environment.networkPolicy}
      secrets={secrets}
      removing={removing}
      accessById={environment.accessById}
      accessStale={environment.accessStale}
      onRefreshAccess={environment.refreshAccess}
      readFailure={
        <SecretsReadFailureBanner
          failed={read.failed}
          text={readFailureText(audience.personal, audience.name)}
          onRetry={read.retry}
        />
      }
      onChanged={reread}
      onHeaderActionChange={props.onHeaderActionChange}
    />
  );
});

const ReleasedSecretsPage = memo(function ReleasedSecretsPage(
  props: SecretsPageProps,
): ReactNode {
  const [adding, setAdding] = useState(false);
  const configurationClient = usePoolTierHostClient(props.client);
  const list = useEnvironmentSecretsQuery(configurationClient);
  const read = useSecretsListRead(configurationClient, list, false, null);
  const canEdit = useCanEditConfiguration();
  const audience = useSecretsAudience();
  const configurationKey = useConfigurationKey();
  const viewerId = useCloudChatViewerId();
  const reread = useSecretsReread(props.hostId);
  // Keep the last answer beside a refetch error instead of replacing its rows
  // with an empty claim while their completion is still unknown.
  const { secrets, removing } = secretRows(list.data);
  return (
    <section className="flex flex-col gap-3" data-testid="secrets-page">
      <SecretsReadFailureBanner
        failed={read.failed}
        text={readFailureText(audience.personal, audience.name)}
        onRetry={read.retry}
      />
      {canEdit &&
      secrets !== null &&
      secrets.length === 0 &&
      removing.length === 0 ? (
        <p
          className="max-w-[72ch] text-ui-sm text-muted-foreground"
          data-testid="secrets-empty"
        >
          {props.emptyText}
        </p>
      ) : null}
      {/* A reader who cannot edit still sees every name and state, the
          removals that have not finished included, or that there are none. */}
      {secrets !== null && !canEdit ? (
        <TeamSecretNames
          secrets={[
            ...secrets.map((secret) => ({
              id: secret.secretId,
              name: secret.name,
              revoked: secret.revoked,
            })),
            ...removing.map((entry) => ({
              id: entry.id,
              name: entry.name,
              revoked: true,
            })),
          ]}
        />
      ) : null}
      {canEdit && secrets !== null && secrets.length + removing.length > 0 ? (
        <ul className="flex flex-col" data-testid="secrets-list">
          {secrets.map((secret) => (
            <SecretRow
              key={secret.secretId}
              secret={secret}
              client={configurationClient}
              hostId={props.hostId}
              hostName={props.hostName}
              onChanged={reread}
            />
          ))}
          {removing.map((entry) => (
            <RemovedSecretRow
              key={entry.id}
              removed={entry}
              client={configurationClient}
              hostId={props.hostId}
              hostName={props.hostName}
              automaticCleanup={false}
              onChanged={reread}
            />
          ))}
        </ul>
      ) : null}
      {secrets === null || !canEdit ? null : (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="self-start"
          onClick={() => setAdding(true)}
          data-testid="secrets-add"
        >
          <Plus className="size-3.5" aria-hidden />
          {SECRETS_ADD_LABEL}
        </Button>
      )}
      {canEdit ? (
        <AddSecretDialog
          // Keyed by configuration and viewer: a half-filled form stays with
          // the configuration it was started in, and neither it nor its notes
          // stay for the next account.
          key={`${viewerId}:${configurationKey}`}
          open={adding}
          prefill={null}
          client={configurationClient}
          onOpenChange={setAdding}
        />
      ) : null}
    </section>
  );
});
