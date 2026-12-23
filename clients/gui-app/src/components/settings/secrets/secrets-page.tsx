import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { AddSecretDialog } from "@/components/settings/secrets/add-secret-dialog";
import { RemovedSecretRow } from "@/components/settings/secrets/removed-secret-row";
import { SecretRow } from "@/components/settings/secrets/secret-row";
import { EnvironmentSecretsPage } from "@/components/settings/secrets/secrets-page-environment";
import { SecretsListReadFailure } from "@/components/settings/secrets/secrets-list-layout";
import { useSecretsFocusKeeper } from "@/components/settings/secrets/use-secrets-focus-keeper";
import {
  useEnvironmentSecretsForm,
  useEnvironmentSecretsWriter,
  useSecretsCapabilitiesAfterPromotion,
  type EnvironmentSecretsWriter,
} from "@/hooks/environment/team/use-environment-secret-access";
import {
  isEnvironmentListedSecret,
  isListedSecret,
} from "@/components/settings/secrets/listed-secrets";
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
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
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
function secretRows(
  list: SecretsList | undefined,
  listed: (secret: SecretsList["secrets"][number]) => boolean,
): {
  readonly secrets: SecretsList["secrets"] | null;
  readonly removing: SecretsList["removed"];
} {
  if (list === undefined) return { secrets: null, removing: [] };
  return {
    secrets: list.secrets.filter(
      (secret) =>
        listed(secret) &&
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

/**
 * Why the list is not shown, with Retry: the list read's own bound and banner,
 * drawn from its own observer of the list read. Memoized, it is drawn only by
 * the list read, its bound, the access read, its text and the form it sits in,
 * which is chosen once a visit. The page above is drawn by its other reads too, the
 * capabilities answer that picks the form among them; drawn then, in the tick
 * of the list's first failure and before the configuration's first revision
 * asks the list again, the banner would show that failure and lose a Retry
 * pressed on it.
 *
 * Retry redials the computer the reads go to (the server pool in a build that
 * has one), asks again for what naming the environment needed, reads the
 * keys' access again where the environment form reads it, and reads the list
 * again.
 */
const SecretsReadFailure = memo(function SecretsReadFailure(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly text: string;
  /** The environment form draws it as a row of its own list. */
  readonly inList: boolean;
  readonly accessFailed: boolean;
  readonly refreshAccess: () => void;
  /** The bound ran out before the list answered. */
  readonly onTimedOut: () => void;
}): ReactNode {
  const list = useEnvironmentSecretsQuery(props.client);
  const { retry: retryEnvironment } = useSecretsEnvironment(props.client);
  const { refetch: refetchList } = list;
  const { refreshAccess, onTimedOut } = props;
  const servingHostId = props.client.getActiveHostId();
  const refetch = useCallback(() => {
    if (servingHostId !== null) redialHostForRetry(servingHostId);
    retryEnvironment();
    refreshAccess();
    return refetchList();
  }, [servingHostId, retryEnvironment, refreshAccess, refetchList]);
  const failed = list.isError || props.accessFailed;
  const read = useBoundedRead({
    isPending: list.isPending,
    isError: failed,
    refetch,
  });
  const timedOut = read.failed && !failed;
  useEffect(() => {
    if (timedOut) onTimedOut();
  }, [timedOut, onTimedOut]);
  if (!read.failed) return null;
  return (
    <SecretsListReadFailure
      inList={props.inList}
      text={props.text}
      onRetry={read.retry}
    />
  );
});

interface SecretsPageProps {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  /** In place of the list when there is no secret: the configuration's text. */
  readonly emptyText: string;
  /** A host's name by its id, for a removal's per-host lines. */
  readonly hostName: (hostId: string) => string;
  /** Where the environment form puts Add secret. */
  readonly onHeaderActionChange: (action: ReactNode) => void;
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

type SecretsForm = "released" | "environment";

/**
 * The form a visit opens with: `null` while a capabilities answer can still
 * arrive and the list's bound has not run out.
 */
function firstForm(
  writer: EnvironmentSecretsWriter,
  timedOut: boolean,
): SecretsForm | null {
  if (!writer.waiting) {
    return writer.environmentKeys ? "environment" : "released";
  }
  return timedOut ? "released" : null;
}

/**
 * The released form: Add a secret and each row's Verify. With `canEdit`
 * false, as while the page has not chosen its form, names and states only.
 */
function ReleasedSecretsList(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly hostName: (hostId: string) => string;
  readonly emptyText: string;
  readonly canEdit: boolean;
  /** The page has chosen this form. Until then it claims no empty list. */
  readonly settled: boolean;
  /** The viewer and the configuration the page is open for. */
  readonly visit: string;
  readonly secrets: SecretsList["secrets"] | null;
  readonly removing: SecretsList["removed"];
  readonly onChanged: () => void;
}): ReactNode {
  const [adding, setAdding] = useState(false);
  const { canEdit, secrets, removing } = props;
  const showNames =
    !canEdit && (props.settled || (secrets ?? []).length + removing.length > 0);
  return (
    <>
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
      {secrets !== null && showNames ? (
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
              client={props.client}
              hostId={props.hostId}
              hostName={props.hostName}
              onChanged={props.onChanged}
            />
          ))}
          {removing.map((entry) => (
            <RemovedSecretRow
              key={entry.id}
              removed={entry}
              client={props.client}
              hostName={props.hostName}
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
          key={props.visit}
          open={adding}
          prefill={null}
          client={props.client}
          onOpenChange={setAdding}
        />
      ) : null}
    </>
  );
}

/**
 * The configuration's secrets, read through the serving tier, with Add a
 * secret and each row's Verify for editors. No value is ever read back;
 * refusals stay beside the action that caused them. Where the environment
 * takes keys by name and value, that form instead: its editors change keys
 * there, and a viewer who cannot edit reads the same list.
 *
 * The form is chosen once a visit, a viewer on a configuration: a later
 * capabilities answer, refresh or failed refresh never replaces a form, which
 * may hold a draft; it applies on the next visit. Until the choice the page
 * offers nothing to edit. The read failure, with the list's bound and Retry,
 * stays above the choice, so making it neither waits again nor draws it again.
 */
export function SecretsPage(props: SecretsPageProps): ReactNode {
  const configurationClient = usePoolTierHostClient(props.client);
  const list = useEnvironmentSecretsQuery(configurationClient);
  const canEdit = useCanEditConfiguration();
  const writer = useEnvironmentSecretsWriter(configurationClient, canEdit);
  useSecretsCapabilitiesAfterPromotion(configurationClient, canEdit);
  const viewerId = useCloudChatViewerId();
  const configurationKey = useConfigurationKey();
  const visit = `${viewerId}:${configurationKey}`;
  const [choice, setChoice] = useState<{
    readonly visit: string;
    readonly form: SecretsForm;
  } | null>(null);
  const [timedOutVisit, setTimedOutVisit] = useState<string | null>(null);
  const onTimedOut = useCallback(() => setTimedOutVisit(visit), [visit]);
  const chosen = choice?.visit === visit ? choice.form : null;
  const form = chosen ?? firstForm(writer, timedOutVisit === visit);
  if (chosen === null && form !== null) setChoice({ visit, form });
  // Keep the last answer beside a refetch error instead of replacing its rows
  // with an empty claim while their completion is still unknown. Until the
  // released form is confirmed, a sign-in's credential is not listed: it
  // never shows only to go when the new list is chosen.
  const { secrets, removing } = secretRows(
    list.data,
    form === "released" ? isListedSecret : isEnvironmentListedSecret,
  );
  const access = useEnvironmentSecretsForm(
    configurationClient,
    form === "environment",
    secretsListStamp(secrets),
  );
  const audience = useSecretsAudience();
  const reread = useSecretsReread(props.hostId);
  // One owner for the environment form's focus, across its error, empty and
  // listed states: the section, which every one of them sits in.
  const region = useRef<HTMLElement | null>(null);
  const addSecret = useRef<HTMLButtonElement | null>(null);
  const environment = form === "environment";
  useSecretsFocusKeeper(region, addSecret, environment);
  return (
    <section
      ref={region}
      tabIndex={environment ? -1 : undefined}
      className="flex flex-col gap-3 outline-none"
      data-testid="secrets-page"
    >
      <SecretsReadFailure
        client={configurationClient}
        text={readFailureText(audience.personal, audience.name)}
        inList={environment}
        accessFailed={access.accessFailed}
        refreshAccess={access.refreshAccess}
        onTimedOut={onTimedOut}
      />
      {environment ? (
        <EnvironmentSecretsPage
          // A draft stays with the configuration and the viewer it began under.
          key={visit}
          client={configurationClient}
          hostName={props.hostName}
          configurationName={audience.name}
          readOnly={!writer.enabled}
          secrets={secrets}
          removing={removing}
          accessById={access.accessById}
          accessStale={access.accessStale}
          onRefreshAccess={access.refreshAccess}
          onHeaderActionChange={props.onHeaderActionChange}
          addSecret={addSecret}
        />
      ) : (
        <ReleasedSecretsList
          client={configurationClient}
          hostId={props.hostId}
          hostName={props.hostName}
          emptyText={props.emptyText}
          canEdit={form !== null && writer.enabled}
          settled={form !== null}
          visit={visit}
          secrets={secrets}
          removing={removing}
          onChanged={reread}
        />
      )}
    </section>
  );
}
