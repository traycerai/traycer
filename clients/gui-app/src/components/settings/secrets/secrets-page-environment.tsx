import { useCallback, useEffect, useState, type ReactNode } from "react";
import { KeyRound, Plus } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { SandboxSecretDelivery } from "@traycer/protocol/host/sandbox-secrets-human-routes";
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
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import type { HostRpcRegistry } from "@/lib/host";
import { SECRET_DUPLICATE_NAME_MESSAGE } from "@/lib/sandboxes/secret-value-editor-model";
import {
  REMOVED_SECRETS_NOTE,
  SECRETS_INLINE_ADD_LABEL,
  SECRET_APPLYING_LABEL,
  removedSecretsSummary,
  secretCreateUnconfirmedMessage,
  secretNameTakenByRowMessage,
  secretNameTakenMessage,
  secretReplacedNotice,
  secretSavedNotice,
} from "@/lib/sandboxes/secrets-page-copy";

type SecretsList = ResponseOfMethod<
  HostRpcRegistry,
  "environment.secrets.list"
>;

/** A write's success line on its row, until the next write on the page starts. */
interface RowNotice {
  readonly secretId: string;
  readonly text: string;
}

const SUBMITTED_VALUE_GONE = "The value was cleared before it was sent.";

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

/**
 * Only a taken environment key is offered for Replace here, pinned to the
 * version the answer named. A fixed key is changed from its own row; any
 * other taken name is not identified.
 */
function createProblem(
  outcome: Exclude<SecretValueCreateOutcome, { readonly kind: "created" }>,
  name: string,
  listed: boolean,
): SecretEditorProblem {
  if (outcome.kind === "refused") {
    return { kind: "validation", field: null, message: outcome.message };
  }
  if (outcome.environmentKey !== null) {
    return {
      kind: "duplicate",
      message: SECRET_DUPLICATE_NAME_MESSAGE,
      existing: {
        secretId: outcome.environmentKey.secretId,
        name,
        currentVersionId: outcome.environmentKey.versionId,
      },
    };
  }
  return {
    kind: "validation",
    field: "name",
    message: listed
      ? secretNameTakenByRowMessage(name)
      : secretNameTakenMessage(name),
  };
}

/** A key being saved: its name only, never its value, until the list has it. */
function ProvisionalSecretRow(props: { readonly name: string }): ReactNode {
  return (
    <li
      className="flex flex-col gap-1.5 border-b border-border/60 py-3 last:border-b-0"
      data-testid="secret-provisional-row"
    >
      <div className="flex min-w-0 items-center gap-2">
        <KeyRound
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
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
      </div>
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
            automaticCleanup
            onChanged={props.onChanged}
          />
        ))}
      </ul>
    </details>
  );
}

function AddSecretButton(props: { readonly onClick: () => void }): ReactNode {
  return (
    <Button
      type="button"
      size="sm"
      variant="default"
      className="self-start"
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
        className="hidden pb-1 text-ui-xs text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(7ch,max-content)_auto] sm:gap-x-4"
        aria-hidden
        data-testid="secrets-list-header"
      >
        <span>Secret name</span>
        <span />
        <span className="justify-self-end">Updated</span>
        <span className="w-8" />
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

/**
 * Settings › Secrets where the environment takes keys by name and value:
 * every current and future sandbox in it can use each one. Rows, removals and
 * the read failure come from the page's released list read; each row's mode
 * and limits come from the `include=access` read. A key that read confirms as
 * fixed keeps the released row; a key it does not cover yet is neutral.
 */
export function EnvironmentSecretsPage(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly hostName: (hostId: string) => string;
  readonly configurationName: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly secrets: SecretsList["secrets"] | null;
  readonly removing: SecretsList["removed"];
  readonly accessById: ReadonlyMap<string, SecretAccessFields> | null;
  readonly accessStale: boolean;
  readonly onRefreshAccess: () => void;
  readonly readFailure: ReactNode;
  readonly onChanged: () => void;
  readonly onHeaderActionChange: ((action: ReactNode) => void) | undefined;
}): ReactNode {
  const secrets = props.secrets ?? [];
  const listed = props.secrets !== null;
  const emptyList =
    listed && secrets.length === 0 && props.removing.length === 0;
  // An empty list opens Add. The form then stays until Cancel or a save, so a
  // list refresh never takes a draft or a conflict away.
  const [inlineAdding, setInlineAdding] = useState(emptyList);
  const [listWasEmpty, setListWasEmpty] = useState(emptyList);
  if (listWasEmpty !== emptyList) {
    setListWasEmpty(emptyList);
    if (emptyList) setInlineAdding(true);
  }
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
  const submittedValue = useSubmittedSecretInput<string>(SUBMITTED_VALUE_GONE);
  const valueCreate = useEnvironmentSecretValueCreateMutation(
    props.client,
    submittedValue.read,
  );
  const inlineReplace = useInlineSecretReplace(props.client, props.onChanged);

  const showHeaderAdd = listed && !inlineAdding && rowPanelsOpen.size === 0;
  const pendingName = valueCreate.isPending ? valueCreate.variables.name : null;
  // Only a key known to be an environment key can be replaced from Add.
  const existingSecrets = secrets.flatMap(
    (secret): ExistingSecretLookupEntry[] =>
      props.accessById?.get(secret.secretId)?.accessMode === "environment"
        ? [
            {
              secretId: secret.secretId,
              name: secret.name,
              currentVersionId: secret.currentVersionId,
            },
          ]
        : [],
  );

  const recordDelivery = useCallback(
    (secretId: string, delivery: SandboxSecretDelivery): void => {
      setFailedDeliveries((prior) =>
        withMember(prior, secretId, delivery.failed > 0),
      );
    },
    [],
  );
  const clearDeliveryFailed = useCallback((secretId: string): void => {
    setFailedDeliveries((prior) => withMember(prior, secretId, false));
  }, []);
  const onRowPanelOpenChange = useCallback(
    (secretId: string, open: boolean): void => {
      setRowPanelsOpen((prior) => withMember(prior, secretId, open));
    },
    [],
  );
  const showNotice = useCallback((secretId: string, text: string): void => {
    setNotice({ secretId, text });
  }, []);
  const dismissNotice = useCallback((): void => setNotice(null), []);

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
      showHeaderAdd ? <AddSecretButton onClick={openInlineAdd} /> : null,
    );
    return () => onHeaderActionChange(null);
  }, [onHeaderActionChange, openInlineAdd, showHeaderAdd]);

  const createValue = async (input: {
    readonly name: string;
    readonly value: string;
    readonly destinationPatterns: readonly string[];
  }): Promise<void> => {
    setNotice(null);
    submittedValue.set(input.value);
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
      return;
    } finally {
      submittedValue.clear();
    }
    if (outcome.kind !== "created") {
      const listedName = secrets.some((secret) => secret.name === input.name);
      setEditorProblem(createProblem(outcome, input.name, listedName));
      return;
    }
    closeInlineAdd();
    recordDelivery(outcome.secretId, outcome.delivery);
    showNotice(
      outcome.secretId,
      secretSavedNotice(input.name, props.configurationName),
    );
  };

  return (
    <section className="flex flex-col gap-3" data-testid="secrets-page">
      {props.readFailure}
      {inlineAdding ? (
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
            onReplaceValue={(input) => {
              setNotice(null);
              inlineReplace.replace(input, () => {
                closeInlineAdd();
                showNotice(
                  input.secretId,
                  secretReplacedNotice(
                    input.secretName,
                    props.configurationName,
                  ),
                );
              });
            }}
            onSwitchToReplace={(entry) => {
              setEditorProblem(null);
              setEditorMode({
                kind: "replace",
                secretId: entry.secretId,
                secretName: entry.name,
                expectedVersionId: entry.currentVersionId,
              });
            }}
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
              accessStale={props.accessStale}
              onRefreshAccess={props.onRefreshAccess}
              client={props.client}
              configurationName={props.configurationName}
              networkPolicy={props.networkPolicy}
              notice={notice?.secretId === secret.secretId ? notice.text : null}
              deliveryFailed={failedDeliveries.has(secret.secretId)}
              onNotice={showNotice}
              onDismissNotice={dismissNotice}
              onDelivery={recordDelivery}
              onDeliverySuperseded={clearDeliveryFailed}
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
    </section>
  );
}
