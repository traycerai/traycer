import { useEffect, useState, type ReactNode } from "react";
import {
  ChevronDown,
  KeyRound,
  MoreHorizontal,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { SandboxSecretDelivery } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { EnvironmentSecret } from "@traycer/protocol/host/environment-schemas";
import { SecretInlineAccessEditor } from "@/components/settings/secrets/secret-inline-access-editor";
import {
  SecretInlineDeletePanel,
  type SecretUsedByNotice,
} from "@/components/settings/secrets/secret-inline-delete-panel";
import { SecretInlineEditor } from "@/components/settings/secrets/secret-inline-editor";
import { SecretRotationStatus } from "@/components/settings/secrets/secret-rotation-status";
import { useInlineSecretReplace } from "@/components/settings/secrets/use-inline-secret-replace";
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
import {
  useEnvironmentSecretAccessSaveMutation,
  type EnvironmentSecretsNetworkPolicyView,
  type SecretAccessFields,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useSecretMcpServerNames } from "@/hooks/environment/team/use-mcp-servers";
import type { HostRpcRegistry } from "@/lib/host";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import {
  SECRET_APPLYING_LABEL,
  SECRET_DELIVERY_FAILED_LINE,
  SECRET_REVOKED_LABEL,
  formatSecretUpdatedDate,
  secretLimitsSavedNotice,
  secretRemoveImpactLine,
  secretReplacedNotice,
  secretRowUsageLine,
  secretUsedByLine,
} from "@/lib/sandboxes/secrets-page-copy";
import { cn } from "@/lib/utils";

type RowPanel = null | "access" | "replace" | "delete";

const NO_CURRENT_VERSION = "Couldn't read this secret's current version.";

function removeBlockedMessage(input: {
  readonly versionsError: string | undefined;
  readonly versionsFetching: boolean;
  readonly pinnedVersionId: string | null;
}): string | null {
  if (input.versionsError !== undefined) return input.versionsError;
  if (input.pinnedVersionId !== null) return null;
  return input.versionsFetching
    ? "Checking the current version."
    : "There is no current version to remove.";
}

function RowNotice(props: {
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

function RowPrimaryLine(props: {
  readonly secret: EnvironmentSecret;
  readonly access: SecretAccessFields | null;
  readonly expanded: boolean;
  readonly applying: boolean;
  readonly removePending: boolean;
  readonly onToggleExpanded: () => void;
  readonly onOpenAccess: () => void;
  readonly onOpenReplace: () => void;
  readonly onOpenRemove: () => void;
}): ReactNode {
  const { secret } = props;
  return (
    <div className="flex w-full min-w-0 items-center gap-2 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(7ch,max-content)_auto] sm:items-center sm:gap-x-4">
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-w-0 flex-1 justify-start"
          aria-expanded={props.expanded}
          aria-label={`Details for ${secret.name}`}
          onClick={props.onToggleExpanded}
          data-testid="secret-row-name"
        >
          <KeyRound
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="truncate font-mono text-ui-sm text-foreground">
            {secret.name}
          </span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              props.expanded && "rotate-180",
            )}
            aria-hidden
          />
        </Button>
        {secret.revoked ? (
          <Badge variant="outline" className="shrink-0">
            {SECRET_REVOKED_LABEL}
          </Badge>
        ) : null}
      </div>
      <span
        className="flex shrink-0 items-center gap-1 text-ui-xs text-muted-foreground"
        data-testid="secret-row-status"
      >
        {props.applying ? (
          <>
            {SECRET_APPLYING_LABEL}
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          </>
        ) : null}
      </span>
      <span className="hidden shrink-0 text-ui-xs text-muted-foreground sm:block sm:justify-self-end">
        <span className="sr-only">Updated </span>
        {formatSecretUpdatedDate(secret.updatedAt)}
      </span>
      {secret.revoked ? null : (
        <div className="shrink-0 sm:justify-self-end">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 shrink-0"
                aria-label={`Actions for ${secret.name}`}
                data-testid="secret-row-menu"
              >
                <MoreHorizontal className="size-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              {secret.currentVersionId === null ? null : (
                <DropdownMenuItem
                  onSelect={props.onOpenReplace}
                  data-testid="secret-row-replace"
                >
                  <RefreshCw className="size-3.5" aria-hidden />
                  Replace value
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                disabled={props.access === null}
                onSelect={props.onOpenAccess}
                data-testid="secret-row-domain-limits"
              >
                <ShieldCheck className="size-3.5" aria-hidden />
                Domain limits
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={props.removePending}
                onSelect={props.onOpenRemove}
                data-testid="secret-row-remove"
              >
                <Trash2 className="size-3.5" aria-hidden />
                Remove
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );
}

function RowExpanded(props: {
  readonly access: SecretAccessFields | null;
  readonly revoked: boolean;
  readonly configurationName: string;
  readonly onOpenAccess: () => void;
}): ReactNode {
  const { access } = props;
  if (access === null) return null;
  return (
    <div
      className="flex flex-col gap-1 pb-1 pl-1"
      data-testid="secret-row-expanded"
    >
      <p
        className="max-w-[72ch] text-ui-xs text-muted-foreground"
        data-testid="secret-row-usage"
      >
        {secretRowUsageLine(
          props.configurationName,
          access.destinationPatterns,
        )}
      </p>
      {props.revoked ? null : (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          className="self-start"
          onClick={props.onOpenAccess}
          data-testid="secret-row-expanded-domain-limits"
        >
          Domain limits
        </Button>
      )}
    </div>
  );
}

function DeliveryFailedLine(props: {
  readonly retrying: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-2 text-ui-xs text-warning-foreground"
      data-testid="secret-row-delivery-failed"
    >
      <span className="max-w-[72ch]">{SECRET_DELIVERY_FAILED_LINE}</span>
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        disabled={props.retrying}
        onClick={props.onRetry}
        data-testid="secret-row-delivery-retry"
      >
        Retry
      </Button>
    </p>
  );
}

function RowRemovePanel(props: {
  readonly secretName: string;
  readonly configurationName: string;
  readonly usedBy: SecretUsedByNotice | null;
  readonly remove: {
    readonly error: Error | null;
    readonly data: { readonly outcome: string } | undefined;
    readonly isPending: boolean;
  };
  readonly versions: {
    readonly error: Error | null;
    readonly isFetching: boolean;
  };
  readonly pinnedVersionId: string | null;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const { remove, versions } = props;
  const refused = remove.data?.outcome === "refused";
  return (
    <SecretInlineDeletePanel
      secretName={props.secretName}
      impactLine={secretRemoveImpactLine(props.configurationName)}
      usedBy={props.usedBy}
      blockedReason={removeBlockedMessage({
        versionsError: versions.error?.message,
        versionsFetching: versions.isFetching,
        pinnedVersionId: props.pinnedVersionId,
      })}
      errorText={
        remove.error?.message ?? (refused ? "That didn't go through." : null)
      }
      isPending={remove.isPending}
      autoFocusCancel
      onNavigateConnectors={() => {
        props.onClose();
        navigateToSettingsSection("mcp-servers");
      }}
      onCancel={props.onClose}
      onConfirm={props.onConfirm}
    />
  );
}

/**
 * One environment key: its name, Applying while its save is in flight, its
 * limits when expanded, and Replace, Domain limits and Remove in place. Until
 * the list's access read answers, it shows no limits and Domain limits waits.
 */
export function SecretEnvironmentRow(props: {
  readonly secret: EnvironmentSecret;
  readonly access: SecretAccessFields | null;
  readonly accessFetching: boolean;
  readonly onRefreshAccess: () => void;
  readonly client: HostClient<HostRpcRegistry>;
  readonly configurationName: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly notice: string | null;
  readonly deliveryFailed: boolean;
  readonly onNotice: (secretId: string, text: string) => void;
  readonly onDismissNotice: () => void;
  readonly onDelivery: (
    secretId: string,
    delivery: SandboxSecretDelivery,
  ) => void;
  readonly onChanged: () => void;
  readonly onRowPanelOpenChange: (secretId: string, open: boolean) => void;
}): ReactNode {
  const { secret, access } = props;
  const [panel, setPanel] = useState<RowPanel>(null);
  const [expanded, setExpanded] = useState(false);
  const [replacements, setReplacements] = useState(0);
  const [pinnedRemoveVersionId, setPinnedRemoveVersionId] = useState<
    string | null
  >(null);
  const [pinnedReplaceVersionId, setPinnedReplaceVersionId] = useState<
    string | null
  >(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const actions = useSecretRowActions({
    client: props.client,
    secret,
    removing: secret.revoked || panel === "delete",
    onChanged: props.onChanged,
  });
  const usedBy = secretUsedByLine(
    useSecretMcpServerNames(secret.secretId, secret.revoked),
  );
  const accessSave = useEnvironmentSecretAccessSaveMutation(props.client);
  const inlineReplace = useInlineSecretReplace(props.client, props.onChanged);

  const { onRowPanelOpenChange } = props;
  useEffect(() => {
    onRowPanelOpenChange(secret.secretId, panel !== null);
    return () => onRowPanelOpenChange(secret.secretId, false);
  }, [onRowPanelOpenChange, panel, secret.secretId]);

  const closePanel = (): void => {
    setPanel(null);
    setPinnedRemoveVersionId(null);
    setPinnedReplaceVersionId(null);
    setAccessError(null);
    inlineReplace.clearProblem();
    actions.remove.reset();
  };

  const openPanel = (next: RowPanel): void => {
    closePanel();
    setPanel(next);
    setExpanded(false);
    props.onDismissNotice();
  };

  /** Domain limits drafts from the access read's next answer, never an older one. */
  const openAccess = (): void => {
    props.onRefreshAccess();
    openPanel("access");
  };

  /** A limits edit from the editor, or Retry: the same PUT pushes again. */
  const saveLimits = (
    current: SecretAccessFields,
    patterns: readonly string[],
    fromEditor: boolean,
  ): void => {
    const versionId = secret.currentVersionId;
    if (versionId === null) {
      setAccessError(NO_CURRENT_VERSION);
      return;
    }
    setAccessError(null);
    accessSave.mutate(
      {
        secretId: secret.secretId,
        versionId,
        accessRevision: current.accessRevision,
        destinationPatterns: patterns,
      },
      {
        onSuccess: (outcome) => {
          if (outcome.kind !== "saved") {
            setAccessError(outcome.message);
            return;
          }
          props.onDelivery(secret.secretId, outcome.delivery);
          if (!fromEditor) return;
          closePanel();
          props.onNotice(
            secret.secretId,
            secretLimitsSavedNotice(props.configurationName, patterns),
          );
        },
        onError: () => setAccessError("Couldn't save domain limits."),
      },
    );
  };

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
          if (answer.outcome === "refused") return;
          closePanel();
          props.onChanged();
        },
      },
    );
  };

  if (panel === "delete") {
    return (
      <li
        className="border-b border-border/60 py-3 last:border-b-0"
        data-testid="secret-environment-row"
        data-secret-name={secret.name}
      >
        <RowRemovePanel
          secretName={secret.name}
          configurationName={props.configurationName}
          usedBy={usedBy}
          remove={actions.remove}
          versions={actions.versions}
          pinnedVersionId={pinnedRemoveVersionId}
          onClose={closePanel}
          onConfirm={confirmRemove}
        />
      </li>
    );
  }

  return (
    <li
      className="flex flex-col gap-2 border-b border-border/60 py-2 last:border-b-0"
      data-testid="secret-environment-row"
      data-secret-name={secret.name}
    >
      {props.notice === null ? null : (
        <RowNotice text={props.notice} onDismiss={props.onDismissNotice} />
      )}
      <RowPrimaryLine
        secret={secret}
        access={access}
        expanded={expanded}
        applying={accessSave.isPending}
        removePending={actions.remove.isPending}
        onToggleExpanded={() => setExpanded((open) => !open)}
        onOpenAccess={openAccess}
        onOpenReplace={() => {
          openPanel("replace");
          setPinnedReplaceVersionId(secret.currentVersionId);
        }}
        onOpenRemove={() => {
          openPanel("delete");
          setPinnedRemoveVersionId(
            actions.currentVersionId ?? secret.currentVersionId,
          );
        }}
      />
      {props.deliveryFailed && access !== null ? (
        <DeliveryFailedLine
          retrying={accessSave.isPending || props.accessFetching}
          onRetry={() => saveLimits(access, access.destinationPatterns, false)}
        />
      ) : null}
      {expanded ? (
        <RowExpanded
          access={access}
          revoked={secret.revoked}
          configurationName={props.configurationName}
          onOpenAccess={openAccess}
        />
      ) : null}
      {panel === "access" && access !== null ? (
        <div
          className="rounded-lg border border-border/60 bg-card/40 px-3 py-3"
          data-testid="secret-row-access-panel"
        >
          <SecretInlineAccessEditor
            secretName={secret.name}
            configurationName={props.configurationName}
            networkPolicy={props.networkPolicy}
            savedPatterns={access.destinationPatterns}
            isLoadingAccess={props.accessFetching}
            isSaving={accessSave.isPending}
            errorText={accessError}
            onSave={(patterns) => saveLimits(access, patterns, true)}
            onCancel={closePanel}
          />
        </div>
      ) : null}
      {panel === "replace" ? (
        <SecretInlineEditor
          mode={{
            kind: "replace",
            secretId: secret.secretId,
            secretName: secret.name,
            expectedVersionId: pinnedReplaceVersionId,
          }}
          configurationName={props.configurationName}
          networkPolicy={props.networkPolicy}
          existingSecrets={[]}
          isPending={inlineReplace.isPending}
          externalProblem={inlineReplace.problem}
          onClearExternalProblem={inlineReplace.clearProblem}
          onCreateValue={() => undefined}
          onReplaceValue={(input) =>
            inlineReplace.replace(input, () => {
              setReplacements((count) => count + 1);
              closePanel();
              props.onNotice(
                secret.secretId,
                secretReplacedNotice(secret.name, props.configurationName),
              );
            })
          }
          onSwitchToReplace={() => undefined}
          onOpenDatabaseConnections={null}
          onCancel={closePanel}
          pageEmptyList={false}
        />
      ) : null}
      {replacements > 0 ? (
        <SecretRotationStatus
          key={replacements}
          client={props.client}
          secretId={secret.secretId}
          kind={secret.kind}
        />
      ) : null}
    </li>
  );
}
