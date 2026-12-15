import { useEffect, useState, type ReactNode } from "react";
import {
  ChevronDown,
  KeyRound,
  MoreHorizontal,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { SandboxSecretDelivery } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { EnvironmentSecret } from "@traycer/protocol/host/environment-schemas";
import { SecretInlineAccessEditor } from "@/components/settings/secrets/secret-inline-access-editor";
import { SecretInlineDeletePanel } from "@/components/settings/secrets/secret-inline-delete-panel";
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
import type { HostRpcRegistry } from "@/lib/host";
import { secretChangeRefusalLine } from "@/lib/sandboxes/secret-change-refusal-copy";
import {
  SECRET_ACCESS_CONFLICT_MESSAGE,
  SECRET_APPLYING_LABEL,
  SECRET_DELIVERY_FAILED_LINE,
  SECRET_REMOVE_NOT_CURRENT,
  SECRET_REMOVE_VERSION_CHANGED,
  SECRET_REVOKED_LABEL,
  formatSecretUpdatedDate,
  secretLimitsSavedNotice,
  secretRemoveImpactLine,
  secretReplacedNotice,
  secretRowUsageLine,
} from "@/lib/sandboxes/secrets-page-copy";
import { cn } from "@/lib/utils";

type RowPanel = null | "access" | "replace" | "delete";

interface SecretEnvironmentRowProps {
  readonly secret: EnvironmentSecret;
  /**
   * Null while no successful read names this key's mode. Never a fixed key's:
   * the page renders the released row for those.
   */
  readonly access: SecretAccessFields | null;
  /** A read is in flight or the latest failed: limits may be stale. */
  readonly accessStale: boolean;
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
  /** The limits a failed push carried are no longer current: drop its Failed line. */
  readonly onDeliverySuperseded: (secretId: string) => void;
  readonly onChanged: () => void;
  readonly onRowPanelOpenChange: (secretId: string, open: boolean) => void;
}

interface RowMenuItem {
  readonly testId: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly onSelect: () => void;
}

/** The released `SecretRow`'s item spacing and divider, so both rows share one list. */
const ROW_ITEM_CLASS =
  "flex flex-col gap-1.5 border-b border-border/60 py-3 last:border-b-0";

type SecretVersionsAnswer = ResponseOfMethod<
  HostRpcRegistry,
  "environment.secrets.versions"
>;

function currentVersionId(
  answer: SecretVersionsAnswer | undefined,
): string | null {
  return answer?.versions.find((version) => version.current)?.versionId ?? null;
}

function removeBlockedReason(
  error: Error | null,
  fetching: boolean,
  pinnedVersionId: string | null,
): string | null {
  if (error !== null) return error.message;
  if (fetching) return "Checking the current version.";
  return pinnedVersionId === null
    ? "There is no current version to remove."
    : null;
}

/** Only `revoked` removed the key: an older value's deletion leaves it saved. */
function removeErrorText(
  answer:
    | ResponseOfMethod<HostRpcRegistry, "environment.secrets.destroy">
    | undefined,
  error: Error | null,
): string | null {
  if (error !== null) return error.message;
  if (answer?.outcome === "refused") {
    return (
      secretChangeRefusalLine("destroy", answer.code) ??
      "That didn't go through."
    );
  }
  return answer?.outcome === "destroyed" ? SECRET_REMOVE_NOT_CURRENT : null;
}

function useRowPanelReport(
  report: (secretId: string, open: boolean) => void,
  secretId: string,
  open: boolean,
): void {
  useEffect(() => {
    report(secretId, open);
    return () => report(secretId, false);
  }, [report, secretId, open]);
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

function RowFrame(props: {
  readonly secret: EnvironmentSecret;
  readonly mode: "unknown" | "environment";
  readonly notice: string | null;
  readonly onDismissNotice: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li
      className={ROW_ITEM_CLASS}
      data-testid="secret-environment-row"
      data-secret-name={props.secret.name}
      data-secret-mode={props.mode}
    >
      {props.notice === null ? null : (
        <RowNotice text={props.notice} onDismiss={props.onDismissNotice} />
      )}
      {props.children}
    </li>
  );
}

function RowPrimaryLine(props: {
  readonly secret: EnvironmentSecret;
  readonly expandable: boolean;
  readonly expanded: boolean;
  readonly applying: boolean;
  readonly menuDisabled: boolean;
  readonly menuItems: readonly RowMenuItem[];
  readonly onToggleExpanded: () => void;
}): ReactNode {
  const { secret } = props;
  return (
    <div className="flex w-full min-w-0 items-center gap-2 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(7ch,max-content)_auto] sm:items-center sm:gap-x-4">
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
        <Button
          type="button"
          variant="ghost"
          size="inline"
          className="min-w-0 flex-1 justify-start"
          disabled={!props.expandable}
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
                disabled={props.menuDisabled}
                aria-label={`Actions for ${secret.name}`}
                data-testid="secret-row-menu"
              >
                <MoreHorizontal className="size-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              {props.menuItems.map((item) => (
                <DropdownMenuItem
                  key={item.testId}
                  onSelect={item.onSelect}
                  data-testid={item.testId}
                >
                  {item.icon}
                  {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );
}

function RowExpanded(props: { readonly line: string }): ReactNode {
  return (
    <div className="flex flex-col gap-1 pb-1" data-testid="secret-row-expanded">
      <p
        className="max-w-[72ch] wrap-anywhere text-ui-xs text-muted-foreground"
        data-testid="secret-row-usage"
      >
        {props.line}
      </p>
    </div>
  );
}

function DeliveryFailedLine(props: {
  readonly retryDisabled: boolean;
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
        disabled={props.retryDisabled}
        onClick={props.onRetry}
        data-testid="secret-row-delivery-retry"
      >
        Retry
      </Button>
    </p>
  );
}

/**
 * No successful read names this key's mode: its name, a failed delivery that
 * must stay visible, and nothing to act on until a read succeeds.
 */
function UnknownModeRow(props: {
  readonly row: SecretEnvironmentRowProps;
}): ReactNode {
  const { row } = props;
  return (
    <RowFrame
      secret={row.secret}
      mode="unknown"
      notice={row.notice}
      onDismissNotice={row.onDismissNotice}
    >
      <RowPrimaryLine
        secret={row.secret}
        expandable={false}
        expanded={false}
        applying={false}
        menuDisabled
        menuItems={[]}
        onToggleExpanded={() => undefined}
      />
      {row.deliveryFailed ? (
        <DeliveryFailedLine retryDisabled onRetry={() => undefined} />
      ) : null}
    </RowFrame>
  );
}

/**
 * An environment key: Applying while its write is in flight, its limits when
 * expanded, and Replace, Domain limits and Remove in place. The menu waits
 * while any write on the row is in flight, so a settling write never closes
 * a panel it did not open.
 */
function EnvironmentKeyRow(props: {
  readonly row: SecretEnvironmentRowProps;
  readonly access: SecretAccessFields;
}): ReactNode {
  const { row, access } = props;
  const { secret } = row;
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
  // A conflict remounts the editor, so it drafts from the server's limits.
  const [accessDrafts, setAccessDrafts] = useState(0);
  const [removeNote, setRemoveNote] = useState<string | null>(null);
  const [removeChecking, setRemoveChecking] = useState(false);
  const actions = useSecretRowActions({
    client: row.client,
    secret,
    removing: secret.revoked,
    onChanged: row.onChanged,
  });
  const accessSave = useEnvironmentSecretAccessSaveMutation(row.client);
  const inlineReplace = useInlineSecretReplace(row.client, row.onChanged);
  useRowPanelReport(row.onRowPanelOpenChange, secret.secretId, panel !== null);

  const closePanel = (): void => {
    setPanel(null);
    setPinnedRemoveVersionId(null);
    setPinnedReplaceVersionId(null);
    setAccessError(null);
    setRemoveNote(null);
    inlineReplace.clearProblem();
    actions.remove.reset();
  };

  const openPanel = (next: RowPanel): void => {
    closePanel();
    setPanel(next);
    setExpanded(false);
    row.onDismissNotice();
  };

  /** Domain limits drafts from the access read's next answer, never an older one. */
  const openAccess = (): void => {
    row.onRefreshAccess();
    openPanel("access");
  };

  /** Remove confirms the value a fresh versions read names current. */
  const openRemove = (): void => {
    openPanel("delete");
    void actions.versions.refetch().then((result) => {
      setPinnedRemoveVersionId(currentVersionId(result.data));
    });
  };

  /**
   * A limits edit from the editor, or Retry: the same PUT pushes again. Every
   * answer already starts a fresh access read. A Retry answered 409 retried
   * limits that are no longer current, so the row drops its Failed line
   * instead of warning a closed editor.
   */
  const saveLimits = (
    patterns: readonly string[],
    fromEditor: boolean,
  ): void => {
    row.onDismissNotice();
    setAccessError(null);
    accessSave.mutate(
      {
        secretId: secret.secretId,
        accessRevision: access.accessRevision,
        destinationPatterns: patterns,
      },
      {
        onSuccess: (outcome) => {
          if (outcome.kind === "conflict") {
            if (!fromEditor) {
              row.onDeliverySuperseded(secret.secretId);
              return;
            }
            setAccessError(
              SECRET_ACCESS_CONFLICT_MESSAGE[outcome.conflict.code],
            );
            setAccessDrafts((count) => count + 1);
            return;
          }
          if (outcome.kind !== "saved") {
            setAccessError(outcome.message);
            return;
          }
          row.onDelivery(secret.secretId, outcome.delivery);
          if (!fromEditor) return;
          closePanel();
          row.onNotice(
            secret.secretId,
            secretLimitsSavedNotice(row.configurationName, patterns),
          );
        },
        onError: () => setAccessError("Couldn't save domain limits."),
      },
    );
  };

  /**
   * Re-reads the versions first: a value replaced since the pin is never
   * sent, and the person confirms again. Only `revoked` ends the removal.
   */
  const confirmRemove = (): void => {
    const pinned = pinnedRemoveVersionId;
    if (pinned === null) return;
    row.onDismissNotice();
    setRemoveNote(null);
    setRemoveChecking(true);
    void actions.versions.refetch().then((result) => {
      setRemoveChecking(false);
      const current = currentVersionId(result.data);
      if (result.isError || current === null) return;
      if (current !== pinned) {
        setPinnedRemoveVersionId(current);
        setRemoveNote(SECRET_REMOVE_VERSION_CHANGED);
        return;
      }
      actions.remove.mutate(
        {
          secretId: secret.secretId,
          versionId: current,
          environmentId: actions.environmentId,
        },
        {
          onSuccess: (answer) => {
            if (answer.outcome === "revoked") closePanel();
          },
        },
      );
    });
  };

  if (panel === "delete") {
    return (
      <li
        className={ROW_ITEM_CLASS}
        data-testid="secret-environment-row"
        data-secret-name={secret.name}
        data-secret-mode="environment"
      >
        <SecretInlineDeletePanel
          secretName={secret.name}
          impactLine={secretRemoveImpactLine(row.configurationName)}
          blockedReason={removeBlockedReason(
            actions.versions.error,
            actions.versions.isFetching,
            pinnedRemoveVersionId,
          )}
          errorText={
            removeNote ??
            removeErrorText(actions.remove.data, actions.remove.error)
          }
          isPending={actions.remove.isPending || removeChecking}
          autoFocusCancel
          onCancel={closePanel}
          onConfirm={confirmRemove}
        />
      </li>
    );
  }

  return (
    <RowFrame
      secret={secret}
      mode="environment"
      notice={row.notice}
      onDismissNotice={row.onDismissNotice}
    >
      <RowPrimaryLine
        secret={secret}
        expandable
        expanded={expanded}
        applying={accessSave.isPending}
        menuDisabled={
          accessSave.isPending ||
          inlineReplace.isPending ||
          actions.remove.isPending
        }
        menuItems={[
          // Replace needs a current value to replace.
          ...(secret.currentVersionId === null
            ? []
            : [
                {
                  testId: "secret-row-replace",
                  label: "Replace value",
                  icon: <RefreshCw className="size-3.5" aria-hidden />,
                  onSelect: () => {
                    openPanel("replace");
                    setPinnedReplaceVersionId(secret.currentVersionId);
                  },
                },
              ]),
          {
            testId: "secret-row-domain-limits",
            label: "Domain limits",
            icon: <ShieldCheck className="size-3.5" aria-hidden />,
            onSelect: openAccess,
          },
          {
            testId: "secret-row-remove",
            label: "Remove",
            icon: <Trash2 className="size-3.5" aria-hidden />,
            onSelect: openRemove,
          },
        ]}
        onToggleExpanded={() => setExpanded((open) => !open)}
      />
      {row.deliveryFailed ? (
        <DeliveryFailedLine
          retryDisabled={accessSave.isPending || row.accessStale}
          onRetry={() => saveLimits(access.destinationPatterns, false)}
        />
      ) : null}
      {expanded ? (
        <RowExpanded
          line={secretRowUsageLine(
            row.configurationName,
            access.destinationPatterns,
          )}
        />
      ) : null}
      {panel === "access" ? (
        <div
          className="rounded-lg border border-border/60 bg-card/40 px-3 py-3"
          data-testid="secret-row-access-panel"
        >
          <SecretInlineAccessEditor
            key={accessDrafts}
            secretName={secret.name}
            configurationName={row.configurationName}
            networkPolicy={row.networkPolicy}
            savedPatterns={access.destinationPatterns}
            isLoadingAccess={row.accessStale}
            isSaving={accessSave.isPending}
            errorText={accessError}
            onSave={(patterns) => saveLimits(patterns, true)}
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
          configurationName={row.configurationName}
          networkPolicy={row.networkPolicy}
          existingSecrets={[]}
          isPending={inlineReplace.isPending}
          externalProblem={inlineReplace.problem}
          onClearExternalProblem={inlineReplace.clearProblem}
          onCreateValue={() => undefined}
          onReplaceValue={(input) => {
            row.onDismissNotice();
            inlineReplace.replace(input, () => {
              setReplacements((count) => count + 1);
              closePanel();
              row.onNotice(
                secret.secretId,
                secretReplacedNotice(secret.name, row.configurationName),
              );
            });
          }}
          onSwitchToReplace={() => undefined}
          onCancel={closePanel}
          pageEmptyList={false}
        />
      ) : null}
      {replacements > 0 ? (
        <SecretRotationStatus
          key={replacements}
          client={row.client}
          secretId={secret.secretId}
          kind={secret.kind}
        />
      ) : null}
    </RowFrame>
  );
}

/**
 * One key on the environment's Secrets page that is not a confirmed fixed key.
 * Its mode never changes; until a read names it, the row is neutral.
 */
export function SecretEnvironmentRow(
  props: SecretEnvironmentRowProps,
): ReactNode {
  const { access } = props;
  return access === null ? (
    <UnknownModeRow row={props} />
  ) : (
    <EnvironmentKeyRow row={props} access={access} />
  );
}
