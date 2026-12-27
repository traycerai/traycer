import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { AddSecretDialog } from "@/components/settings/secrets/add-secret-dialog";
import { RemovedSecretRow } from "@/components/settings/secrets/removed-secret-row";
import {
  SecretComputersContext,
  secretComputersById,
} from "@/components/settings/secrets/secret-computers";
import { SecretRow } from "@/components/settings/secrets/secret-row";
import { EnvironmentSecretsPage } from "@/components/settings/secrets/secrets-page-environment";
import { SecretsListReadFailure } from "@/components/settings/secrets/secrets-list-layout";
import { useSecretsHeaderDetailsHidden } from "@/components/settings/secrets/secrets-header-details-visibility";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { useSecretsFocusKeeper } from "@/components/settings/secrets/use-secrets-focus-keeper";
import {
  useEnvironmentSecretsAccess,
  useEnvironmentSecretsWriter,
  useSecretsCapabilitiesAfterPromotion,
  useSecretsReachComputers,
  type SecretsForm,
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
  SECRETS_CURSOR_LINE,
} from "@/lib/sandboxes/secrets-page-copy";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

/**
 * The list's rows: the live secrets, `null` until read, and the removed ones
 * not yet destroyed, which only the released form draws. A secret removed
 * while the server read its list is in both parts, and is never live here.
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

/**
 * Why the page does not show its list: it is still opening, or a read failed,
 * with Retry. The page opens once the list and the form it is drawn in are
 * both known, within one bound for the two. Drawn from its own observer of
 * the list read and memoized, it is drawn only by the list read, its bound,
 * the access read, its text and the form. The page above is drawn by its other
 * reads too; drawn then, in the tick of the list's first failure and before
 * the configuration's first revision asks the list again, the banner would
 * show that failure and lose a Retry pressed on it.
 *
 * Retry redials the computer the reads go to (the server pool in a build that
 * has one), asks again for what naming the environment needed, for the form
 * and for the keys' newest access where one of them failed or is missing, and
 * reads the list again.
 */
const SecretsReadState = memo(function SecretsReadState(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly text: string;
  /** The page is drawn, so nothing is waited for. */
  readonly open: boolean;
  /** The environment form draws a failure as a row of its own list. */
  readonly inList: boolean;
  /** The form is not known, and the read that names it failed. */
  readonly formFailed: boolean;
  readonly refreshForm: () => void;
  readonly accessFailed: boolean;
  readonly refreshAccess: () => void;
}): ReactNode {
  const list = useEnvironmentSecretsQuery(props.client);
  const { retry: retryEnvironment } = useSecretsEnvironment(props.client);
  const { refetch: refetchList } = list;
  const { open, accessFailed, refreshForm, refreshAccess } = props;
  const servingHostId = useRequesterHostId(props.client);
  const refetch = useCallback(() => {
    if (servingHostId !== null) redialHostForRetry(servingHostId);
    retryEnvironment();
    if (!open) refreshForm();
    if (accessFailed) refreshAccess();
    return refetchList();
  }, [
    servingHostId,
    retryEnvironment,
    open,
    refreshForm,
    accessFailed,
    refreshAccess,
    refetchList,
  ]);
  const read = useBoundedRead({
    isPending: !open,
    isError: list.isError || props.formFailed || accessFailed,
    refetch,
  });
  if (read.pending) return <SettingsPageLoading testId="secrets-loading" />;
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

/**
 * The released form: Add a secret and each row's Verify. With `canEdit`
 * false, names and states only.
 */
function ReleasedSecretsList(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly hostName: (hostId: string) => string;
  readonly emptyText: string;
  readonly canEdit: boolean;
  /** The viewer and the configuration the page is open for. */
  readonly visit: string;
  readonly secrets: SecretsList["secrets"] | null;
  readonly removing: SecretsList["removed"];
  readonly onChanged: () => void;
}): ReactNode {
  const [adding, setAdding] = useState(false);
  const { canEdit, secrets, removing } = props;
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
 * The page opens once: until the list and the form are both known it shows one
 * loading state, and then the form as it stays. The form is chosen once a
 * visit, a viewer on a configuration: a later capabilities answer, refresh or
 * failed refresh never replaces a form, which may hold a draft; it applies on
 * the next visit. Only an answer chooses the released form, so a read that
 * failed or took too long shows the failure and its Retry instead. The failure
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
  const chosen = choice?.visit === visit ? choice.form : null;
  const form = chosen ?? (list.data === undefined ? null : writer.form);
  if (chosen === null && form !== null) setChoice({ visit, form });
  // Keep the last answer beside a refetch error instead of replacing its rows
  // with an empty claim while their completion is still unknown.
  const { secrets, removing } = secretRows(
    list.data,
    form === "released" ? isListedSecret : isEnvironmentListedSecret,
  );
  const access = useEnvironmentSecretsAccess(configurationClient);
  const reach = useSecretsReachComputers(configurationClient);
  const listed = list.data?.secrets;
  const computers = useMemo(
    () => ({ reach, byId: secretComputersById(listed) }),
    [reach, listed],
  );
  const audience = useSecretsAudience();
  const reread = useSecretsReread(props.hostId);
  // One owner for the environment form's focus, across its loading, error,
  // empty and listed states: the section, which every one of them sits in.
  const region = useRef<HTMLElement | null>(null);
  const header = useRef<HTMLDivElement | null>(null);
  const addSecret = useRef<HTMLButtonElement | null>(null);
  const known = form ?? writer.form;
  const released = known === "released";
  useSecretsHeaderDetailsHidden(form !== "released");
  const onSelectionGone = useSecretsFocusKeeper(
    region,
    header,
    addSecret,
    !released,
  );
  const content = (
    <section
      ref={region}
      tabIndex={released ? undefined : -1}
      className="flex flex-col gap-3 outline-none"
      data-testid="secrets-page"
    >
      <SecretsReadState
        client={configurationClient}
        text={readFailureText(audience.personal, audience.name)}
        open={form !== null}
        inList={known === "environment"}
        formFailed={form === null && writer.formFailed}
        refreshForm={writer.refreshForm}
        accessFailed={access.accessFailed}
        refreshAccess={access.refreshAccess}
      />
      {form === "environment" ? (
        <EnvironmentSecretsPage
          // A draft stays with the configuration and the viewer it began under.
          key={visit}
          client={configurationClient}
          configurationName={audience.name}
          readOnly={!writer.enabled}
          secrets={secrets}
          accessOf={access.accessOf}
          accessStale={access.accessStale}
          onRefreshAccess={access.refreshAccess}
          bulkRemoveMax={writer.bulkRemoveMax}
          onHeaderActionChange={props.onHeaderActionChange}
          header={header}
          addSecret={addSecret}
          onSelectionGone={onSelectionGone}
        />
      ) : null}
      {form === "released" ? (
        <ReleasedSecretsList
          client={configurationClient}
          hostId={props.hostId}
          hostName={props.hostName}
          emptyText={props.emptyText}
          canEdit={writer.enabled}
          visit={visit}
          secrets={secrets}
          removing={removing}
          onChanged={reread}
        />
      ) : null}
      {reach ? (
        <p
          className="max-w-[72ch] text-ui-xs text-muted-foreground"
          data-testid="secrets-cursor-line"
        >
          {SECRETS_CURSOR_LINE}
        </p>
      ) : null}
    </section>
  );
  return (
    <SecretComputersContext.Provider value={computers}>
      {content}
    </SecretComputersContext.Provider>
  );
}
