import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { AuthnSecretsReplaceValueResponse } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  AddSecretDialog,
  type SecretPrefill,
} from "@/components/settings/secrets/add-secret-dialog";
import { RemovedSecretRow } from "@/components/settings/secrets/removed-secret-row";
import { SecretRow } from "@/components/settings/secrets/secret-row";
import { SecretScopedSettingsRow } from "@/components/settings/secrets/secret-scoped-settings-row";
import {
  SecretInlineEditor,
  type ExistingSecretLookupEntry,
  type SecretEditorProblem,
  type SecretInlineEditorMode,
  type SecretInlineEditorProps,
} from "@/components/settings/secrets/secret-inline-editor";
import type { SecretInlineEditorEnvironmentCreateContext } from "@/components/settings/secrets/secret-inline-editor-environment-draft";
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
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import {
  PERSONAL_SECRETS_READ_FAILED,
  SECRETS_ADD_LABEL,
  SECRETS_INLINE_ADD_LABEL,
  SECRET_REPLACE_UNCONFIRMED,
  SECRET_SAVED_UNBOUND_NOTICE,
  secretCreateUnconfirmedMessage,
  secretSavedEnvironmentNotice,
  secretSavedWithExistingRuleNotice,
} from "@/lib/sandboxes/secrets-page-copy";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import {
  useEnvironmentSecretsCapabilitiesQuery,
  useEnvironmentSecretsScopedMetadataQuery,
  useEnvironmentSecretValueCreateMutation,
  UNSUPPORTED_SECRETS_CAPABILITIES,
  type SecretAccessMode,
  type SecretApprovedCoverageRule,
  type SecretScopedRowMetadata,
  type SecretsCapabilitiesView,
  type SecretValueCreateDispatchInput,
  type SecretValueCreateOutcome,
} from "@/hooks/environment/team/use-secret-scoped-access";
import { useEnvironmentSecretsReplaceValueMutation } from "@/hooks/environment/team/use-secret-value-mutations";
import { replaceOutcome } from "@/lib/sandboxes/secret-replace-outcome";

type SecretsList = ResponseOfMethod<
  HostRpcRegistry,
  "environment.secrets.list"
>;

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

function readFailureText(personal: boolean, configurationName: string): string {
  if (personal) return PERSONAL_SECRETS_READ_FAILED;
  return `Couldn't read ${configurationName}'s secrets.`;
}

function outcomeToProblem(
  outcome: SecretValueCreateOutcome,
  name: string,
): SecretEditorProblem | null {
  if (outcome.kind === "duplicate") {
    return {
      kind: "duplicate",
      message: outcome.message,
      existingName: name,
      existingSecretId: outcome.existingSecretId,
      existingVersionId: outcome.existingVersionId,
    };
  }
  if (outcome.kind === "refused") {
    return {
      kind: "validation",
      field: null,
      message: outcome.message,
    };
  }
  return null;
}

function makeOperationId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `op-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function emptyCreateDispatchInput(): SecretValueCreateDispatchInput {
  return {
    name: "",
    value: "",
    operationId: makeOperationId(),
    templateId: null,
    templateRevision: null,
    patterns: [],
    createMode: "legacy",
  };
}

function mergeExistingSecretEntries(
  secrets: SecretsList["secrets"] | null,
  supplemental: readonly ExistingSecretLookupEntry[],
): readonly ExistingSecretLookupEntry[] {
  const byId = new Map<string, ExistingSecretLookupEntry>();
  if (secrets !== null) {
    for (const secret of secrets) {
      byId.set(secret.secretId, {
        secretId: secret.secretId,
        name: secret.name,
        currentVersionId: secret.currentVersionId,
        sandboxLabel: null,
        hasFixedDestinations: secret.destinations.length > 0,
      });
    }
  }
  for (const entry of supplemental) {
    const prior = byId.get(entry.secretId);
    if (prior === undefined) {
      byId.set(entry.secretId, entry);
      continue;
    }
    byId.set(entry.secretId, {
      ...entry,
      ...prior,
      name: entry.name.length > 0 ? entry.name : prior.name,
      currentVersionId: prior.currentVersionId ?? entry.currentVersionId,
    });
  }
  return [...byId.values()];
}

function pageShowInlineAdd(input: {
  readonly secretsEditorUx: boolean;
  readonly canEdit: boolean;
  readonly secrets: SecretsList["secrets"] | null;
  readonly emptyList: boolean;
  readonly inlineAdding: boolean;
}): boolean {
  return (
    input.secretsEditorUx &&
    input.canEdit &&
    input.secrets !== null &&
    (input.emptyList || input.inlineAdding)
  );
}

function pageShowHeaderAdd(input: {
  readonly secretsEditorUx: boolean;
  readonly canEdit: boolean;
  readonly secrets: SecretsList["secrets"] | null;
  readonly emptyList: boolean;
  readonly showInlineAdd: boolean;
  readonly rowPanelsOpenCount: number;
}): boolean {
  return (
    input.secretsEditorUx &&
    input.canEdit &&
    input.secrets !== null &&
    !input.emptyList &&
    !input.showInlineAdd &&
    input.rowPanelsOpenCount === 0
  );
}

function pageSavedListSecrets(input: {
  readonly canEdit: boolean;
  readonly secrets: SecretsList["secrets"] | null;
  readonly secretsEditorUx: boolean;
  readonly twoFieldUx: boolean;
  readonly removingCount: number;
}): SecretsList["secrets"] | null {
  if (!input.canEdit || input.secrets === null) return null;
  if (
    input.secrets.length > 0 ||
    (!input.secretsEditorUx && input.removingCount > 0)
  ) {
    return input.secrets;
  }
  return null;
}

type SecretsPageListGatesInput = {
  readonly canEdit: boolean;
  readonly secretsEditorUx: boolean;
  readonly twoFieldUx: boolean;
  readonly secrets: SecretsList["secrets"] | null;
  readonly removingCount: number;
  readonly emptyList: boolean;
  readonly inlineAdding: boolean;
  readonly rowPanelsOpenCount: number;
  readonly usesShellHeaderAdd: boolean;
};

type SecretsPageListGates = {
  readonly showInlineAdd: boolean;
  readonly showHeaderAdd: boolean;
  readonly showLegacyEmpty: boolean;
  readonly showViewerNameList: boolean;
  readonly savedListSecrets: SecretsList["secrets"] | null;
  readonly showRemovedDisclosure: boolean;
  readonly showLegacyFooterAdd: boolean;
  readonly showFallbackFooterAdd: boolean;
};

function deriveSecretsPageListGates(
  input: SecretsPageListGatesInput,
): SecretsPageListGates {
  const showInlineAdd = pageShowInlineAdd({
    secretsEditorUx: input.secretsEditorUx,
    canEdit: input.canEdit,
    secrets: input.secrets,
    emptyList: input.emptyList,
    inlineAdding: input.inlineAdding,
  });
  const showHeaderAdd = pageShowHeaderAdd({
    secretsEditorUx: input.secretsEditorUx,
    canEdit: input.canEdit,
    secrets: input.secrets,
    emptyList: input.emptyList,
    showInlineAdd,
    rowPanelsOpenCount: input.rowPanelsOpenCount,
  });
  const savedListSecrets = pageSavedListSecrets({
    canEdit: input.canEdit,
    secrets: input.secrets,
    secretsEditorUx: input.secretsEditorUx,
    twoFieldUx: input.twoFieldUx,
    removingCount: input.removingCount,
  });
  const showLegacyEmpty =
    input.canEdit &&
    input.secrets !== null &&
    input.emptyList &&
    !input.secretsEditorUx;
  const showViewerNameList = input.secrets !== null && !input.canEdit;
  const showRemovedDisclosure =
    input.canEdit && input.secretsEditorUx && input.removingCount > 0;
  const showLegacyFooterAdd =
    input.canEdit && input.secrets !== null && !input.secretsEditorUx;
  const showFallbackFooterAdd =
    input.canEdit &&
    input.secretsEditorUx &&
    input.secrets !== null &&
    !input.emptyList &&
    input.usesShellHeaderAdd;
  return {
    showInlineAdd,
    showHeaderAdd,
    showLegacyEmpty,
    showViewerNameList,
    savedListSecrets,
    showRemovedDisclosure,
    showLegacyFooterAdd,
    showFallbackFooterAdd,
  };
}

function SecretsPageAddFooter(props: {
  readonly showLegacyFooterAdd: boolean;
  readonly showFallbackFooterAdd: boolean;
  readonly fallbackAddDisabled: boolean;
  readonly onLegacyAdd: () => void;
  readonly onFallbackInlineAdd: () => void;
}): ReactNode {
  return (
    <>
      {props.showLegacyFooterAdd ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="self-start"
          onClick={props.onLegacyAdd}
          data-testid="secrets-add"
        >
          <Plus className="size-3.5" aria-hidden />
          {SECRETS_ADD_LABEL}
        </Button>
      ) : null}
      {props.showFallbackFooterAdd ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="self-start"
          onClick={props.onFallbackInlineAdd}
          disabled={props.fallbackAddDisabled}
          data-testid="secrets-add"
        >
          <Plus className="size-3.5" aria-hidden />
          {SECRETS_INLINE_ADD_LABEL}
        </Button>
      ) : null}
    </>
  );
}

function savedSecretNoticeText(
  configurationName: string,
  name: string,
  outcome: Extract<SecretValueCreateOutcome, { kind: "created" }>,
): string {
  if (outcome.accessMode === "environment") {
    return secretSavedEnvironmentNotice({
      name,
      configurationName,
      status: outcome.status,
      patterns: outcome.patterns,
    });
  }
  if (outcome.status === "saved_only" || outcome.accessMode === "deferred") {
    return SECRET_SAVED_UNBOUND_NOTICE;
  }
  if (outcome.hostName !== null) {
    return secretSavedWithExistingRuleNotice({
      name,
      configurationName,
      sandboxLabel: outcome.hostName,
      status: outcome.status,
    });
  }
  return SECRET_SAVED_UNBOUND_NOTICE;
}

function mergeRowPanelOpenSet(
  prior: ReadonlySet<string>,
  secretId: string,
  open: boolean,
): ReadonlySet<string> {
  const next = new Set(prior);
  if (open) next.add(secretId);
  else next.delete(secretId);
  if (next.size === prior.size && [...next].every((id) => prior.has(id))) {
    return prior;
  }
  return next;
}

function applyPageDuplicateCreate(input: {
  readonly outcome: Extract<SecretValueCreateOutcome, { kind: "duplicate" }>;
  readonly name: string;
  readonly accessModeOf: (secretId: string) => SecretAccessMode | null;
  readonly setSupplementalSecrets: Dispatch<
    SetStateAction<readonly ExistingSecretLookupEntry[]>
  >;
  readonly setEditorProblem: (problem: SecretEditorProblem | null) => void;
  readonly setInlineEditorMode: (mode: SecretInlineEditorMode) => void;
}): void {
  const existingSecretId = input.outcome.existingSecretId;
  if (existingSecretId === null) return;
  const supplemental: ExistingSecretLookupEntry = {
    secretId: existingSecretId,
    name: input.name,
    currentVersionId: input.outcome.existingVersionId,
    sandboxLabel: null,
    hasFixedDestinations: false,
  };
  input.setSupplementalSecrets((prior) => {
    if (prior.some((entry) => entry.secretId === existingSecretId)) {
      return prior;
    }
    return [...prior, supplemental];
  });
  input.setEditorProblem(null);
  input.setInlineEditorMode({
    kind: "replace",
    secretId: existingSecretId,
    secretName: input.name,
    expectedVersionId: input.outcome.existingVersionId,
    sandboxLabel: null,
    accessMode: input.accessModeOf(existingSecretId),
    hasFixedDestinations: false,
  });
}

async function runSecretsPageCreateValue(
  input: {
    readonly name: string;
    readonly value: string;
    readonly operationId: string;
    readonly approvedRule: SecretApprovedCoverageRule | null;
    readonly patterns?: readonly string[];
    readonly createMode: SecretValueCreateDispatchInput["createMode"];
  },
  deps: {
    readonly prepareCreateInput: (
      draft: SecretValueCreateDispatchInput,
    ) => void;
    readonly clearCreateDispatch: () => void;
    readonly mutate: () => Promise<SecretValueCreateOutcome>;
    readonly configurationName: string;
    readonly closeInlineAdd: () => void;
    readonly setNoticeSecretId: (id: string) => void;
    readonly setNoticeText: (text: string) => void;
    readonly setSupplementalSecrets: Dispatch<
      SetStateAction<readonly ExistingSecretLookupEntry[]>
    >;
    readonly setEditorProblem: (problem: SecretEditorProblem | null) => void;
    readonly setInlineEditorMode: (mode: SecretInlineEditorMode) => void;
    readonly reread: () => void;
    readonly accessModeOf: (secretId: string) => SecretAccessMode | null;
  },
): Promise<void> {
  deps.prepareCreateInput({
    name: input.name,
    value: input.value,
    operationId: input.operationId,
    templateId: input.approvedRule?.templateId ?? null,
    templateRevision: input.approvedRule?.templateRevision ?? null,
    patterns: input.patterns ?? [],
    createMode: input.createMode,
  });
  let outcome: SecretValueCreateOutcome;
  try {
    outcome = await deps.mutate();
  } catch {
    // The create may have landed. An unchanged retry reuses its operationId, so
    // the server replays that receipt instead of saving a second copy.
    deps.setEditorProblem({
      kind: "validation",
      field: null,
      message: secretCreateUnconfirmedMessage(input.name),
    });
    deps.reread();
    return;
  } finally {
    deps.clearCreateDispatch();
  }
  if (outcome.kind === "created") {
    deps.closeInlineAdd();
    deps.setNoticeSecretId(outcome.secretId);
    deps.setNoticeText(
      savedSecretNoticeText(deps.configurationName, input.name, outcome),
    );
    deps.reread();
    return;
  }
  if (outcome.kind === "duplicate") {
    applyPageDuplicateCreate({
      outcome,
      name: input.name,
      accessModeOf: deps.accessModeOf,
      setSupplementalSecrets: deps.setSupplementalSecrets,
      setEditorProblem: deps.setEditorProblem,
      setInlineEditorMode: deps.setInlineEditorMode,
    });
    return;
  }
  const problem = outcomeToProblem(outcome, input.name);
  if (problem !== null) deps.setEditorProblem(problem);
}

async function runSecretsPageInlineReplace(
  input: {
    readonly secretId: string;
    readonly secretName: string;
    readonly expectedVersionId: string;
    readonly value: string;
  },
  deps: {
    readonly setEditorProblem: (problem: SecretEditorProblem | null) => void;
    readonly setInlineReplaceDraft: (value: string) => void;
    readonly mutate: (request: {
      readonly secretId: string;
      readonly expectedVersionId: string;
    }) => Promise<AuthnSecretsReplaceValueResponse>;
    readonly emptyList: boolean;
    readonly resetInlineCreateDraft: () => void;
    readonly closeInlineAdd: () => void;
    readonly setInlineEditorMode: (mode: SecretInlineEditorMode) => void;
    readonly setNoticeSecretId: (id: string) => void;
    readonly setNoticeText: (text: string) => void;
    readonly reread: () => void;
    readonly refreshReplaceMode: (secretId: string) => void;
  },
): Promise<void> {
  if (input.expectedVersionId.length === 0) {
    deps.setEditorProblem({
      kind: "validation",
      field: null,
      message: "Couldn't read this secret's current version.",
    });
    return;
  }
  deps.setInlineReplaceDraft(input.value);
  let answer: AuthnSecretsReplaceValueResponse;
  try {
    answer = await deps.mutate({
      secretId: input.secretId,
      expectedVersionId: input.expectedVersionId,
    });
  } catch {
    // The replacement may have landed. The editor keeps its pinned version, so
    // a retry after a landed write answers stale instead of writing again.
    deps.setEditorProblem({
      kind: "validation",
      field: null,
      message: SECRET_REPLACE_UNCONFIRMED,
    });
    deps.reread();
    return;
  } finally {
    deps.setInlineReplaceDraft("");
  }
  const resolved = replaceOutcome(answer);
  if (resolved.kind === "accepted") {
    deps.setEditorProblem(null);
    deps.setInlineEditorMode({ kind: "add" });
    if (deps.emptyList) deps.resetInlineCreateDraft();
    else deps.closeInlineAdd();
    deps.setNoticeSecretId(input.secretId);
    deps.setNoticeText(`${input.secretName} updated.`);
    deps.reread();
    return;
  }
  deps.setEditorProblem({
    kind: "validation",
    field: null,
    message: resolved.text,
  });
  if (resolved.reread) {
    deps.reread();
    deps.refreshReplaceMode(input.secretId);
  }
}

function SecretsReadFailureBanner(props: {
  readonly personal: boolean;
  readonly configurationName: string;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
      data-testid="secrets-page-error"
    >
      <span className="min-w-0 max-w-[72ch]">
        {readFailureText(props.personal, props.configurationName)}
      </span>
      <Button type="button" size="sm" variant="ghost" onClick={props.onRetry}>
        Retry
      </Button>
    </div>
  );
}

function SecretsSavedListSection(props: {
  readonly secretsEditorUx: boolean;
  readonly secrets: SecretsList["secrets"];
  readonly removing: SecretsList["removed"];
  readonly configurationClient: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly hostName: (hostId: string) => string;
  readonly onChanged: () => void;
  readonly capabilitiesView: SecretsCapabilitiesView;
  readonly scopedMetadata:
    | ReadonlyMap<string, SecretScopedRowMetadata>
    | undefined;
  readonly scopedMetadataExpected: boolean;
  readonly existingSecrets: readonly ExistingSecretLookupEntry[];
  readonly configurationName: string;
  readonly noticeSecretId: string | null;
  readonly noticeText: string | null;
  readonly onDismissNotice: () => void;
  readonly onRowPanelOpenChange: (secretId: string, open: boolean) => void;
}): ReactNode {
  return (
    <section className="flex flex-col" aria-label="Saved secrets">
      {props.secretsEditorUx && props.secrets.length > 0 ? (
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
      ) : null}
      <ul className="flex flex-col" data-testid="secrets-list">
        {props.secrets.map((secret) =>
          props.secretsEditorUx ? (
            <SecretScopedSettingsRow
              key={secret.secretId}
              secret={secret}
              client={props.configurationClient}
              hostId={props.hostId}
              hostName={props.hostName}
              onChanged={props.onChanged}
              capabilities={props.capabilitiesView}
              scopedMetadata={
                props.scopedMetadata === undefined
                  ? undefined
                  : props.scopedMetadata.get(secret.secretId)
              }
              scopedMetadataExpected={props.scopedMetadataExpected}
              existingSecrets={props.existingSecrets}
              configurationName={props.configurationName}
              approvedRules={props.capabilitiesView.approvedRules}
              pendingNotice={
                props.noticeSecretId === secret.secretId
                  ? props.noticeText
                  : null
              }
              onDismissNotice={props.onDismissNotice}
              onRowPanelOpenChange={props.onRowPanelOpenChange}
            />
          ) : (
            <SecretRow
              key={secret.secretId}
              secret={secret}
              client={props.configurationClient}
              hostId={props.hostId}
              hostName={props.hostName}
              onChanged={props.onChanged}
            />
          ),
        )}
        {!props.secretsEditorUx
          ? props.removing.map((entry) => (
              <RemovedSecretRow
                key={entry.id}
                removed={entry}
                client={props.configurationClient}
                hostId={props.hostId}
                hostName={props.hostName}
                onChanged={props.onChanged}
              />
            ))
          : null}
      </ul>
    </section>
  );
}

function SecretsRemovedDisclosure(props: {
  readonly removing: SecretsList["removed"];
  readonly configurationClient: HostClient<HostRpcRegistry>;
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
        Removed secrets ({props.removing.length})
      </summary>
      <ul className="mt-2 flex flex-col">
        {props.removing.map((entry) => (
          <RemovedSecretRow
            key={entry.id}
            removed={entry}
            client={props.configurationClient}
            hostId={props.hostId}
            hostName={props.hostName}
            onChanged={props.onChanged}
          />
        ))}
      </ul>
    </details>
  );
}

function SecretsPageMainContent(props: {
  readonly readFailed: boolean;
  readonly personal: boolean;
  readonly configurationName: string;
  readonly onReadRetry: () => void;
  readonly gates: SecretsPageListGates;
  readonly emptyText: string;
  readonly secrets: SecretsList["secrets"] | null;
  readonly removing: SecretsList["removed"];
  readonly fallbackAddDisabled: boolean;
  readonly inlineAddBlock: ReactNode;
  readonly savedList: ReactNode;
  readonly removedDisclosure: ReactNode;
  readonly onLegacyAdd: () => void;
  readonly onFallbackInlineAdd: () => void;
  readonly dialogs: ReactNode;
}): ReactNode {
  return (
    <section className="flex flex-col gap-3" data-testid="secrets-page">
      {props.readFailed ? (
        <SecretsReadFailureBanner
          personal={props.personal}
          configurationName={props.configurationName}
          onRetry={props.onReadRetry}
        />
      ) : null}

      {props.gates.showInlineAdd ? props.inlineAddBlock : null}

      {props.gates.showLegacyEmpty ? (
        <p
          className="max-w-[72ch] text-ui-sm text-muted-foreground"
          data-testid="secrets-empty"
        >
          {props.emptyText}
        </p>
      ) : null}

      {props.gates.showViewerNameList && props.secrets !== null ? (
        <TeamSecretNames
          secrets={[
            ...props.secrets.map((secret) => ({
              id: secret.secretId,
              name: secret.name,
              revoked: secret.revoked,
            })),
            ...props.removing.map((entry) => ({
              id: entry.id,
              name: entry.name,
              revoked: true,
            })),
          ]}
        />
      ) : null}

      {props.savedList}

      {props.removedDisclosure}

      <SecretsPageAddFooter
        showLegacyFooterAdd={props.gates.showLegacyFooterAdd}
        showFallbackFooterAdd={props.gates.showFallbackFooterAdd}
        fallbackAddDisabled={props.fallbackAddDisabled}
        onLegacyAdd={props.onLegacyAdd}
        onFallbackInlineAdd={props.onFallbackInlineAdd}
      />

      {props.dialogs}
    </section>
  );
}

function SecretsPageDialogs(props: {
  readonly canEdit: boolean;
  readonly secretsEditorUx: boolean;
  readonly viewerId: string | null;
  readonly configurationKey: string;
  readonly adding: boolean;
  readonly intakeOpen: boolean;
  readonly intakePrefill: SecretPrefill | null;
  readonly configurationClient: HostClient<HostRpcRegistry>;
  readonly onAddingOpenChange: (open: boolean) => void;
  readonly onIntakeClosed: () => void;
}): ReactNode {
  return (
    <>
      {props.canEdit && !props.secretsEditorUx ? (
        <AddSecretDialog
          key={`${props.viewerId}:${props.configurationKey}`}
          open={props.adding}
          prefill={null}
          client={props.configurationClient}
          onOpenChange={props.onAddingOpenChange}
        />
      ) : null}
      {props.canEdit && props.secretsEditorUx ? (
        <AddSecretDialog
          key={`${props.viewerId}:${props.configurationKey}:intake`}
          open={props.intakeOpen}
          initialKind="database"
          prefill={props.intakePrefill}
          client={props.configurationClient}
          onOpenChange={(open) => {
            if (!open) props.onIntakeClosed();
          }}
        />
      ) : null}
    </>
  );
}

export function SecretsPage(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly emptyText: string;
  readonly hostName: (hostId: string) => string;
  readonly onHeaderActionChange?: (action: ReactNode) => void;
}): ReactNode {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [inlineAdding, setInlineAdding] = useState(false);
  const [inlineEditorMode, setInlineEditorMode] =
    useState<SecretInlineEditorMode>({ kind: "add" });
  const [supplementalSecrets, setSupplementalSecrets] = useState<
    readonly ExistingSecretLookupEntry[]
  >([]);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [intakePrefill, setIntakePrefill] = useState<SecretPrefill | null>(
    null,
  );
  const [editorProblem, setEditorProblem] =
    useState<SecretEditorProblem | null>(null);
  const [noticeSecretId, setNoticeSecretId] = useState<string | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [rowPanelsOpen, setRowPanelsOpen] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const createInputRef = useRef(emptyCreateDispatchInput());

  const configurationClient = usePoolTierHostClient(props.client);
  const list = useEnvironmentSecretsQuery(configurationClient);
  const capabilitiesQuery =
    useEnvironmentSecretsCapabilitiesQuery(configurationClient);
  const capabilities = capabilitiesQuery.data;
  const capabilitiesView = capabilities ?? UNSUPPORTED_SECRETS_CAPABILITIES;
  const twoFieldUx = capabilitiesView.twoFieldValues;
  const environmentSecretsUx =
    capabilities !== undefined && capabilitiesView.environmentSecrets;
  const secretsEditorUx =
    capabilities !== undefined && capabilitiesView.inlineEditorUx;
  const scopedUx = twoFieldUx && capabilitiesView.scopedAccess;
  const scopedMetadataEnabled =
    scopedUx ||
    (capabilities !== undefined && capabilitiesView.environmentSecrets);
  const scopedMetadataQuery = useEnvironmentSecretsScopedMetadataQuery(
    configurationClient,
    scopedMetadataEnabled,
  );
  const scopedMetadata = scopedMetadataQuery.data;
  const accessModeOf = (secretId: string): SecretAccessMode | null =>
    scopedMetadata?.get(secretId)?.accessMode ?? null;

  const { retry: retryEnvironment } =
    useSecretsEnvironment(configurationClient);
  const { refetch: refetchList } = list;
  const servingHostId = configurationClient.getActiveHostId();
  const refetch = useCallback(() => {
    if (servingHostId !== null) redialHostForRetry(servingHostId);
    retryEnvironment();
    return refetchList();
  }, [servingHostId, retryEnvironment, refetchList]);
  const read = useBoundedRead({
    isPending: list.isPending,
    isError: list.isError,
    refetch,
  });
  const configurationName = useConfigurationName();
  const inlineEnvironmentCreate: SecretInlineEditorEnvironmentCreateContext | null =
    environmentSecretsUx
      ? {
          environmentLabel: configurationName,
          networkPolicy: capabilitiesView.networkPolicy,
        }
      : null;

  const clearCreateDispatch = useCallback((): void => {
    createInputRef.current = emptyCreateDispatchInput();
  }, []);

  useEffect(() => {
    return () => {
      createInputRef.current = emptyCreateDispatchInput();
    };
  }, []);
  const canEdit = useCanEditConfiguration();
  const source = useConfigurationSource();
  const configurationKey = useConfigurationKey();
  const viewerId = useCloudChatViewerId();

  const valueCreate = useEnvironmentSecretValueCreateMutation(
    configurationClient,
    () => createInputRef.current,
  );
  const inlineReplaceDraftRef = useRef("");
  const inlineReplace = useEnvironmentSecretsReplaceValueMutation(
    configurationClient,
    () => inlineReplaceDraftRef.current,
  );

  const reread = (): void => {
    for (const method of SECRET_READS) {
      void queryClient
        .invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            readServingTierHostId(method, props.hostId, null, null),
            method,
          ),
        })
        .catch(ignoreError);
    }
  };

  const { secrets, removing } = secretRows(list.data);
  const pick = useEnvironmentPick();
  const personal = pick.kind === "personal" || source.kind === "host";

  const existingSecrets = mergeExistingSecretEntries(
    secrets,
    supplementalSecrets,
  );

  const emptyList =
    secrets !== null && secrets.length === 0 && removing.length === 0;

  const listGates = deriveSecretsPageListGates({
    canEdit,
    secretsEditorUx,
    twoFieldUx,
    secrets,
    removingCount: removing.length,
    emptyList,
    inlineAdding,
    rowPanelsOpenCount: rowPanelsOpen.size,
    usesShellHeaderAdd: props.onHeaderActionChange === undefined,
  });

  const openInlineAdd = (): void => {
    setEditorProblem(null);
    setInlineEditorMode({ kind: "add" });
    setInlineAdding(true);
  };

  const onRowPanelOpenChange = useCallback(
    (secretId: string, open: boolean): void => {
      setRowPanelsOpen((prior) => mergeRowPanelOpenSet(prior, secretId, open));
    },
    [],
  );

  const onHeaderActionChangeRef = useRef(props.onHeaderActionChange);
  const openInlineAddRef = useRef(openInlineAdd);

  useEffect(() => {
    onHeaderActionChangeRef.current = props.onHeaderActionChange;
    openInlineAddRef.current = openInlineAdd;
  });

  useEffect(() => {
    const publish = onHeaderActionChangeRef.current;
    if (publish === undefined) return;
    publish(
      listGates.showHeaderAdd ? (
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() => openInlineAddRef.current()}
          data-testid="secrets-add"
        >
          <Plus className="size-3.5" aria-hidden />
          {SECRETS_INLINE_ADD_LABEL}
        </Button>
      ) : null,
    );
    return () => {
      if (onHeaderActionChangeRef.current !== undefined) {
        onHeaderActionChangeRef.current(null);
      }
    };
  }, [listGates.showHeaderAdd]);

  const closeInlineAdd = (): void => {
    setInlineAdding(false);
    setInlineEditorMode({ kind: "add" });
    setEditorProblem(null);
    clearCreateDispatch();
  };

  const handleCreateValue = async (input: {
    readonly name: string;
    readonly value: string;
    readonly operationId: string;
    readonly approvedRule: SecretApprovedCoverageRule | null;
    readonly patterns?: readonly string[];
    readonly createMode: SecretValueCreateDispatchInput["createMode"];
  }): Promise<void> => {
    await runSecretsPageCreateValue(
      {
        name: input.name,
        value: input.value,
        operationId: input.operationId,
        approvedRule: input.approvedRule,
        patterns: input.patterns ?? [],
        createMode: input.createMode,
      },
      {
        prepareCreateInput: (draft) => {
          createInputRef.current = draft;
        },
        clearCreateDispatch,
        mutate: () => valueCreate.mutateAsync(),
        configurationName,
        closeInlineAdd,
        setNoticeSecretId,
        setNoticeText,
        setSupplementalSecrets,
        setEditorProblem,
        setInlineEditorMode,
        reread,
        accessModeOf,
      },
    );
  };

  const switchInlineToReplace = (entry: ExistingSecretLookupEntry): void => {
    setEditorProblem(null);
    setInlineEditorMode({
      kind: "replace",
      secretId: entry.secretId,
      secretName: entry.name,
      expectedVersionId: entry.currentVersionId,
      sandboxLabel: entry.sandboxLabel,
      accessMode: accessModeOf(entry.secretId),
      hasFixedDestinations: entry.hasFixedDestinations,
    });
  };

  const resetInlineCreateDraft = (): void => {
    clearCreateDispatch();
  };

  const handleInlineReplaceValue = async (input: {
    readonly secretId: string;
    readonly secretName: string;
    readonly expectedVersionId: string;
    readonly value: string;
  }): Promise<void> => {
    await runSecretsPageInlineReplace(input, {
      setEditorProblem,
      setInlineReplaceDraft: (value) => {
        inlineReplaceDraftRef.current = value;
      },
      mutate: (request) => inlineReplace.mutateAsync(request),
      emptyList,
      resetInlineCreateDraft,
      closeInlineAdd,
      setInlineEditorMode,
      setNoticeSecretId,
      setNoticeText,
      reread,
      refreshReplaceMode: (secretId) => {
        const refreshed = mergeExistingSecretEntries(
          secrets,
          supplementalSecrets,
        ).find((entry) => entry.secretId === secretId);
        if (refreshed === undefined) return;
        setInlineEditorMode({
          kind: "replace",
          secretId: refreshed.secretId,
          secretName: refreshed.name,
          expectedVersionId: refreshed.currentVersionId,
          sandboxLabel: refreshed.sandboxLabel,
          accessMode: accessModeOf(refreshed.secretId),
          hasFixedDestinations: refreshed.hasFixedDestinations,
        });
      },
    });
  };

  const openDatabaseIntake = (prefill: SecretPrefill): void => {
    setIntakePrefill(prefill);
    setIntakeOpen(true);
  };

  const dismissRowNotice = (): void => {
    setNoticeSecretId(null);
    setNoticeText(null);
  };

  return (
    <SecretsPageMainContent
      readFailed={read.failed}
      personal={personal}
      configurationName={configurationName}
      onReadRetry={read.retry}
      gates={listGates}
      emptyText={props.emptyText}
      secrets={secrets}
      removing={removing}
      fallbackAddDisabled={
        inlineAdding || listGates.showInlineAdd || rowPanelsOpen.size > 0
      }
      onLegacyAdd={() => setAdding(true)}
      onFallbackInlineAdd={openInlineAdd}
      inlineAddBlock={
        <SecretsInlineAddBlock
          configurationName={configurationName}
          approvedRules={capabilitiesView.approvedRules}
          environmentCreate={inlineEnvironmentCreate}
          existingSecrets={existingSecrets}
          editorMode={inlineEditorMode}
          isPending={valueCreate.isPending || inlineReplace.isPending}
          externalProblem={editorProblem}
          onClearProblem={() => setEditorProblem(null)}
          onCreateValue={handleCreateValue}
          onReplaceValue={handleInlineReplaceValue}
          onSwitchToReplace={switchInlineToReplace}
          onOpenDatabaseIntake={openDatabaseIntake}
          onCancel={closeInlineAdd}
          pageEmptyList={emptyList}
        />
      }
      savedList={
        listGates.savedListSecrets !== null ? (
          <SecretsSavedListSection
            secretsEditorUx={secretsEditorUx}
            secrets={listGates.savedListSecrets}
            removing={removing}
            configurationClient={configurationClient}
            hostId={props.hostId}
            hostName={props.hostName}
            onChanged={reread}
            capabilitiesView={capabilitiesView}
            scopedMetadata={scopedMetadata}
            scopedMetadataExpected={scopedMetadataEnabled}
            existingSecrets={existingSecrets}
            configurationName={configurationName}
            noticeSecretId={noticeSecretId}
            noticeText={noticeText}
            onDismissNotice={dismissRowNotice}
            onRowPanelOpenChange={onRowPanelOpenChange}
          />
        ) : null
      }
      removedDisclosure={
        listGates.showRemovedDisclosure ? (
          <SecretsRemovedDisclosure
            removing={removing}
            configurationClient={configurationClient}
            hostId={props.hostId}
            hostName={props.hostName}
            onChanged={reread}
          />
        ) : null
      }
      dialogs={
        <SecretsPageDialogs
          canEdit={canEdit}
          secretsEditorUx={secretsEditorUx}
          viewerId={viewerId}
          configurationKey={configurationKey}
          adding={adding}
          intakeOpen={intakeOpen}
          intakePrefill={intakePrefill}
          configurationClient={configurationClient}
          onAddingOpenChange={setAdding}
          onIntakeClosed={() => {
            setIntakeOpen(false);
            setIntakePrefill(null);
          }}
        />
      }
    />
  );
}

function SecretsInlineAddBlock(props: {
  readonly configurationName: string;
  readonly approvedRules: readonly SecretApprovedCoverageRule[];
  readonly environmentCreate: SecretInlineEditorEnvironmentCreateContext | null;
  readonly existingSecrets: readonly ExistingSecretLookupEntry[];
  readonly editorMode: SecretInlineEditorMode;
  readonly isPending: boolean;
  readonly externalProblem: SecretEditorProblem | null;
  readonly onClearProblem: () => void;
  readonly onCreateValue: SecretInlineEditorProps["onCreateValue"];
  readonly onReplaceValue: (input: {
    readonly secretId: string;
    readonly secretName: string;
    readonly expectedVersionId: string;
    readonly value: string;
  }) => Promise<void>;
  readonly onSwitchToReplace: (entry: ExistingSecretLookupEntry) => void;
  readonly onOpenDatabaseIntake: (prefill: SecretPrefill) => void;
  readonly onCancel: () => void;
  readonly pageEmptyList: boolean;
}): ReactNode {
  return (
    <div
      className="rounded-lg border border-border/60 bg-card/40 px-3 py-3"
      data-testid="secrets-inline-add"
    >
      <SecretInlineEditor
        mode={props.editorMode}
        configurationName={props.configurationName}
        approvedRules={props.approvedRules}
        environmentCreate={props.environmentCreate}
        existingSecrets={props.existingSecrets}
        isPending={props.isPending}
        externalProblem={props.externalProblem}
        onClearExternalProblem={props.onClearProblem}
        onCreateValue={props.onCreateValue}
        onReplaceValue={props.onReplaceValue}
        onSwitchToReplace={props.onSwitchToReplace}
        onOpenDatabaseConnections={(prefill) =>
          props.onOpenDatabaseIntake(prefill)
        }
        onCancel={props.onCancel}
        pageEmptyList={props.pageEmptyList}
      />
    </div>
  );
}
