import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  KeyRound,
  MoreHorizontal,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { AuthnSecretsReplaceValueResponse } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentSecret,
  SecretVerifyResult,
} from "@traycer/protocol/host/environment-schemas";
import { SecretInlineAccessEditor } from "@/components/settings/secrets/secret-inline-access-editor";
import { SecretInlineDeletePanel } from "@/components/settings/secrets/secret-inline-delete-panel";
import {
  SecretInlineEditor,
  type ExistingSecretLookupEntry,
  type SecretEditorProblem,
} from "@/components/settings/secrets/secret-inline-editor";
import { SecretRotationStatus } from "@/components/settings/secrets/secret-rotation-status";
import { SecretVersionsList } from "@/components/settings/secrets/secret-versions-list";
import { useDetailsEnvironmentId } from "@/components/settings/details/use-details-environment-id";
import { useSecretRowActions } from "@/components/settings/secrets/use-secret-row-actions";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SettingsDetailsDialog } from "@/components/settings/details/settings-details-button";
import {
  useEnvironmentSandboxes,
  useEnvironmentSecretAccessQuery,
  useEnvironmentSecretAccessSaveMutation,
  type SecretAccessSaveInput,
  type SecretAccessSaveOutcome,
  type SecretAccessView,
  type SecretScopedHolder,
  type SecretScopedRowMetadata,
  type SecretsCapabilitiesView,
} from "@/hooks/environment/team/use-secret-scoped-access";
import { useEnvironmentSecretsReplaceValueMutation } from "@/hooks/environment/team/use-secret-value-mutations";
import { useSecretMcpServerNames } from "@/hooks/environment/team/use-mcp-servers";
import type { HostRpcRegistry } from "@/lib/host";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import {
  SECRET_REMOVE_IMPACT_CHECKING,
  SECRET_REMOVE_IMPACT_UNKNOWN,
  SECRET_REPLACE_UNCONFIRMED,
  SECRET_REVOKED_LABEL,
  formatSecretUpdatedDate,
  secretEnvironmentDomainSummary,
  secretInlineRemoveImpact,
  secretInlineUsageLine,
  secretUsedByLine,
} from "@/lib/sandboxes/secrets-page-copy";
import {
  secretVerifyLine,
  type SecretVerifyLine,
} from "@/lib/sandboxes/secret-verify-copy";
import { replaceOutcome } from "@/lib/sandboxes/secret-replace-outcome";
import { cn } from "@/lib/utils";

type RowPanel = null | "access" | "replace" | "delete";

const VERIFY_TONE: Readonly<Record<SecretVerifyLine["tone"], string>> = {
  success: "text-success-foreground",
  warning: "text-warning-foreground",
};

function ScopedSecretDetailsControls(props: {
  readonly secret: EnvironmentSecret;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly onChanged: () => void;
  readonly verifying: boolean;
  readonly verifyLine: SecretVerifyLine | null;
  readonly onVerify: () => void;
}): ReactNode {
  return (
    <div
      className="flex flex-col gap-3 py-3"
      data-testid="secret-details-controls"
    >
      <div className="flex flex-col items-start gap-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.verifying}
          onClick={props.onVerify}
          data-testid="secret-row-verify"
        >
          Verify
          {props.verifying ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
        </Button>
        {props.verifyLine === null ? null : (
          <p
            role="status"
            className={cn(
              "max-w-[72ch] text-ui-xs",
              VERIFY_TONE[props.verifyLine.tone],
            )}
            data-testid="secret-verify-line"
          >
            {props.verifyLine.text}
          </p>
        )}
      </div>
      <SecretRotationStatus
        client={props.client}
        secretId={props.secret.secretId}
        kind={props.secret.kind}
      />
      <SecretVersionsList
        secret={props.secret}
        client={props.client}
        hostId={props.hostId}
        onChanged={props.onChanged}
      />
    </div>
  );
}

function makeOperationId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `op-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * The scoped list's row, or a stand-in while it is missing. When that list is
 * expected, a missing row leaves the secret's access unknown, never saved-only:
 * a failed or pending read must not tell Remove that no sandbox uses it.
 */
function metadataOf(
  secret: EnvironmentSecret,
  scoped: SecretScopedRowMetadata | undefined,
  scopedMetadataExpected: boolean,
): SecretScopedRowMetadata {
  if (scoped !== undefined) return scoped;
  const fixed = secret.destinations.length > 0;
  return {
    secretId: secret.secretId,
    accessMode: fixed ? "fixed" : "deferred",
    accessRevision: 0,
    destinationPatterns: [],
    heldBy: [],
    hostId: null,
    hostName: null,
    status: fixed || scopedMetadataExpected ? null : "saved_only",
  };
}

/** The row's list-side state, and whether it waits for the scoped list. */
function scopedRowListState(input: {
  readonly secret: EnvironmentSecret;
  readonly scoped: SecretScopedRowMetadata | undefined;
  readonly scopedMetadataExpected: boolean;
}): {
  readonly metadata: SecretScopedRowMetadata;
  readonly awaitingScopedList: boolean;
  readonly statusUnknownOnList: boolean;
} {
  const metadata = metadataOf(
    input.secret,
    input.scoped,
    input.scopedMetadataExpected,
  );
  // A stand-in waits for the scoped list rather than reading /access per row.
  const awaitingScopedList =
    input.scoped === undefined &&
    input.scopedMetadataExpected &&
    input.secret.destinations.length === 0;
  return {
    metadata,
    awaitingScopedList,
    statusUnknownOnList: metadata.status === null && !awaitingScopedList,
  };
}

/**
 * The /access read while it is at least as new as the canonical list. A closed
 * panel leaves its read cached, and another editor's change reaches the polled
 * list first, so an older version or access revision is discarded.
 */
function currentAccessView(input: {
  readonly accessView: SecretAccessView | undefined;
  readonly secret: EnvironmentSecret;
  readonly scopedMetadata: SecretScopedRowMetadata | undefined;
}): SecretAccessView | undefined {
  const view = input.accessView;
  if (view === undefined) return undefined;
  if (
    input.secret.currentVersionId !== null &&
    view.versionId !== input.secret.currentVersionId
  ) {
    return undefined;
  }
  if (
    input.scopedMetadata !== undefined &&
    view.accessRevision < input.scopedMetadata.accessRevision
  ) {
    return undefined;
  }
  return view;
}

function scopedRowVerifyLine(input: {
  readonly verifyError: Error | null;
  readonly verifyData: SecretVerifyResult | undefined;
  readonly protocol: string;
}): SecretVerifyLine | null {
  if (input.verifyError !== null) {
    return { tone: "warning", text: input.verifyError.message };
  }
  if (input.verifyData === undefined) {
    return null;
  }
  return secretVerifyLine(input.verifyData, input.protocol, "row");
}

function scopedRemoveBlockedMessage(input: {
  readonly versionsError: string | undefined;
  readonly versionsFetching: boolean;
  readonly pinnedRemoveVersionId: string | null;
}): string | null {
  if (input.versionsError !== undefined) {
    return input.versionsError;
  }
  if (input.versionsFetching && input.pinnedRemoveVersionId === null) {
    return "Checking the current version.";
  }
  if (input.pinnedRemoveVersionId === null) {
    return "There is no current version to remove.";
  }
  return null;
}

function holderDisplayLabels(input: {
  readonly heldBy: readonly SecretScopedHolder[];
  readonly sandboxLabelById: (hostId: string | null) => string | null;
  readonly hostName: (hostId: string) => string;
}): readonly string[] {
  return input.heldBy.map((holder) => {
    if (holder.name !== null && holder.name.length > 0) return holder.name;
    const label = input.sandboxLabelById(holder.hostId);
    if (label !== null) return label;
    return input.hostName(holder.hostId);
  });
}

async function saveScopedRowAccess(input: {
  readonly accessView: SecretAccessView | undefined;
  readonly secret: EnvironmentSecret;
  readonly metadata: SecretScopedRowMetadata;
  readonly saveAccess: (
    request: SecretAccessSaveInput,
  ) => Promise<SecretAccessSaveOutcome>;
  readonly refetchAccess: () => void;
  readonly bindHostId: string | null;
  readonly patterns: readonly string[];
  readonly onSaved: () => void;
  readonly onConflict: () => void;
  readonly setAccessError: (message: string | null) => void;
}): Promise<void> {
  const versionId =
    input.accessView?.versionId ?? input.secret.currentVersionId ?? null;
  if (versionId === null) {
    input.setAccessError("Couldn't read this secret's current version.");
    return;
  }
  const revision =
    input.accessView === undefined
      ? input.metadata.accessRevision
      : input.accessView.accessRevision;
  const accessMode = input.accessView?.accessMode ?? input.metadata.accessMode;
  const environmentPolicy = accessMode === "environment";
  try {
    const outcome = await input.saveAccess({
      secretId: input.secret.secretId,
      versionId,
      accessRevision: revision,
      hostId: environmentPolicy ? null : input.bindHostId,
      patterns: input.patterns,
      operationId: makeOperationId(),
      environmentPolicy,
    });
    if (outcome.kind === "saved") {
      input.onSaved();
      return;
    }
    if (outcome.kind === "conflict") {
      input.setAccessError(outcome.message);
      input.onConflict();
      return;
    }
    input.setAccessError(outcome.message);
    input.refetchAccess();
  } catch {
    input.setAccessError("Couldn't save access.");
    input.refetchAccess();
  }
}

async function executeScopedRowReplace(input: {
  readonly replaceDraftRef: { current: string };
  readonly replaceValue: (request: {
    readonly secretId: string;
    readonly expectedVersionId: string;
  }) => Promise<AuthnSecretsReplaceValueResponse>;
  readonly secretId: string;
  readonly expectedVersionId: string;
  readonly value: string;
  readonly setReplaceProblem: (problem: SecretEditorProblem | null) => void;
  readonly onAccepted: () => void;
  readonly onReread: () => void;
}): Promise<void> {
  if (input.expectedVersionId.length === 0) {
    input.setReplaceProblem({
      kind: "validation",
      field: null,
      message: "Couldn't read this secret's current version.",
    });
    return;
  }
  input.replaceDraftRef.current = input.value;
  let answer: AuthnSecretsReplaceValueResponse;
  try {
    answer = await input.replaceValue({
      secretId: input.secretId,
      expectedVersionId: input.expectedVersionId,
    });
  } catch {
    // The replacement may have landed. The panel keeps its pinned version, so
    // a retry after a landed write answers stale instead of writing again.
    input.setReplaceProblem({
      kind: "validation",
      field: null,
      message: SECRET_REPLACE_UNCONFIRMED,
    });
    input.onReread();
    return;
  } finally {
    input.replaceDraftRef.current = "";
  }
  const resolved = replaceOutcome(answer);
  if (resolved.kind === "accepted") {
    input.onAccepted();
    return;
  }
  input.setReplaceProblem({
    kind: "validation",
    field: null,
    message: resolved.text,
  });
  if (resolved.reread) input.onReread();
}

function scopedSecretRowLiClass(panel: RowPanel): string {
  if (panel === "delete") {
    return "border-b border-border/60 py-3 last:border-b-0";
  }
  return "flex flex-col gap-2 border-b border-border/60 py-2 last:border-b-0";
}

function scopedRowRemoveImpact(input: {
  readonly accessKnown: boolean;
  readonly accessCheckFailed: boolean;
  readonly accessMode: SecretScopedRowMetadata["accessMode"];
  readonly holderLabels: readonly string[];
  readonly fixedDestinations: readonly string[];
}): { readonly summary: string; readonly detailLabels: readonly string[] } {
  if (input.accessKnown) {
    return secretInlineRemoveImpact({
      accessMode: input.accessMode,
      holderLabels: input.holderLabels,
      fixedDestinations: input.fixedDestinations,
    });
  }
  return {
    summary: input.accessCheckFailed
      ? SECRET_REMOVE_IMPACT_UNKNOWN
      : SECRET_REMOVE_IMPACT_CHECKING,
    detailLabels: [],
  };
}

function ScopedSecretRowDeleteContent(props: {
  readonly secret: EnvironmentSecret;
  readonly accessMode: SecretScopedRowMetadata["accessMode"];
  readonly holderLabels: readonly string[];
  readonly accessKnown: boolean;
  readonly accessCheckFailed: boolean;
  readonly usedBy: {
    readonly before: string;
    readonly link: string;
    readonly after: string;
  } | null;
  readonly removeBlocked: string | null;
  readonly removeError: string | null;
  readonly isPending: boolean;
  readonly onNavigateConnectors: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const removeImpact = scopedRowRemoveImpact({
    accessKnown: props.accessKnown,
    accessCheckFailed: props.accessCheckFailed,
    accessMode: props.accessMode,
    holderLabels: props.holderLabels,
    fixedDestinations: props.secret.destinations,
  });
  return (
    <SecretInlineDeletePanel
      secretName={props.secret.name}
      impactLine={removeImpact.summary}
      impactHolderLabels={
        removeImpact.detailLabels.length > 1 ? removeImpact.detailLabels : null
      }
      usedBy={
        props.usedBy === null
          ? null
          : {
              before: props.usedBy.before,
              link: props.usedBy.link,
              after: props.usedBy.after,
            }
      }
      blockedReason={props.removeBlocked}
      errorText={props.removeError}
      isPending={props.isPending}
      autoFocusCancel
      onNavigateConnectors={props.onNavigateConnectors}
      onCancel={props.onCancel}
      onConfirm={props.onConfirm}
    />
  );
}

function ScopedSecretRowNotice(props: {
  readonly text: string;
  readonly onDismiss: () => void;
}): ReactNode {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-ui-xs text-foreground"
      data-testid="secret-row-notice"
    >
      <span className="min-w-0 max-w-[72ch]">{props.text}</span>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={props.onDismiss}
        data-testid="secret-row-notice-dismiss"
      >
        Dismiss
      </Button>
    </div>
  );
}

function ScopedSecretRowAccessMenuItem(props: {
  readonly environmentSecrets: boolean;
  readonly scopedAccess: boolean;
  readonly accessActionLabel: string;
  readonly onOpenAccess: () => void;
}): ReactNode {
  if (props.environmentSecrets) {
    return (
      <DropdownMenuItem
        onSelect={props.onOpenAccess}
        data-testid="secret-row-domain-limits"
      >
        <ShieldCheck className="size-3.5" aria-hidden />
        Domain limits
      </DropdownMenuItem>
    );
  }
  if (!props.scopedAccess) return null;
  return (
    <DropdownMenuItem
      onSelect={props.onOpenAccess}
      data-testid="secret-row-manage-access"
    >
      <ShieldCheck className="size-3.5" aria-hidden />
      {props.accessActionLabel}
    </DropdownMenuItem>
  );
}

function ScopedSecretRowPrimaryLine(props: {
  readonly secret: EnvironmentSecret;
  readonly detailsExpanded: boolean;
  readonly needsSetupAccess: boolean;
  readonly accessActionLabel: string;
  readonly removePending: boolean;
  readonly scopedAccess: boolean;
  readonly environmentSecrets: boolean;
  readonly onToggleDetails: () => void;
  readonly onOpenAccess: () => void;
  readonly onOpenReplace: () => void;
  readonly onOpenRemove: () => void;
  readonly onOpenDetailsDialog: () => void;
}): ReactNode {
  return (
    <div className="flex w-full min-w-0 items-center gap-2 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(7ch,max-content)_auto] sm:items-center sm:gap-x-4">
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:min-w-0 sm:flex-none">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-w-0 flex-1 justify-start"
          aria-expanded={props.detailsExpanded}
          aria-label={`Details for ${props.secret.name}`}
          onClick={props.onToggleDetails}
          data-testid="secret-row-name"
        >
          <KeyRound
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="truncate font-mono text-ui-sm text-foreground">
            {props.secret.name}
          </span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              props.detailsExpanded && "rotate-180",
            )}
            aria-hidden
          />
        </Button>
        {props.secret.revoked ? (
          <Badge variant="outline" className="shrink-0">
            {SECRET_REVOKED_LABEL}
          </Badge>
        ) : null}
      </div>

      {props.needsSetupAccess ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          className="shrink-0"
          onClick={props.onOpenAccess}
          data-testid="secret-row-setup-access"
        >
          {props.accessActionLabel}
        </Button>
      ) : (
        <span className="hidden sm:block" aria-hidden />
      )}

      <span className="hidden shrink-0 text-ui-xs text-muted-foreground sm:block sm:justify-self-end">
        <span className="sr-only">Updated </span>
        {formatSecretUpdatedDate(props.secret.updatedAt)}
      </span>

      {props.secret.revoked ? null : (
        <div className="shrink-0 sm:justify-self-end">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 shrink-0"
                aria-label={`Actions for ${props.secret.name}`}
                data-testid="secret-row-menu"
              >
                <MoreHorizontal className="size-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              {props.secret.currentVersionId !== null ? (
                <DropdownMenuItem
                  onSelect={props.onOpenReplace}
                  data-testid="secret-row-replace"
                >
                  <RefreshCw className="size-3.5" aria-hidden />
                  Replace value
                </DropdownMenuItem>
              ) : null}
              <ScopedSecretRowAccessMenuItem
                environmentSecrets={props.environmentSecrets}
                scopedAccess={props.scopedAccess}
                accessActionLabel={props.accessActionLabel}
                onOpenAccess={props.onOpenAccess}
              />
              <DropdownMenuItem
                disabled={props.removePending}
                onSelect={props.onOpenRemove}
                data-testid="secret-row-remove"
              >
                <Trash2 className="size-3.5" aria-hidden />
                Remove
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={props.onOpenDetailsDialog}
                data-testid="secret-row-details"
              >
                Details
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );
}

function ScopedSecretRowExpandedSection(props: {
  readonly usageLine: string;
  readonly scopedAccess: boolean;
  readonly environmentSecrets: boolean;
  readonly domainSummary: string | null;
  readonly secretRevoked: boolean;
  readonly accessActionLabel: string;
  readonly onOpenAccess: () => void;
}): ReactNode {
  return (
    <div
      className="flex flex-col gap-2 pb-1 pl-1"
      data-testid="secret-row-expanded"
    >
      <span
        className="font-mono text-ui-xs text-muted-foreground"
        data-testid="secret-row-masked-value"
      >
        ••••••••
      </span>
      <p
        className="max-w-[72ch] text-ui-xs text-muted-foreground"
        data-testid="secret-row-usage"
      >
        {props.usageLine}
      </p>
      {props.domainSummary !== null ? (
        <p
          className="max-w-[72ch] text-ui-xs text-muted-foreground"
          data-testid="secret-row-domain-summary"
        >
          {props.domainSummary}
        </p>
      ) : null}
      {props.scopedAccess &&
      !props.environmentSecrets &&
      !props.secretRevoked ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          className="self-start"
          onClick={props.onOpenAccess}
          data-testid="secret-row-expanded-manage-access"
        >
          <ShieldCheck className="size-3.5" aria-hidden />
          {props.accessActionLabel}
        </Button>
      ) : null}
    </div>
  );
}

type ScopedRowDerivedContext = {
  readonly accessMode: SecretScopedRowMetadata["accessMode"];
  readonly patterns: readonly string[];
  readonly boundHostId: string | null;
  readonly holderLabels: readonly string[];
  readonly boundSandboxLabel: string | null;
  readonly resolvedStatus: SecretScopedRowMetadata["status"];
  readonly usageLine: string;
  readonly accessActionLabel: string;
  readonly needsSetupAccess: boolean;
};

function accessActionLabelForStatus(
  status: SecretScopedRowMetadata["status"],
): string {
  if (status === "saved_only" || status === "failed") return "Set up access";
  return "Manage access";
}

function scopedRowNeedsSetupAccess(
  scopedAccess: boolean,
  accessMode: SecretScopedRowMetadata["accessMode"],
  secretRevoked: boolean,
  status: SecretScopedRowMetadata["status"],
): boolean {
  if (accessMode === "environment") return false;
  return (
    scopedAccess &&
    !secretRevoked &&
    (status === "saved_only" || status === "failed")
  );
}

function scopedRowPatterns(
  accessView: SecretAccessView | undefined,
  metadata: SecretScopedRowMetadata,
): readonly string[] {
  if (accessView === undefined) return metadata.destinationPatterns;
  return accessView.patterns;
}

function deriveScopedRowContext(input: {
  readonly accessView: SecretAccessView | undefined;
  readonly metadata: SecretScopedRowMetadata;
  readonly secret: EnvironmentSecret;
  readonly capabilities: SecretsCapabilitiesView;
  readonly sandboxLabelById: (hostId: string | null) => string | null;
  readonly hostName: (hostId: string) => string;
}): ScopedRowDerivedContext {
  const accessMode = input.accessView?.accessMode ?? input.metadata.accessMode;
  const patterns = scopedRowPatterns(input.accessView, input.metadata);
  const boundHostId = input.accessView?.hostId ?? input.metadata.hostId;
  const heldBy = input.accessView?.heldBy ?? input.metadata.heldBy;
  const holderLabels = holderDisplayLabels({
    heldBy,
    sandboxLabelById: input.sandboxLabelById,
    hostName: input.hostName,
  });
  const boundSandboxLabel =
    input.accessView?.hostName ??
    input.metadata.hostName ??
    input.sandboxLabelById(boundHostId);
  const resolvedStatus = input.accessView?.status ?? input.metadata.status;
  const usageLine = secretInlineUsageLine({
    accessMode,
    status: resolvedStatus,
    sandboxLabel: boundSandboxLabel,
    sandboxLabels: holderLabels.length > 0 ? holderLabels : undefined,
    patterns,
    fixedDestinations: input.secret.destinations,
  });
  const accessActionLabel = accessActionLabelForStatus(resolvedStatus);
  const needsSetupAccess = scopedRowNeedsSetupAccess(
    input.capabilities.scopedAccess,
    accessMode,
    input.secret.revoked,
    resolvedStatus,
  );
  return {
    accessMode,
    patterns,
    boundHostId,
    holderLabels,
    boundSandboxLabel,
    resolvedStatus,
    usageLine,
    accessActionLabel,
    needsSetupAccess,
  };
}

function scopedRowAccessQueryEnabled(input: {
  readonly panel: RowPanel;
  readonly shouldPollAccess: boolean;
  readonly statusUnknownOnList: boolean;
}): boolean {
  return (
    input.panel === "access" ||
    input.panel === "replace" ||
    input.panel === "delete" ||
    input.shouldPollAccess ||
    input.statusUnknownOnList
  );
}

function ScopedSecretRowAccessPanel(props: {
  readonly secret: EnvironmentSecret;
  readonly accessMode: SecretScopedRowMetadata["accessMode"];
  readonly accessView: SecretAccessView | undefined;
  readonly scopedAccess: boolean;
  readonly environmentDomainLimits: boolean;
  readonly networkPolicy: SecretsCapabilitiesView["networkPolicy"];
  readonly configurationName: string;
  readonly boundHostId: string | null;
  readonly boundSandboxLabel: string | null;
  readonly patterns: readonly string[];
  readonly sandboxes: readonly {
    readonly hostId: string;
    readonly label: string;
  }[];
  readonly accessPending: boolean;
  readonly accessSavePending: boolean;
  readonly accessError: string | null;
  readonly onSaveAccess: (input: {
    readonly hostId: string | null;
    readonly patterns: readonly string[];
  }) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const isLoadingAccess = props.accessPending && props.accessView === undefined;
  return (
    <div
      className="rounded-lg border border-border/60 bg-card/40 px-3 py-3"
      data-testid="secret-row-access-panel"
    >
      <SecretInlineAccessEditor
        secretName={props.secret.name}
        accessMode={props.accessMode}
        editable={props.accessView?.editable ?? props.accessMode !== "fixed"}
        environmentDomainLimits={props.environmentDomainLimits}
        networkPolicy={props.networkPolicy}
        capabilitiesLoaded
        configurationName={props.configurationName}
        canManageScopedAccess={props.scopedAccess}
        boundHostId={props.boundHostId}
        boundSandboxLabel={props.boundSandboxLabel}
        savedPatterns={props.patterns}
        fixedDestinations={props.secret.destinations}
        sandboxes={props.sandboxes}
        isLoadingAccess={isLoadingAccess}
        isSaving={props.accessSavePending}
        errorText={props.accessError}
        onSaveAccess={props.onSaveAccess}
        onCancel={props.onCancel}
      />
    </div>
  );
}

type ScopedSandboxes = readonly {
  readonly hostId: string;
  readonly label: string;
}[];

function ScopedSecretRowActiveContent(props: {
  readonly secret: EnvironmentSecret;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly capabilities: SecretsCapabilitiesView;
  readonly configurationName: string;
  readonly approvedRules: SecretsCapabilitiesView["approvedRules"];
  readonly existingSecrets: readonly ExistingSecretLookupEntry[];
  readonly pendingNotice: string | null;
  readonly onDismissNotice: () => void;
  readonly onChanged: () => void;
  readonly detailsSubject: {
    readonly environmentId: string;
    readonly kind: "secret";
    readonly key: string;
  } | null;
  readonly detailsExpanded: boolean;
  readonly detailsOpen: boolean;
  readonly onDetailsExpandedChange: (open: boolean) => void;
  readonly onDetailsOpenChange: (open: boolean) => void;
  readonly panel: RowPanel;
  readonly context: ScopedRowDerivedContext;
  readonly verifyPending: boolean;
  readonly verifyLine: SecretVerifyLine | null;
  readonly removePending: boolean;
  readonly accessView: SecretAccessView | undefined;
  readonly sandboxes: ScopedSandboxes;
  readonly accessPending: boolean;
  readonly accessSavePending: boolean;
  readonly accessError: string | null;
  readonly onSaveAccess: (input: {
    readonly hostId: string | null;
    readonly patterns: readonly string[];
  }) => void;
  readonly onClosePanel: () => void;
  readonly pinnedReplaceVersionId: string | null;
  readonly replacePending: boolean;
  readonly replaceProblem: SecretEditorProblem | null;
  readonly onClearReplaceProblem: () => void;
  readonly onRowReplace: (input: {
    readonly secretId: string;
    readonly secretName: string;
    readonly expectedVersionId: string;
    readonly value: string;
  }) => Promise<void>;
  readonly replacements: number;
  readonly onOpenAccess: () => void;
  readonly onOpenReplace: () => void;
  readonly onOpenRemove: () => void;
  readonly onVerify: () => void;
}): ReactNode {
  const { context } = props;
  return (
    <>
      {props.pendingNotice !== null ? (
        <ScopedSecretRowNotice
          text={props.pendingNotice}
          onDismiss={props.onDismissNotice}
        />
      ) : null}

      <ScopedSecretRowPrimaryLine
        secret={props.secret}
        detailsExpanded={props.detailsExpanded}
        needsSetupAccess={context.needsSetupAccess}
        accessActionLabel={context.accessActionLabel}
        removePending={props.removePending}
        scopedAccess={props.capabilities.scopedAccess}
        environmentSecrets={props.capabilities.environmentSecrets}
        onToggleDetails={() =>
          props.onDetailsExpandedChange(!props.detailsExpanded)
        }
        onOpenAccess={props.onOpenAccess}
        onOpenReplace={props.onOpenReplace}
        onOpenRemove={props.onOpenRemove}
        onOpenDetailsDialog={() => props.onDetailsOpenChange(true)}
      />

      {props.detailsExpanded ? (
        <ScopedSecretRowExpandedSection
          usageLine={context.usageLine}
          scopedAccess={props.capabilities.scopedAccess}
          environmentSecrets={props.capabilities.environmentSecrets}
          domainSummary={
            context.accessMode === "environment"
              ? secretEnvironmentDomainSummary(context.patterns)
              : null
          }
          secretRevoked={props.secret.revoked}
          accessActionLabel={context.accessActionLabel}
          onOpenAccess={props.onOpenAccess}
        />
      ) : null}

      <SettingsDetailsDialog
        subject={props.detailsSubject}
        title={props.secret.name}
        controls={
          <ScopedSecretDetailsControls
            secret={props.secret}
            client={props.client}
            hostId={props.hostId}
            onChanged={props.onChanged}
            verifying={props.verifyPending}
            verifyLine={props.verifyLine}
            onVerify={props.onVerify}
          />
        }
        open={props.detailsOpen}
        onOpenChange={props.onDetailsOpenChange}
        initialTab="status"
      />

      {props.panel === "access" &&
      (props.capabilities.scopedAccess ||
        props.capabilities.environmentSecrets) ? (
        <ScopedSecretRowAccessPanel
          secret={props.secret}
          accessMode={context.accessMode}
          accessView={props.accessView}
          scopedAccess={props.capabilities.scopedAccess}
          environmentDomainLimits={context.accessMode === "environment"}
          networkPolicy={props.capabilities.networkPolicy}
          configurationName={props.configurationName}
          boundHostId={context.boundHostId}
          boundSandboxLabel={context.boundSandboxLabel}
          patterns={context.patterns}
          sandboxes={props.sandboxes}
          accessPending={props.accessPending}
          accessSavePending={props.accessSavePending}
          accessError={props.accessError}
          onSaveAccess={props.onSaveAccess}
          onCancel={props.onClosePanel}
        />
      ) : null}

      {props.panel === "replace" ? (
        <ScopedSecretRowReplacePanel
          secret={props.secret}
          accessMode={context.accessMode}
          configurationName={props.configurationName}
          approvedRules={props.approvedRules}
          existingSecrets={props.existingSecrets}
          pinnedReplaceVersionId={props.pinnedReplaceVersionId}
          boundSandboxLabel={context.boundSandboxLabel}
          isPending={props.replacePending}
          replaceProblem={props.replaceProblem}
          onClearReplaceProblem={props.onClearReplaceProblem}
          onCancel={props.onClosePanel}
          onReplace={props.onRowReplace}
        />
      ) : null}

      {props.replacements > 0 ? (
        <SecretRotationStatus
          key={props.replacements}
          client={props.client}
          secretId={props.secret.secretId}
          kind={props.secret.kind}
        />
      ) : null}
    </>
  );
}

function ScopedSecretRowReplacePanel(props: {
  readonly secret: EnvironmentSecret;
  readonly accessMode: SecretScopedRowMetadata["accessMode"];
  readonly configurationName: string;
  readonly approvedRules: SecretsCapabilitiesView["approvedRules"];
  readonly existingSecrets: readonly ExistingSecretLookupEntry[];
  readonly pinnedReplaceVersionId: string | null;
  readonly boundSandboxLabel: string | null;
  readonly isPending: boolean;
  readonly replaceProblem: SecretEditorProblem | null;
  readonly onClearReplaceProblem: () => void;
  readonly onCancel: () => void;
  readonly onReplace: (input: {
    readonly secretId: string;
    readonly secretName: string;
    readonly expectedVersionId: string;
    readonly value: string;
  }) => Promise<void>;
}): ReactNode {
  return (
    <div
      className="rounded-lg border border-border/60 bg-card/40 px-3 py-3"
      data-testid="secret-row-replace-panel"
    >
      <SecretInlineEditor
        mode={{
          kind: "replace",
          secretId: props.secret.secretId,
          secretName: props.secret.name,
          expectedVersionId: props.pinnedReplaceVersionId,
          sandboxLabel: props.boundSandboxLabel,
          accessMode: props.accessMode,
          hasFixedDestinations: props.secret.destinations.length > 0,
        }}
        configurationName={props.configurationName}
        approvedRules={props.approvedRules}
        environmentCreate={null}
        existingSecrets={props.existingSecrets}
        isPending={props.isPending}
        externalProblem={props.replaceProblem}
        onClearExternalProblem={props.onClearReplaceProblem}
        onCreateValue={async () => {
          /* replace mode only */
        }}
        onReplaceValue={props.onReplace}
        onSwitchToReplace={() => undefined}
        onOpenDatabaseConnections={null}
        onCancel={props.onCancel}
        pageEmptyList={false}
      />
    </div>
  );
}

export function SecretScopedSettingsRow(props: {
  readonly secret: EnvironmentSecret;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly hostName: (hostId: string) => string;
  readonly onChanged: () => void;
  readonly capabilities: SecretsCapabilitiesView;
  readonly scopedMetadata: SecretScopedRowMetadata | undefined;
  /** Whether the page reads the scoped list, so a missing row is unknown. */
  readonly scopedMetadataExpected: boolean;
  readonly existingSecrets: readonly ExistingSecretLookupEntry[];
  readonly configurationName: string;
  readonly approvedRules: SecretsCapabilitiesView["approvedRules"];
  readonly pendingNotice: string | null;
  readonly onDismissNotice: () => void;
  readonly onRowPanelOpenChange: (secretId: string, open: boolean) => void;
}): ReactNode {
  const { secret } = props;
  const [panel, setPanel] = useState<RowPanel>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [replacements, setReplacements] = useState(0);
  const [pinnedRemoveVersionId, setPinnedRemoveVersionId] = useState<
    string | null
  >(null);
  const [pinnedReplaceVersionId, setPinnedReplaceVersionId] = useState<
    string | null
  >(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [replaceProblem, setReplaceProblem] =
    useState<SecretEditorProblem | null>(null);
  const environmentId = useDetailsEnvironmentId();
  const { metadata, awaitingScopedList, statusUnknownOnList } =
    scopedRowListState({
      secret,
      scoped: props.scopedMetadata,
      scopedMetadataExpected: props.scopedMetadataExpected,
    });
  const actions = useSecretRowActions({
    ...props,
    removing: secret.revoked || panel === "delete",
  });
  const usedBy = secretUsedByLine(
    useSecretMcpServerNames(secret.secretId, secret.revoked),
  );
  const verifyLine = scopedRowVerifyLine({
    verifyError: actions.verify.error,
    verifyData: actions.verify.data,
    protocol: secret.protocol ?? "",
  });

  const shouldPollAccess =
    metadata.status === "applying" || metadata.status === "removing";
  const accessQuery = useEnvironmentSecretAccessQuery({
    client: props.client,
    secretId: secret.secretId,
    enabled: scopedRowAccessQueryEnabled({
      panel,
      shouldPollAccess,
      statusUnknownOnList,
    }),
    poll: shouldPollAccess,
  });

  const replaceDraftRef = useRef("");
  const accessSave = useEnvironmentSecretAccessSaveMutation(props.client);
  const replaceValue = useEnvironmentSecretsReplaceValueMutation(
    props.client,
    () => replaceDraftRef.current,
  );

  const { sandboxes, sandboxLabelById } = useEnvironmentSandboxes(
    props.client,
    panel === "access" || panel === "delete" || statusUnknownOnList,
  );

  const accessView = currentAccessView({
    accessView: accessQuery.data,
    secret,
    scopedMetadata: props.scopedMetadata,
  });
  const rowContext = deriveScopedRowContext({
    accessView,
    metadata,
    secret,
    capabilities: props.capabilities,
    sandboxLabelById,
    hostName: props.hostName,
  });

  const onRowPanelOpenChangeRef = useRef(props.onRowPanelOpenChange);

  useEffect(() => {
    onRowPanelOpenChangeRef.current = props.onRowPanelOpenChange;
  });

  useEffect(() => {
    onRowPanelOpenChangeRef.current(secret.secretId, panel !== null);
  }, [panel, secret.secretId]);

  useEffect(() => {
    const secretId = secret.secretId;
    return () => {
      onRowPanelOpenChangeRef.current(secretId, false);
    };
  }, [secret.secretId]);

  const openAccess = (): void => {
    setAccessError(null);
    setPanel("access");
    props.onDismissNotice();
  };

  const closePanel = (): void => {
    setPanel(null);
    setPinnedRemoveVersionId(null);
    setPinnedReplaceVersionId(null);
    setAccessError(null);
    setReplaceProblem(null);
    actions.remove.reset();
  };

  const detailsSubject =
    environmentId === null
      ? null
      : { environmentId, kind: "secret" as const, key: secret.secretId };

  const openReplace = (): void => {
    setReplaceProblem(null);
    setPinnedReplaceVersionId(accessView?.versionId ?? secret.currentVersionId);
    setPanel("replace");
    setDetailsExpanded(false);
  };

  const openRemove = (): void => {
    actions.remove.reset();
    setPinnedRemoveVersionId(
      actions.currentVersionId ?? secret.currentVersionId,
    );
    setPanel("delete");
    setDetailsExpanded(false);
  };

  const saveAccess = (input: {
    readonly hostId: string | null;
    readonly patterns: readonly string[];
  }): void => {
    void saveScopedRowAccess({
      accessView,
      secret,
      metadata,
      saveAccess: (request) => accessSave.mutateAsync(request),
      refetchAccess: () => {
        void accessQuery.refetch();
      },
      bindHostId: input.hostId,
      patterns: input.patterns,
      onSaved: () => {
        closePanel();
        props.onChanged();
      },
      onConflict: () => {
        props.onChanged();
      },
      setAccessError,
    });
  };

  const removeError =
    actions.remove.error?.message ??
    (actions.remove.data?.outcome === "refused"
      ? "That didn't go through."
      : null);

  const removeBlocked = scopedRemoveBlockedMessage({
    versionsError: actions.versions.error?.message,
    versionsFetching: actions.versions.isFetching,
    pinnedRemoveVersionId,
  });

  const confirmRemove = (): void => {
    if (pinnedRemoveVersionId === null) return;
    actions.remove.mutate(
      {
        secretId: secret.secretId,
        versionId: pinnedRemoveVersionId,
        environmentId: actions.environmentId,
      },
      {
        onSuccess: (answer) => {
          if (answer.outcome !== "refused") {
            closePanel();
            props.onChanged();
          }
        },
      },
    );
  };

  return (
    <li
      className={scopedSecretRowLiClass(panel)}
      data-testid="secret-scoped-row"
      data-secret-name={secret.name}
    >
      {panel === "delete" ? (
        <ScopedSecretRowDeleteContent
          secret={secret}
          accessMode={rowContext.accessMode}
          holderLabels={rowContext.holderLabels}
          accessKnown={accessView !== undefined || !awaitingScopedList}
          accessCheckFailed={accessQuery.isError}
          usedBy={usedBy}
          removeBlocked={removeBlocked}
          removeError={removeError}
          isPending={actions.remove.isPending}
          onNavigateConnectors={() => {
            closePanel();
            navigateToSettingsSection("mcp-servers");
          }}
          onCancel={closePanel}
          onConfirm={confirmRemove}
        />
      ) : (
        <ScopedSecretRowActiveContent
          secret={secret}
          client={props.client}
          hostId={props.hostId}
          capabilities={props.capabilities}
          configurationName={props.configurationName}
          approvedRules={props.approvedRules}
          existingSecrets={props.existingSecrets}
          pendingNotice={props.pendingNotice}
          onDismissNotice={props.onDismissNotice}
          onChanged={props.onChanged}
          detailsSubject={detailsSubject}
          detailsExpanded={detailsExpanded}
          detailsOpen={detailsOpen}
          onDetailsExpandedChange={setDetailsExpanded}
          onDetailsOpenChange={setDetailsOpen}
          panel={panel}
          context={rowContext}
          verifyPending={actions.verify.isPending}
          verifyLine={verifyLine}
          removePending={actions.remove.isPending}
          accessView={accessView}
          sandboxes={sandboxes}
          accessPending={accessQuery.isPending}
          accessSavePending={accessSave.isPending}
          accessError={accessError}
          onSaveAccess={saveAccess}
          onClosePanel={closePanel}
          pinnedReplaceVersionId={pinnedReplaceVersionId}
          replacePending={replaceValue.isPending}
          replaceProblem={replaceProblem}
          onClearReplaceProblem={() => setReplaceProblem(null)}
          onRowReplace={async (input) => {
            await executeScopedRowReplace({
              replaceDraftRef,
              replaceValue: (request) => replaceValue.mutateAsync(request),
              secretId: input.secretId,
              expectedVersionId: input.expectedVersionId,
              value: input.value,
              setReplaceProblem,
              onAccepted: () => {
                setReplacements((count) => count + 1);
                closePanel();
                props.onChanged();
              },
              onReread: () => {
                props.onChanged();
              },
            });
          }}
          replacements={replacements}
          onOpenAccess={openAccess}
          onOpenReplace={openReplace}
          onOpenRemove={openRemove}
          onVerify={() =>
            actions.verify.mutate({
              target: "secret",
              secretId: secret.secretId,
              environmentId: actions.environmentId,
            })
          }
        />
      )}
    </li>
  );
}
