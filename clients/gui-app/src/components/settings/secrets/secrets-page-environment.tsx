import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { KeyRound, Plus } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { SandboxSecretDelivery } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  AddSecretDialog,
  type SecretPrefill,
} from "@/components/settings/secrets/add-secret-dialog";
import { RemovedSecretRow } from "@/components/settings/secrets/removed-secret-row";
import { SecretEnvironmentRow } from "@/components/settings/secrets/secret-environment-row";
import { SecretRow } from "@/components/settings/secrets/secret-row";
import {
  SecretInlineEditor,
  type ExistingSecretLookupEntry,
  type SecretEditorProblem,
  type SecretInlineEditorMode,
} from "@/components/settings/secrets/secret-inline-editor";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useEnvironmentSecretValueCreateMutation,
  type EnvironmentSecretsNetworkPolicyView,
  type SecretAccessFields,
  type SecretValueCreateOutcome,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useInlineSecretReplace } from "@/components/settings/secrets/use-inline-secret-replace";
import type { HostRpcRegistry } from "@/lib/host";
import {
  REMOVED_SECRETS_NOTE,
  SECRETS_INLINE_ADD_LABEL,
  SECRET_APPLYING_LABEL,
  removedSecretsSummary,
  secretCreateUnconfirmedMessage,
  secretReplacedNotice,
  secretSavedNotice,
} from "@/lib/sandboxes/secrets-page-copy";

type SecretsList = ResponseOfMethod<
  HostRpcRegistry,
  "environment.secrets.list"
>;

interface RowNotice {
  readonly secretId: string;
  readonly text: string;
}

/** `prior` itself when membership is unchanged, so an unchanged set renders nothing. */
function withMember(
  prior: ReadonlySet<string>,
  id: string,
  present: boolean,
): ReadonlySet<string> {
  if (prior.has(id) === present) return prior;
  const next = new Set(prior);
  if (present) next.add(id);
  else next.delete(id);
  return next;
}

function createProblem(
  outcome: Exclude<SecretValueCreateOutcome, { readonly kind: "created" }>,
  name: string,
): SecretEditorProblem {
  if (outcome.kind === "refused") {
    return { kind: "validation", field: null, message: outcome.message };
  }
  return {
    kind: "duplicate",
    message: outcome.message,
    existing: {
      secretId: outcome.existingSecretId,
      name,
      currentVersionId: outcome.existingVersionId,
    },
  };
}

/** A key being saved: its name only, never its value, until the list has it. */
function ProvisionalSecretRow(props: { readonly name: string }): ReactNode {
  return (
    <li
      className="flex items-center gap-2 border-b border-border/60 px-3 py-2 last:border-b-0"
      data-testid="secret-provisional-row"
    >
      <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate font-mono text-ui-sm text-foreground">
        {props.name}
      </span>
      <span className="flex shrink-0 items-center gap-1 text-ui-xs text-muted-foreground">
        {SECRET_APPLYING_LABEL}
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      </span>
    </li>
  );
}

function RemovedSecretsDisclosure(props: {
  readonly removing: SecretsList["removed"];
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly hostName: (hostId: string) => string;
  readonly onChanged: () => void;
}): ReactNode {
  return (
    <details
      className="rounded-lg border border-border/60 bg-card/30 px-3 py-2"
      data-testid="secrets-removed-disclosure"
    >
      <summary className="cursor-pointer text-ui-sm text-foreground">
        {removedSecretsSummary(props.removing.length)}
      </summary>
      <p className="mt-1 max-w-[72ch] text-ui-xs text-muted-foreground">
        {REMOVED_SECRETS_NOTE}
      </p>
      <ul className="mt-2 flex flex-col">
        {props.removing.map((entry) => (
          <RemovedSecretRow
            key={entry.id}
            removed={entry}
            client={props.client}
            hostId={props.hostId}
            hostName={props.hostName}
            onChanged={props.onChanged}
          />
        ))}
      </ul>
    </details>
  );
}

function AddSecretButton(props: {
  readonly variant: "default" | "secondary";
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      size="sm"
      variant={props.variant}
      className="self-start"
      disabled={props.disabled}
      onClick={props.onClick}
      data-testid="secrets-add"
    >
      <Plus className="size-3.5" aria-hidden />
      {SECRETS_INLINE_ADD_LABEL}
    </Button>
  );
}

function SavedSecretsList(props: {
  readonly secretCount: number;
  readonly pendingName: string | null;
  readonly children: ReactNode;
}): ReactNode {
  if (props.secretCount === 0 && props.pendingName === null) return null;
  return (
    <section className="flex flex-col" aria-label="Saved secrets">
      <div
        className="hidden px-1 pb-1 text-ui-xs text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(7ch,max-content)_auto] sm:gap-x-4"
        aria-hidden
        data-testid="secrets-list-header"
      >
        <span>Secret name</span>
        <span />
        <span className="justify-self-end">Updated</span>
        <span />
      </div>
      <ul className="flex flex-col" data-testid="secrets-list">
        {props.pendingName === null ? null : (
          <ProvisionalSecretRow name={props.pendingName} />
        )}
        {props.children}
      </ul>
    </section>
  );
}

/** Add secret below the list, where no panel header carries it. */
function FooterAddSecret(props: {
  readonly shown: boolean;
  readonly emptyList: boolean;
  readonly inlineAddOpen: boolean;
  readonly rowPanelsOpen: number;
  readonly onClick: () => void;
}): ReactNode {
  if (!props.shown || props.emptyList) return null;
  return (
    <AddSecretButton
      variant="secondary"
      disabled={props.inlineAddOpen || props.rowPanelsOpen > 0}
      onClick={props.onClick}
    />
  );
}

/**
 * Settings › Secrets where the environment takes keys by name and value:
 * every current and future sandbox in it can use each one. Rows, removals and
 * the read failure come from the page's released list read; each row's
 * access comes from the list's `include=access` read. A fixed key keeps the
 * released row and every action it has.
 */
export function EnvironmentSecretsPage(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly hostName: (hostId: string) => string;
  readonly configurationName: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly secrets: SecretsList["secrets"] | null;
  readonly removing: SecretsList["removed"];
  readonly accessById: ReadonlyMap<string, SecretAccessFields> | undefined;
  readonly accessFetching: boolean;
  readonly onRefreshAccess: () => void;
  readonly readFailure: ReactNode;
  readonly dialogKey: string;
  readonly onChanged: () => void;
  readonly onHeaderActionChange: ((action: ReactNode) => void) | undefined;
}): ReactNode {
  const [inlineAdding, setInlineAdding] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const [editorMode, setEditorMode] = useState<SecretInlineEditorMode>({
    kind: "add",
  });
  const [editorProblem, setEditorProblem] =
    useState<SecretEditorProblem | null>(null);
  const [notice, setNotice] = useState<RowNotice | null>(null);
  const [failedDeliveries, setFailedDeliveries] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [rowPanelsOpen, setRowPanelsOpen] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [intakePrefill, setIntakePrefill] = useState<SecretPrefill | null>(
    null,
  );
  const createValueRef = useRef("");
  const valueCreate = useEnvironmentSecretValueCreateMutation(
    props.client,
    () => createValueRef.current,
  );
  const inlineReplace = useInlineSecretReplace(props.client, props.onChanged);

  const secrets = props.secrets ?? [];
  const listed = props.secrets !== null;
  const emptyList =
    listed && secrets.length === 0 && props.removing.length === 0;
  const showInlineAdd = listed && (emptyList || inlineAdding);
  const showHeaderAdd = listed && !showInlineAdd && rowPanelsOpen.size === 0;
  const pendingName = valueCreate.isPending ? valueCreate.variables.name : null;
  const existingSecrets = secrets.map((secret): ExistingSecretLookupEntry => ({
    secretId: secret.secretId,
    name: secret.name,
    currentVersionId: secret.currentVersionId,
  }));

  const recordDelivery = useCallback(
    (secretId: string, delivery: SandboxSecretDelivery): void => {
      setFailedDeliveries((prior) =>
        withMember(prior, secretId, delivery.failed > 0),
      );
    },
    [],
  );
  const onRowPanelOpenChange = useCallback(
    (secretId: string, open: boolean): void => {
      setRowPanelsOpen((prior) => withMember(prior, secretId, open));
    },
    [],
  );

  const { clearProblem: clearReplaceProblem } = inlineReplace;
  const openInlineAdd = useCallback((): void => {
    setEditorProblem(null);
    clearReplaceProblem();
    setEditorMode({ kind: "add" });
    setInlineAdding(true);
  }, [clearReplaceProblem]);

  const closeInlineAdd = (): void => {
    setInlineAdding(false);
    setEditorMode({ kind: "add" });
    setEditorProblem(null);
    clearReplaceProblem();
    setEditorKey((key) => key + 1);
  };

  const { onHeaderActionChange } = props;
  useEffect(() => {
    if (onHeaderActionChange === undefined) return;
    onHeaderActionChange(
      showHeaderAdd ? (
        <AddSecretButton
          variant="default"
          disabled={false}
          onClick={openInlineAdd}
        />
      ) : null,
    );
    return () => onHeaderActionChange(null);
  }, [onHeaderActionChange, openInlineAdd, showHeaderAdd]);

  const createValue = async (input: {
    readonly name: string;
    readonly value: string;
    readonly destinationPatterns: readonly string[];
  }): Promise<void> => {
    createValueRef.current = input.value;
    let outcome: SecretValueCreateOutcome;
    try {
      outcome = await valueCreate.mutateAsync({
        name: input.name,
        destinationPatterns: input.destinationPatterns,
      });
    } catch {
      // The create may have landed. A retry then answers that the name is
      // taken, and the form offers Replace instead of saving a second copy.
      setEditorProblem({
        kind: "validation",
        field: null,
        message: secretCreateUnconfirmedMessage(input.name),
      });
      props.onChanged();
      return;
    } finally {
      createValueRef.current = "";
    }
    if (outcome.kind !== "created") {
      setEditorProblem(createProblem(outcome, input.name));
      return;
    }
    closeInlineAdd();
    recordDelivery(outcome.secretId, outcome.delivery);
    setNotice({
      secretId: outcome.secretId,
      text: secretSavedNotice(input.name, props.configurationName),
    });
    props.onChanged();
  };

  return (
    <section className="flex flex-col gap-3" data-testid="secrets-page">
      {props.readFailure}
      {showInlineAdd ? (
        <div data-testid="secrets-inline-add">
          <SecretInlineEditor
            key={editorKey}
            mode={editorMode}
            configurationName={props.configurationName}
            networkPolicy={props.networkPolicy}
            existingSecrets={existingSecrets}
            isPending={valueCreate.isPending || inlineReplace.isPending}
            externalProblem={editorProblem ?? inlineReplace.problem}
            onClearExternalProblem={() => {
              setEditorProblem(null);
              clearReplaceProblem();
            }}
            onCreateValue={(input) => void createValue(input)}
            onReplaceValue={(input) =>
              inlineReplace.replace(input, () => {
                closeInlineAdd();
                setNotice({
                  secretId: input.secretId,
                  text: secretReplacedNotice(
                    input.secretName,
                    props.configurationName,
                  ),
                });
              })
            }
            onSwitchToReplace={(entry) => {
              setEditorProblem(null);
              setEditorMode({
                kind: "replace",
                secretId: entry.secretId,
                secretName: entry.name,
                expectedVersionId: entry.currentVersionId,
              });
            }}
            onOpenDatabaseConnections={setIntakePrefill}
            onCancel={closeInlineAdd}
            pageEmptyList={emptyList}
          />
        </div>
      ) : null}
      <SavedSecretsList secretCount={secrets.length} pendingName={pendingName}>
        {secrets.map((secret) => {
          const access = props.accessById?.get(secret.secretId) ?? null;
          return access?.accessMode === "fixed" ? (
            <SecretRow
              key={secret.secretId}
              secret={secret}
              client={props.client}
              hostId={props.hostId}
              hostName={props.hostName}
              onChanged={props.onChanged}
            />
          ) : (
            <SecretEnvironmentRow
              key={secret.secretId}
              secret={secret}
              access={access}
              accessFetching={props.accessFetching}
              onRefreshAccess={props.onRefreshAccess}
              client={props.client}
              configurationName={props.configurationName}
              networkPolicy={props.networkPolicy}
              notice={notice?.secretId === secret.secretId ? notice.text : null}
              deliveryFailed={failedDeliveries.has(secret.secretId)}
              onNotice={(secretId, text) => setNotice({ secretId, text })}
              onDismissNotice={() => setNotice(null)}
              onDelivery={recordDelivery}
              onChanged={props.onChanged}
              onRowPanelOpenChange={onRowPanelOpenChange}
            />
          );
        })}
      </SavedSecretsList>
      {props.removing.length > 0 ? (
        <RemovedSecretsDisclosure
          removing={props.removing}
          client={props.client}
          hostId={props.hostId}
          hostName={props.hostName}
          onChanged={props.onChanged}
        />
      ) : null}
      <FooterAddSecret
        shown={props.onHeaderActionChange === undefined && listed}
        emptyList={emptyList}
        inlineAddOpen={showInlineAdd}
        rowPanelsOpen={rowPanelsOpen.size}
        onClick={openInlineAdd}
      />
      <AddSecretDialog
        key={`${props.dialogKey}:intake`}
        open={intakePrefill !== null}
        initialKind="database"
        prefill={intakePrefill}
        client={props.client}
        onOpenChange={(open) => {
          if (!open) setIntakePrefill(null);
        }}
      />
    </section>
  );
}
