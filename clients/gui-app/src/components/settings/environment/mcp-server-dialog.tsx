import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import {
  useConfigurationMcpServerSave,
  useConnectorSecrets,
  type EnvironmentMcpServer,
  type GuardedConnectorFence,
  type McpServerEnableOutcome,
} from "@/hooks/environment/team/use-mcp-servers";
import { useSecretsReachComputers } from "@/hooks/environment/team/use-environment-secret-access";
import { useEnvironmentSecretsQuery } from "@/hooks/environment/team/use-secrets-query";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import {
  savedSecretAudience,
  secretComputersById,
} from "@/components/settings/secrets/secret-computers";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { secretCustodySentence } from "@/lib/sandboxes/secrets-page-copy";
import type { EnvironmentMcpServerCredentialV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  useConfigurationIsPersonal,
  useConfigurationSource,
} from "./configuration-source";
import {
  initialMcpServerForm,
  connectorCredential,
  type ConnectorSecret,
  isGithubMcpUrl,
  mcpServerCredential,
  mcpServerSave,
  mcpServerReady,
  pickableSecrets,
  refusedSecret,
  type McpServerForm,
} from "./mcp-server-form";
import { useConfigurationName } from "./mcp-servers-model";
import { TeamReadFailed } from "./team-read-failed";
import {
  custodySentence,
  editServerTitle,
  secretOptionLine,
  serverRefusal,
  stdioSecretRefusal,
} from "./mcp-skills-copy";

type FormUpdate = (patch: Partial<McpServerForm>) => void;

/**
 * Add or edit one server. A remote server's Secret is one picked from the
 * configuration's (on a host that binds one) or a value typed here, both sent
 * only to the server's address; a command server is refused one.
 */
export function McpServerDialog(props: {
  readonly server: EnvironmentMcpServer | null;
  readonly initialEntry?: {
    readonly name: string;
    readonly url: string;
  } | null;
  readonly lockName?: boolean;
  readonly displayName?: string;
  readonly tokenOnly?: boolean;
  readonly enableAfterSave?: boolean;
  readonly notice?: string | null;
  /** "pending": the read on screen predates this server, so Save waits for a fresh render. */
  readonly fence: GuardedConnectorFence | "pending" | null;
  readonly onSaved?: (enableOutcome: McpServerEnableOutcome) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { server } = props;
  const source = useConfigurationSource();
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const [form, setForm] = useState<McpServerForm>(() =>
    initialDialogForm(server, props.initialEntry, props.tokenOnly === true),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const update: FormUpdate = (patch) =>
    setForm((current) => ({ ...current, ...patch }));
  const reserved = reservedGithub(server, form);
  const secrets = useConnectorSecrets(showsSecretPicker(form, reserved), null);
  const secretList = secrets.data ?? [];
  const secretsRead = (
    <SecretsReadStatus
      isError={secrets.isError}
      isFetching={secrets.isFetching}
      isLoading={secrets.isLoading}
      onRetry={() => void secrets.refetch()}
    />
  );
  const credential = reserved ? null : mcpServerCredential(form, server);
  const { validSelection, validToken } = credentialValidity(
    credential,
    secretList,
    form,
    props.tokenOnly === true,
  );
  const nameLocked = isNameLocked(props.lockName, props.initialEntry);
  // Handed over once at send, so a typed value is never the mutation's variables.
  const submittedCredential =
    useSubmittedSecretInput<EnvironmentMcpServerCredentialV11>(
      "MCP server input is unavailable.",
    );
  const put = useConfigurationMcpServerSave(
    submittedCredential.read,
    props.enableAfterSave === true,
  );
  const ready = canSubmitMcp(
    form,
    credential,
    validToken && validSelection,
    props.fence === "pending" || put.isPending,
  );
  const submit = (): void => {
    if (
      source.kind !== "pool" ||
      props.fence === "pending" ||
      credential === null ||
      !ready
    )
      return;
    setProblem(null);
    const serverName = props.displayName ?? form.name.trim();
    const refusalSecret = refusedSecret(form, server, secretList);
    submittedCredential.set(credential);
    put.mutate(mcpServerSave(form, server, source.environmentId, props.fence), {
      onSettled: submittedCredential.clear,
      onSuccess: (result) => {
        if (result.outcome === "saved") {
          props.onSaved?.(result.enableOutcome);
          props.onClose();
        } else if (result.outcome === "forbidden")
          setProblem("You no longer have access to change these settings.");
        else
          setProblem(
            serverRefusal(result.reason, {
              configuration: name,
              server: serverName,
              secret: refusalSecret,
            }),
          );
      },
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent className="flex flex-col" aria-describedby={undefined}>
        <ServerDialogHeader
          title={
            server === null
              ? "Add custom connector"
              : editServerTitle(props.displayName ?? server.name)
          }
          notice={props.notice}
        />
        <div className="-m-1 flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto p-1">
          <Label htmlFor="mcp-server-name">Name</Label>
          <Input
            id="mcp-server-name"
            maxLength={128}
            disabled={nameLocked}
            value={nameLocked ? (props.displayName ?? form.name) : form.name}
            onChange={(event) => update({ name: event.target.value })}
          />
          <McpServerTransportFields form={form} update={update} />
          {reserved ? (
            <p role="status" className="text-ui-xs">
              {GITHUB_ACCOUNT_COPY.reserved}
            </p>
          ) : (
            <McpServerCredentialFields
              form={form}
              update={update}
              secrets={secretList}
              secretsRead={secretsRead}
              personal={personal}
              currentSecret={
                server === null ? null : connectorCredential(server, secretList)
              }
              tokenOnly={props.tokenOnly === true}
            />
          )}
          {problem === null ? null : (
            <p role="status" className="text-ui-xs text-warning-foreground">
              {problem}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={!ready} onClick={submit}>
            {server === null ? "Add" : "Save"}
            {put.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
            ) : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ServerDialogHeader(props: {
  readonly title: string;
  readonly notice: string | null | undefined;
}): ReactNode {
  return (
    <DialogHeader>
      <DialogTitle>{props.title}</DialogTitle>
      {props.notice ? (
        <p className="text-ui-sm text-muted-foreground">{props.notice}</p>
      ) : null}
    </DialogHeader>
  );
}

function SecretsReadStatus(props: {
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly isLoading: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.isError && !props.isFetching)
    return (
      <TeamReadFailed
        message="Couldn't read the secrets to pick from."
        onRetry={props.onRetry}
      />
    );
  if (props.isLoading) return <MutedAgentSpinner />;
  return null;
}

function isNameLocked(
  locked: boolean | undefined,
  entry: { readonly name: string; readonly url: string } | null | undefined,
): boolean {
  return locked === true || (entry !== null && entry !== undefined);
}

function initialDialogForm(
  server: EnvironmentMcpServer | null,
  entry: { readonly name: string; readonly url: string } | null | undefined,
  tokenOnly: boolean,
): McpServerForm {
  const initial =
    entry === null || entry === undefined
      ? initialMcpServerForm(server)
      : {
          ...initialMcpServerForm(null),
          name: entry.name,
          url: entry.url,
          auth: "secret" as const,
          authTouched: true,
        };
  return tokenOnly
    ? {
        ...initial,
        auth: "secret",
        authTouched: true,
        secretChoice: "new",
        secretValue: "",
      }
    : initial;
}

function credentialValidity(
  credential: EnvironmentMcpServerCredentialV11 | null,
  secrets: readonly ConnectorSecret[],
  form: McpServerForm,
  tokenOnly: boolean,
): { validSelection: boolean; validToken: boolean } {
  const selected = secrets.find(
    (secret) => secret.secretId === form.secretChoice,
  );
  const validSelection =
    credential?.kind !== "secret" ||
    (selected !== undefined &&
      selected.kind !== "mcp_credential" &&
      pickableSecrets(secrets, form.url).some(
        (secret) => secret.secretId === credential.secretId,
      ));
  const validToken =
    !tokenOnly ||
    (credential !== null &&
      ((credential.kind === "pat" && credential.pat.trim().length > 0) ||
        (credential.kind === "secret" && validSelection)));
  return { validSelection, validToken };
}

function McpServerTransportFields(props: {
  readonly form: McpServerForm;
  readonly update: FormUpdate;
}): ReactNode {
  const { form, update } = props;
  return (
    <>
      <Label htmlFor="mcp-server-transport">Server type</Label>
      <Select
        value={form.transport}
        onValueChange={(value) => {
          if (value === "http" || value === "stdio")
            update({ transport: value });
        }}
      >
        <SelectTrigger id="mcp-server-transport" aria-label="Server type">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="http">Remote (URL)</SelectItem>
          <SelectItem value="stdio">Command</SelectItem>
        </SelectContent>
      </Select>
      {form.transport === "http" ? (
        <>
          <Label htmlFor="mcp-server-url">Web address</Label>
          <Input
            id="mcp-server-url"
            inputMode="url"
            value={form.url}
            onChange={(event) => update({ url: event.target.value })}
          />
        </>
      ) : (
        <>
          <Label htmlFor="mcp-server-command">Command</Label>
          <Input
            id="mcp-server-command"
            value={form.command}
            onChange={(event) => update({ command: event.target.value })}
          />
          <Label htmlFor="mcp-server-args">Arguments, one per line</Label>
          <Textarea
            id="mcp-server-args"
            value={form.args}
            onChange={(event) => update({ args: event.target.value })}
          />
        </>
      )}
    </>
  );
}

/**
 * A remote server's Secret: the line, the pick, the value when added here, then the custody sentence. A command server's
 * Secret is refused by the field it names.
 */
function McpServerCredentialFields(props: {
  readonly form: McpServerForm;
  readonly update: FormUpdate;
  readonly secrets: readonly ConnectorSecret[];
  readonly secretsRead: ReactNode;
  readonly personal: boolean;
  readonly currentSecret: EnvironmentMcpServer["credential"] | null;
  readonly tokenOnly: boolean;
}): ReactNode {
  return (
    <>
      <Label htmlFor="mcp-server-auth">Credential</Label>
      <Select
        value={props.form.auth}
        onValueChange={(value) => {
          if (value === "none" || value === "secret")
            props.update({ auth: value, authTouched: true });
        }}
      >
        <SelectTrigger id="mcp-server-auth" aria-label="Credential">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {props.tokenOnly ? null : <SelectItem value="none">None</SelectItem>}
          <SelectItem value="secret">Secret</SelectItem>
        </SelectContent>
      </Select>
      {props.form.auth === "secret" ? (
        <McpServerSecretFields {...props} />
      ) : null}
    </>
  );
}

function McpServerSecretFields(props: {
  readonly form: McpServerForm;
  readonly update: FormUpdate;
  readonly secrets: readonly ConnectorSecret[];
  /** Where the secrets read is, while it is read or once it fails. */
  readonly secretsRead: ReactNode;
  readonly personal: boolean;
  readonly currentSecret: EnvironmentMcpServer["credential"] | null;
  readonly tokenOnly: boolean;
}): ReactNode {
  const { form, update } = props;
  if (form.transport === "stdio") {
    const field = form.variable.trim();
    return (
      <>
        <Label htmlFor="mcp-server-variable">Variable name</Label>
        <Input
          id="mcp-server-variable"
          value={form.variable}
          onChange={(event) => update({ variable: event.target.value })}
        />
        <p role="status" className="text-ui-xs text-warning-foreground">
          {stdioSecretRefusal(field.length > 0 ? field : null)}
        </p>
      </>
    );
  }
  const adding = form.secretChoice === "new";
  return (
    <>
      <SecretOptionLine />
      <Select
        value={form.secretChoice}
        onValueChange={(value) =>
          update({ secretChoice: value, authTouched: true })
        }
      >
        <SelectTrigger aria-label="Secret">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {!props.tokenOnly &&
          props.currentSecret?.owned === true &&
          props.currentSecret.secretId !== null &&
          props.currentSecret.secretName !== null ? (
            <SelectItem value={props.currentSecret.secretId}>
              {props.currentSecret.secretName}
            </SelectItem>
          ) : null}
          {pickableSecrets(props.secrets, form.url)
            .filter((secret) => secret.kind !== "mcp_credential")
            .map((secret) => (
              <SelectItem key={secret.secretId} value={secret.secretId}>
                {secret.name}
              </SelectItem>
            ))}
          <SelectItem value="new">Add a secret</SelectItem>
        </SelectContent>
      </Select>
      {props.secretsRead}
      {adding ? (
        <Input
          aria-label="Secret value"
          type="password"
          autoComplete="off"
          value={form.secretValue}
          onChange={(event) =>
            update({ secretValue: event.target.value, authTouched: true })
          }
        />
      ) : null}
      <p className="text-ui-xs text-muted-foreground">
        {/* Only a team's secret that is already saved goes by what computers
            get of it: no computer of a team gets a token added here. */}
        {adding || props.personal ? (
          custodySentence(props.personal, CUSTODY_NAME)
        ) : (
          <PickedSecretCustody secretId={form.secretChoice} />
        )}
      </p>
    </>
  );
}

/** What the sentence calls the environment here. */
const CUSTODY_NAME = "This environment";

function SecretOptionLine(): ReactNode {
  const reach = useSecretsReachComputers(useHostClient());
  return (
    <p className="text-ui-xs text-muted-foreground">
      {secretOptionLine(reach)}
    </p>
  );
}

function PickedSecretCustody(props: { readonly secretId: string }): ReactNode {
  const client = useHostClient();
  const reach = useSecretsReachComputers(client);
  if (reach === true) {
    return <ListedSecretCustody client={client} secretId={props.secretId} />;
  }
  return secretCustodySentence(
    false,
    CUSTODY_NAME,
    savedSecretAudience({ reach, byId: null }, props.secretId),
  );
}

/** Reads the Secrets page's list: the picker's own says nothing of computers. */
function ListedSecretCustody(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly secretId: string;
}): ReactNode {
  const list = useEnvironmentSecretsQuery(props.client);
  const byId = secretComputersById(list.data?.secrets);
  return secretCustodySentence(
    false,
    CUSTODY_NAME,
    savedSecretAudience({ reach: true, byId }, props.secretId),
  );
}

function showsSecretPicker(form: McpServerForm, reserved: boolean): boolean {
  return !reserved && form.auth === "secret" && form.transport === "http";
}

function reservedGithub(
  server: EnvironmentMcpServer | null,
  form: McpServerForm,
): boolean {
  return (
    isGithubMcpUrl(server?.url ?? null) ||
    (form.transport === "http" && isGithubMcpUrl(form.url))
  );
}

function canSubmitMcp(
  form: McpServerForm,
  credential: EnvironmentMcpServerCredentialV11 | null,
  valid: boolean,
  pending: boolean,
) {
  return !pending && valid && mcpServerReady(form, credential);
}
