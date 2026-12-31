import { isManagedGithubSecret } from "@/components/settings/secrets/listed-secrets";
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { UseMutationResult } from "@tanstack/react-query";
import {
  Check,
  MoreHorizontal,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import type { ListedSecret } from "@traycer-clients/shared/environment/configuration-secrets";
import { SECRETS_NO_ANSWER_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { SandboxSecretDelivery } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { useSavedSecretComputers } from "@/components/settings/secrets/secret-computers";
import { SecretInlineAccessEditor } from "@/components/settings/secrets/secret-inline-access-editor";
import { SecretInlineDeletePanel } from "@/components/settings/secrets/secret-inline-delete-panel";
import {
  secretKeyRowModel,
  type SecretKeyRowAction,
} from "@/components/settings/secrets/secret-key-row-model";
import { SecretRotationStatus } from "@/components/settings/secrets/secret-rotation-status";
import { SecretRowReplaceForm } from "@/components/settings/secrets/secret-row-replace-form";
import {
  SecretsListRow,
  SecretsListRowDate,
  SecretsListRowMenu,
  SecretsListRowOpener,
  SecretsListRowSelect,
  SecretsListRowState,
  SecretsListRowUnder,
} from "@/components/settings/secrets/secrets-list-layout";
import {
  useInlineSecretReplace,
  type InlineReplaceAnswer,
} from "@/components/settings/secrets/use-inline-secret-replace";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  secretRemoveErrorLine,
  useSecretRemove,
} from "@/components/settings/secrets/use-secret-row-actions";
import type { SecretToRemove } from "@/components/settings/secrets/use-secrets-remove";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useEnvironmentSecretAccessSaveMutation,
  type SecretAccessFields,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useSecretMcpServerNames } from "@/hooks/environment/team/use-mcp-servers";
import {
  useSecretsEnvironment,
  useSecretsOperationMutation,
} from "@/hooks/environment/use-environment-secrets-calls";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { failedWriteLine } from "@/lib/environment/environment-cloud-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { settingsDetailsMutationKeys } from "@/lib/query-keys/settings-details-query-keys";
import { secretChangeRefusalLine } from "@/lib/sandboxes/secret-change-refusal-copy";
import {
  SECRET_ACCESS_CONFLICT_MESSAGE,
  SECRET_APPLYING_LABEL,
  SECRET_DELIVERY_FAILED_LINE,
  SECRET_REMOVE_NOT_CURRENT,
  SECRET_REMOVING_LABEL,
  SECRET_REPLACED_LABEL,
  formatSecretUpdatedDate,
  secretRemoveConnectorsLine,
  secretRemoveImpactLine,
} from "@/lib/sandboxes/secrets-page-copy";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";

type RowPanelKind = "access" | "replace" | "delete";

type RowPanel =
  | null
  | { readonly kind: "access" }
  | { readonly kind: "replace" }
  | { readonly kind: "delete"; readonly openId: number };

function panelKindOf(panel: RowPanel): RowPanelKind | null {
  return panel === null ? null : panel.kind;
}

function removeOpenIdOf(panel: RowPanel): number | null {
  return panel !== null && panel.kind === "delete" ? panel.openId : null;
}

/** A row's box among the secrets selected to remove together. */
export interface SecretRowSelection {
  /** The list is being selected from: a press on the row ticks it. */
  readonly selecting: boolean;
  readonly selected: boolean;
  /** Why the last Remove of the selected secrets left this one. */
  readonly line: string | null;
  /** Add is replacing this key's value. */
  readonly replacing: boolean;
  readonly onToggle: (secretId: string) => void;
  /** Drops `line`: a later write of this key was accepted. */
  readonly onDismissLine: (secretId: string) => void;
  /** What a Remove takes from this row now; null while it can take nothing. */
  readonly onRemovableChange: (
    secretId: string,
    target: SecretToRemove | null,
  ) => void;
}

interface SecretEnvironmentRowProps {
  readonly secret: ListedSecret;
  /** Null while no successful read names this key's mode. */
  readonly access: SecretAccessFields | null;
  /** A read is in flight or the latest failed: limits may be stale. */
  readonly accessStale: boolean;
  readonly onRefreshAccess: () => void;
  /** A viewer who cannot change the list: the row opens, and has no menu. */
  readonly readOnly: boolean;
  readonly client: HostClient<HostRpcRegistry>;
  readonly configurationName: string;
  readonly deliveryFailed: boolean;
  readonly onDelivery: (
    secretId: string,
    delivery: SandboxSecretDelivery,
  ) => void;
  /** The limits a failed push carried are no longer current: drop its Failed line. */
  readonly onDeliverySuperseded: (secretId: string) => void;
  /** Replaces of this key accepted from Add, which this row reports too. */
  readonly replacedFromAdd: number;
  readonly onRowPanelOpenChange: (secretId: string, open: boolean) => void;
  /** Null where the page offers no selection: the row has no box. */
  readonly selection: SecretRowSelection | null;
  /** It is being removed with the others selected. */
  readonly removing: boolean;
}

interface RowMenuItem {
  readonly testId: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly onSelect: () => void;
}

type SecretVersionsAnswer = ResponseOfMethod<
  HostRpcRegistry,
  "environment.secrets.versions"
>;

function currentVersionId(answer: SecretVersionsAnswer): string | null {
  return answer.versions.find((version) => version.current)?.versionId ?? null;
}

interface ReplaceTarget {
  readonly versionId: string | null;
  readonly problem: string | null;
  readonly anyway: boolean;
}

const NOT_REPLACING: ReplaceTarget = {
  versionId: null,
  problem: null,
  anyway: false,
};

/**
 * A refused Replace keeps its draft and its target. A stale answer names the
 * value now current, which Save targets only as "Replace anyway".
 */
function refusedRowReplace(
  prior: ReplaceTarget,
  answer: Extract<InlineReplaceAnswer, { readonly kind: "refused" }>,
): ReplaceTarget {
  if (answer.stale === null) return { ...prior, problem: answer.message };
  return {
    versionId: answer.stale.currentVersionId,
    problem: answer.message,
    anyway: true,
  };
}

const REMOVE_VERSION_CHECK_FAILED = "Couldn't check the current version.";

interface RemoveVersionCheckRequest {
  readonly openId: number;
  readonly secretId: string;
  readonly environmentId: string | null;
}

type RemoveVersionRead =
  | { readonly kind: "checking" }
  | { readonly kind: "ready"; readonly versionId: string | null }
  | { readonly kind: "error"; readonly message: string };

function removeVersionRead(
  openId: number | null,
  mutation: UseMutationResult<
    string | null,
    HostRpcError,
    RemoveVersionCheckRequest
  >,
): RemoveVersionRead | null {
  if (openId === null) return null;
  if (mutation.variables?.openId !== openId) return { kind: "checking" };
  if (mutation.status === "success") {
    return { kind: "ready", versionId: mutation.data };
  }
  if (mutation.status === "error") {
    return {
      kind: "error",
      message:
        mutation.error.message.length > 0
          ? mutation.error.message
          : REMOVE_VERSION_CHECK_FAILED,
    };
  }
  return { kind: "checking" };
}

function removeBlockedReason(read: RemoveVersionRead | null): string | null {
  if (read === null || read.kind === "checking") {
    return "Checking the current version.";
  }
  if (read.kind === "error") return read.message;
  return read.versionId === null
    ? "There is no current version to remove."
    : null;
}

/** Only `revoked` removed the key: an older value's deletion leaves it saved. */
function removeErrorText(
  answer:
    | ResponseOfMethod<HostRpcRegistry, "environment.secrets.destroy">
    | undefined,
  error: Error | null,
  secretName: string,
): string | null {
  if (error !== null) return secretRemoveErrorLine(error, secretName);
  if (answer?.outcome === "refused") {
    return (
      secretChangeRefusalLine("destroy", answer.code) ??
      "That didn't go through."
    );
  }
  return answer?.outcome === "destroyed" ? SECRET_REMOVE_NOT_CURRENT : null;
}

/**
 * Reports an open panel in the commit that opens or closes it, or unmounts
 * the row, so the page's "Add secret" is drawn in that same commit.
 */
function usePanelReport(
  report: (secretId: string, open: boolean) => void,
  secretId: string,
  open: boolean,
): void {
  useLayoutEffect(() => {
    report(secretId, open);
    return () => report(secretId, false);
  }, [report, secretId, open]);
}

/**
 * Whether the row can be selected to be removed, told to the page in the
 * commit that changes it, so the page counts and names what its boxes offer.
 */
function useRemovable(
  selection: SecretRowSelection | null,
  secret: ListedSecret,
  mode: SecretAccessFields["accessMode"],
  free: boolean,
): boolean {
  const report = selection?.onRemovableChange ?? null;
  const { secretId, name, currentVersionId: versionId } = secret;
  const removable = free && selection?.replacing === false;
  useLayoutEffect(() => {
    if (report === null || versionId === null || !removable) return;
    report(secretId, { secretId, versionId, name, mode });
    return () => report(secretId, null);
  }, [report, secretId, versionId, name, mode, removable]);
  return removable;
}

/** Keys that open a menu; a busy "⋯" keeps its focus but does not open. */
const MENU_OPENING_KEYS = new Set(["Enter", " ", "ArrowDown", "ArrowUp"]);

function holdBusyMenu(event: KeyboardEvent<HTMLButtonElement>): void {
  if (MENU_OPENING_KEYS.has(event.key)) event.preventDefault();
}

function rowAttributes(
  secret: ListedSecret,
  mode: "unknown" | SecretAccessFields["accessMode"],
  removing: boolean,
): Readonly<Record<`data-${string}`, string>> {
  return {
    "data-testid": "secret-environment-row",
    "data-secret-name": secret.name,
    "data-secret-mode": mode,
    ...(removing ? { "data-removing": "" } : {}),
  };
}

/**
 * "⋯", absent for a viewer who cannot change the list, and waiting while any write on the row is in flight: inert by
 * `aria-disabled`, so it keeps the focus the list hands it. A choice opens a
 * panel in the row, which takes focus only from here: once the menu has
 * closed, focus that has not moved since goes to the panel's
 * `data-row-panel-focus` control, or to "⋯" when the panel names none.
 */
function RowMenu(props: {
  readonly secretName: string;
  /** The viewer cannot change the list. */
  readonly hidden: boolean;
  readonly busy: boolean;
  readonly items: readonly RowMenuItem[];
}): ReactNode {
  const chose = useRef(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  if (props.hidden) return null;
  return (
    <SecretsListRowMenu>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) chose.current = false;
        }}
      >
        <DropdownMenuTrigger
          asChild
          onPointerDown={
            props.busy ? (event) => event.preventDefault() : undefined
          }
          onKeyDown={props.busy ? holdBusyMenu : undefined}
        >
          <Button
            ref={trigger}
            type="button"
            variant="muted"
            size="icon"
            aria-disabled={props.busy || undefined}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            aria-label={`Actions for ${props.secretName}`}
            data-row-menu=""
            data-testid="secret-row-menu"
          >
            <MoreHorizontal className="size-4" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-max"
          onCloseAutoFocus={(event) => {
            if (!chose.current) return;
            event.preventDefault();
            const row = trigger.current?.closest("li") ?? null;
            const active = document.activeElement;
            // Focus already moved, into the row or anywhere else, stays;
            // only focus still in this closing menu is handed on.
            const menu = event.currentTarget;
            const free =
              active === null ||
              active === document.body ||
              (menu instanceof Node && menu.contains(active));
            if (row === null || !free) return;
            const target =
              row.querySelector<HTMLElement>("[data-row-panel-focus]") ??
              trigger.current;
            target?.focus({ preventScroll: true });
          }}
        >
          {props.items.map((item) => (
            <DropdownMenuItem
              key={item.testId}
              onSelect={() => {
                chose.current = true;
                item.onSelect();
              }}
              data-testid={item.testId}
            >
              {item.icon}
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SecretsListRowMenu>
  );
}

/**
 * The state beside the date: a write in flight, a push that missed some
 * sandboxes with Retry, or a replace this row made. Nothing at rest.
 */
function SecretRowState(props: {
  readonly secretName: string;
  /** The write in flight, by its label; null for none. */
  readonly pending: string | null;
  readonly deliveryFailed: boolean;
  readonly retryDisabled: boolean;
  /** Null where the viewer cannot push again: no Retry is drawn. */
  readonly onRetry: (() => void) | null;
  readonly replaced: boolean;
}): ReactNode {
  if (props.pending !== null) {
    return (
      <SecretsListRowState subject={props.secretName} tone="muted">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
        {props.pending}
      </SecretsListRowState>
    );
  }
  if (props.deliveryFailed) {
    return (
      <SecretsListRowState subject={props.secretName} tone="foreground">
        <span
          className="inline-flex items-center gap-1.5 text-warning-foreground"
          data-testid="secret-row-delivery-failed"
        >
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
          {SECRET_DELIVERY_FAILED_LINE}
        </span>
        {props.onRetry === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="ml-1"
            disabled={props.retryDisabled}
            aria-label={`Retry ${props.secretName}`}
            onClick={props.onRetry}
            data-testid="secret-row-delivery-retry"
          >
            Retry
          </Button>
        )}
      </SecretsListRowState>
    );
  }
  if (props.replaced) {
    return (
      <SecretsListRowState subject={props.secretName} tone="success">
        <Check className="size-3.5 shrink-0" aria-hidden />
        {SECRET_REPLACED_LABEL}
      </SecretsListRowState>
    );
  }
  return null;
}

/** What the state slot says of a write in flight; a panel shows its own. */
function pendingLabel(
  removing: boolean,
  holder: "limits" | "replace" | "remove" | null,
): string | null {
  if (removing) return SECRET_REMOVING_LABEL;
  return holder === "limits" ? SECRET_APPLYING_LABEL : null;
}

/**
 * The row's one line: its box, name, state, date and "⋯". A press on it opens
 * the row, and ticks it while the list is being selected from.
 */
function RowHeader(props: {
  readonly secret: ListedSecret;
  readonly selection: SecretRowSelection | null;
  readonly removable: boolean;
  readonly expanded: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
  readonly state: ReactNode;
  readonly updatedAt: number;
  readonly menu: ReactNode;
}): ReactNode {
  const { selection, removable } = props;
  const { secretId, name } = props.secret;
  return (
    <>
      {selection === null ? null : (
        <SecretsListRowSelect
          name={name}
          checked={removable ? selection.selected : false}
          canSelect={removable}
          selecting={selection.selecting}
          onToggle={() => selection.onToggle(secretId)}
        />
      )}
      <SecretsListRowOpener
        name={name}
        expanded={props.expanded}
        disabled={props.disabled}
        tick={
          selection?.selecting === true
            ? {
                canSelect: removable,
                onToggle: () => selection.onToggle(secretId),
              }
            : null
        }
        testId="secret-row-name"
        onToggle={props.onToggle}
      />
      {props.state}
      <SecretsListRowDate>
        <span className="sr-only">Updated </span>
        {formatSecretUpdatedDate(props.updatedAt)}
      </SecretsListRowDate>
      {props.menu}
    </>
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
  const readOnly = row.readOnly || isManagedGithubSecret(row.secret);
  return (
    <SecretsListRow
      tinted={false}
      attributes={rowAttributes(row.secret, "unknown", false)}
    >
      <RowHeader
        secret={row.secret}
        selection={row.selection}
        removable={false}
        expanded={false}
        disabled
        onToggle={() => undefined}
        state={
          <SecretRowState
            secretName={row.secret.name}
            pending={null}
            deliveryFailed={row.deliveryFailed}
            retryDisabled
            onRetry={readOnly ? null : () => undefined}
            replaced={false}
          />
        }
        updatedAt={row.secret.updatedAt}
        menu={
          <RowMenu
            secretName={row.secret.name}
            hidden={readOnly}
            busy
            items={[]}
          />
        }
      />
    </SecretsListRow>
  );
}

/**
 * A refused Retry's reason above an open Replace or Remove; the limits
 * editor shows it itself.
 */
function RetryRefusal(props: { readonly error: string | null }): ReactNode {
  if (props.error === null) return null;
  return (
    <p
      role="alert"
      className="pb-2 text-ui-xs text-destructive"
      data-testid="secret-row-retry-refused"
    >
      {props.error}
    </p>
  );
}

/** Why a Remove of the selected secrets left this one, panel open or not. */
function NotRemovedLine(props: {
  readonly selection: SecretRowSelection | null;
  readonly overPanel: boolean;
}): ReactNode {
  const line = props.selection?.line ?? null;
  if (line === null) return null;
  return (
    <p
      role="alert"
      className={cn(
        "text-ui-xs text-warning-foreground",
        props.overPanel && "pb-2",
      )}
    >
      {line}
    </p>
  );
}

/**
 * Under a row without a panel: a refused Retry's reason, why a Remove of the
 * selected secrets left it, and, opened, where the key is sent and how far a
 * replace made here has reached.
 */
function RowUnderLines(props: {
  readonly expanded: boolean;
  readonly line: string | null;
  /** Why the environment's computers don't get the key; null when they do. */
  readonly sandboxesOnly: string | null;
  readonly replacements: number;
  readonly error: string | null;
  readonly selection: SecretRowSelection | null;
  readonly client: HostClient<HostRpcRegistry>;
  readonly secret: ListedSecret;
}): ReactNode {
  const { expanded, error } = props;
  const notRemoved = props.selection?.line ?? null;
  if (!expanded && error === null && notRemoved === null) return null;
  const refusal =
    error === null ? "secret-row-not-removed" : "secret-row-retry-refused";
  return (
    <SecretsListRowUnder
      testId={expanded ? "secret-row-expanded" : refusal}
      panel={false}
    >
      <div className="-mt-1.5 flex flex-col gap-1.5">
        {error === null ? null : (
          <p role="alert" className="text-ui-xs text-destructive">
            {error}
          </p>
        )}
        <NotRemovedLine selection={props.selection} overPanel={false} />
        {expanded && props.line !== null ? (
          <p
            className="max-w-[72ch] text-ui-sm wrap-anywhere text-muted-foreground"
            data-testid="secret-row-usage"
          >
            {props.line}
          </p>
        ) : null}
        {expanded && props.sandboxesOnly !== null ? (
          <p
            className="max-w-[72ch] text-ui-sm text-muted-foreground"
            data-testid="secret-row-sandboxes-only"
          >
            {props.sandboxesOnly}
          </p>
        ) : null}
        {expanded && props.replacements > 0 ? (
          <SecretRotationStatus
            key={props.replacements}
            client={props.client}
            secretId={props.secret.secretId}
            kind={props.secret.kind}
          />
        ) : null}
      </div>
    </SecretsListRowUnder>
  );
}

const ACTION_ITEMS: Readonly<
  Record<SecretKeyRowAction, Omit<RowMenuItem, "onSelect">>
> = {
  replace: {
    testId: "secret-row-replace",
    label: "Replace value",
    icon: <RefreshCw className="size-3.5" aria-hidden />,
  },
  limits: {
    testId: "secret-row-domain-limits",
    label: "Domain limits",
    icon: <ShieldCheck className="size-3.5" aria-hidden />,
  },
  remove: {
    testId: "secret-row-remove",
    label: "Remove",
    icon: <Trash2 className="size-3.5" aria-hidden />,
  },
};

/**
 * A key whose mode a read named. Opened, it says where the key is sent; its
 * menu's Replace value, Domain limits and Remove open inside the row itself.
 * The state slot carries Applying, a missed push with Retry, and Replaced;
 * a Retry the server refuses says why under the row.
 * One write slot, taken at the press and held until the write settles,
 * covers every write: the menu, the name, Retry and each panel's submit wait
 * on it, so a settling write never closes a panel it did not open and no two
 * writes overlap, however quickly the presses come. They wait too while the
 * key is being removed with the others selected. A viewer who can no
 * longer change the list keeps an open panel with only Cancel working, and
 * gets no Retry. Each write asks again, just before it is sent, whether the
 * row is still writable and mounted; whether the key or its value is still
 * there is the server's to answer.
 */
function KeyRow(props: {
  readonly row: SecretEnvironmentRowProps;
  readonly access: SecretAccessFields;
  /** The access the row shows is the last one read, not a current answer. */
  readonly accessStale: boolean;
}): ReactNode {
  const { row, access } = props;
  const { secret } = row;
  const computers = useSavedSecretComputers(secret.secretId);
  const [panel, setPanel] = useState<RowPanel>(null);
  const [expanded, setExpanded] = useState(false);
  // Each accepted replace remounts the rotation status under the opened row.
  const [replacements, setReplacements] = useState(0);
  const removeOpenId = useRef(0);
  // The version Replace compares against, its last answer's line, and
  // whether that version is the one a stale answer named.
  const [replacing, setReplacing] = useState<ReplaceTarget>(NOT_REPLACING);
  const [accessError, setAccessError] = useState<string | null>(null);
  // A conflict remounts the editor, so it drafts from the server's limits.
  const [accessDrafts, setAccessDrafts] = useState(0);
  const write = useWriteSlot<"limits" | "replace" | "remove">();
  const removeVersions = useSecretsOperationMutation<
    string | null,
    RemoveVersionCheckRequest
  >({
    mutationKey: settingsDetailsMutationKeys.secretVersionsRead(),
    failedText: REMOVE_VERSION_CHECK_FAILED,
    mutationFn: async (request, send) =>
      currentVersionId(
        await send("environment.secrets.versions", {
          secretId: request.secretId,
          environmentId: request.environmentId,
        }),
      ),
  });
  const remove = useSecretRemove();
  const environment = useSecretsEnvironment(usePoolTierHostClient(row.client));
  const { environmentId } = environment;
  const accessSave = useEnvironmentSecretAccessSaveMutation(environmentId);
  const replace = useInlineSecretReplace(environmentId);
  const panelKind = panelKindOf(panel);
  const removeVersion = removeVersionRead(
    removeOpenIdOf(panel),
    removeVersions,
  );
  // A fixed key's opened line names its connectors; Remove names them for both.
  const servers = useSecretMcpServerNames(
    environment,
    [secret.secretId],
    [access.accessMode === "fixed", panelKind === "delete"].some(Boolean),
  );
  const model = secretKeyRowModel({
    secret,
    access,
    configurationName: row.configurationName,
    servers,
  });
  usePanelReport(row.onRowPanelOpenChange, secret.secretId, panel !== null);
  const writable = !row.readOnly && model.actions.length > 0;
  const writableNow = useLiveFlag(writable);
  const busy = write.holder !== null || row.removing;
  const removable = useRemovable(
    row.selection,
    secret,
    access.accessMode,
    writable && !busy,
  );

  const dismissLine = (): void => row.selection?.onDismissLine(secret.secretId);

  // A Retry's refusal stays with Replace or Remove open. The limits editor
  // shows the same field as its own error, so it opens clean and its error
  // closes with it.
  const closePanel = (): void => {
    if (panelKind === "access") setAccessError(null);
    setPanel(null);
    setReplacing(NOT_REPLACING);
    remove.reset();
    removeVersions.reset();
  };

  const openPanel = (next: Exclude<RowPanel, null>): void => {
    closePanel();
    setPanel(next);
    setExpanded(false);
  };

  /** Domain limits drafts from the access read's next answer, never an older one. */
  const openAccess = (): void => {
    row.onRefreshAccess();
    openPanel({ kind: "access" });
    setAccessError(null);
  };

  /**
   * Remove confirms the value a fresh per-open versions read names current.
   * Sent through a Query mutation rather than a disabled query so a
   * revision-driven cancel/invalidate sweep cannot cancel and idle the check.
   */
  const openRemove = (): void => {
    const openId = ++removeOpenId.current;
    openPanel({ kind: "delete", openId });
    removeVersions.mutate({
      openId,
      secretId: secret.secretId,
      environmentId,
    });
  };

  /**
   * A limits edit from the editor, sent with the revision its draft started
   * from, or Retry, sent with the current one: the same PUT pushes again.
   * A conflict starts a fresh access read. A Retry answered 409 retried
   * limits that are no longer current, so the row drops its Failed line
   * instead of warning a closed editor; any other refusal keeps the Failed
   * line and its Retry, and says why under the row.
   */
  const saveLimits = (
    patterns: readonly string[],
    accessRevision: number,
    fromEditor: boolean,
  ): void => {
    const release = writableNow() ? write.take("limits") : null;
    if (release === null) return;
    setAccessError(null);
    void accessSave
      .mutateAsync({
        secretId: secret.secretId,
        accessRevision,
        destinationPatterns: patterns,
      })
      .then(
        (outcome) => {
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
          dismissLine();
          if (fromEditor) closePanel();
        },
        (error: unknown) =>
          setAccessError(
            failedWriteLine(
              error,
              SECRETS_NO_ANSWER_MESSAGE.change,
              "Couldn't save domain limits.",
            ),
          ),
      )
      .finally(release);
  };

  /**
   * Removes the version the panel was opened on. Only `revoked` ends the
   * removal; a value replaced meanwhile answers that only the older one went,
   * and the panel then only closes: Remove again pins the current value.
   */
  const confirmRemove = (): void => {
    const pinned =
      removeVersion?.kind === "ready" ? removeVersion.versionId : null;
    if (pinned === null) return;
    const release = writableNow() ? write.take("remove") : null;
    if (release === null) return;
    // A failed destroy is drawn from the mutation's own error.
    void remove
      .mutateAsync({
        secretId: secret.secretId,
        versionId: pinned,
        environmentId,
      })
      .then((answer) => {
        if (answer.outcome !== "refused") dismissLine();
        if (answer.outcome === "revoked") closePanel();
      })
      .catch(() => undefined)
      .finally(release);
  };

  const onAction: Readonly<Record<SecretKeyRowAction, () => void>> = {
    replace: () => {
      openPanel({ kind: "replace" });
      setReplacing({
        versionId: secret.currentVersionId,
        problem: null,
        anyway: false,
      });
    },
    limits: openAccess,
    remove: openRemove,
  };

  const replaced = replacements + row.replacedFromAdd;
  const expandable = [
    model.openedLine !== null,
    computers.sandboxesOnly !== null,
    replaced > 0,
  ].some(Boolean);
  // What the row was opened for can go; it then closes, and stays closed if that comes back.
  if (expanded && !expandable) setExpanded(false);
  const opened = expanded || panel !== null;
  const submitLocked = busy || !writable;
  return (
    <SecretsListRow
      tinted={opened}
      attributes={rowAttributes(secret, access.accessMode, row.removing)}
    >
      <RowHeader
        secret={secret}
        selection={row.selection}
        removable={removable}
        expanded={opened}
        disabled={!expandable && panel === null}
        onToggle={() => {
          if (panel !== null) {
            if (!busy) closePanel();
            return;
          }
          setExpanded((open) => !open);
        }}
        state={
          <SecretRowState
            secretName={secret.name}
            pending={pendingLabel(row.removing, write.holder)}
            deliveryFailed={row.deliveryFailed}
            retryDisabled={busy || props.accessStale}
            onRetry={
              writable
                ? () =>
                    saveLimits(
                      access.destinationPatterns,
                      access.accessRevision,
                      false,
                    )
                : null
            }
            replaced={replaced > 0}
          />
        }
        updatedAt={model.updatedAt}
        menu={
          <RowMenu
            secretName={secret.name}
            hidden={!writable}
            busy={busy}
            items={model.actions.map((action) => ({
              ...ACTION_ITEMS[action],
              onSelect: onAction[action],
            }))}
          />
        }
      />
      {panel === null ? (
        <RowUnderLines
          expanded={expanded}
          line={model.openedLine}
          sandboxesOnly={computers.sandboxesOnly}
          replacements={replaced}
          error={accessError}
          selection={row.selection}
          client={row.client}
          secret={secret}
        />
      ) : null}
      {panelKind === "access" ? (
        <SecretsListRowUnder testId="secret-row-access-panel" panel>
          <NotRemovedLine selection={row.selection} overPanel />
          <SecretInlineAccessEditor
            key={accessDrafts}
            secretName={secret.name}
            savedPatterns={access.destinationPatterns}
            savedRevision={access.accessRevision}
            isLoadingAccess={props.accessStale}
            isSaving={write.holder === "limits"}
            locked={submitLocked}
            errorText={accessError}
            onSave={(patterns, revision) =>
              saveLimits(patterns, revision, true)
            }
            onCancel={closePanel}
          />
        </SecretsListRowUnder>
      ) : null}
      {panelKind === "replace" ? (
        <SecretsListRowUnder testId="secret-row-replace-panel" panel>
          <RetryRefusal error={accessError} />
          <NotRemovedLine selection={row.selection} overPanel />
          <SecretRowReplaceForm
            secretName={secret.name}
            expectedVersionId={replacing.versionId}
            anyway={replacing.anyway}
            isPending={write.holder === "replace"}
            locked={submitLocked}
            problem={replacing.problem}
            audience={computers.audience}
            onClearProblem={() =>
              setReplacing((prior) => ({ ...prior, problem: null }))
            }
            onReplace={(value, expectedVersionId) => {
              const release = writableNow() ? write.take("replace") : null;
              if (release === null) return;
              void replace({
                secretId: secret.secretId,
                expectedVersionId,
                value,
              })
                .then((answer) => {
                  if (answer.kind === "accepted") {
                    setReplacements((count) => count + 1);
                    dismissLine();
                    closePanel();
                    return;
                  }
                  setReplacing((prior) => refusedRowReplace(prior, answer));
                })
                .finally(release);
            }}
            onCancel={closePanel}
          />
        </SecretsListRowUnder>
      ) : null}
      {panelKind === "delete" ? (
        <SecretsListRowUnder testId="secret-row-delete-panel" panel>
          <RetryRefusal error={accessError} />
          <NotRemovedLine selection={row.selection} overPanel />
          <SecretInlineDeletePanel
            secretName={secret.name}
            impactLine={secretRemoveImpactLine(
              row.configurationName,
              access.accessMode,
            )}
            computersLines={computers.removeLines}
            usedBy={secretRemoveConnectorsLine(servers)}
            onOpenConnectors={() => {
              closePanel();
              navigateToSettingsSection("mcp-servers");
            }}
            blockedReason={removeBlockedReason(removeVersion)}
            errorText={removeErrorText(remove.data, remove.error, secret.name)}
            finished={remove.data?.outcome === "destroyed"}
            isPending={write.holder === "remove"}
            locked={submitLocked}
            onCancel={closePanel}
            onConfirm={confirmRemove}
          />
        </SecretsListRowUnder>
      ) : null}
    </SecretsListRow>
  );
}

/**
 * One key on the environment's Secrets page. Its mode never changes: once a
 * read has named it, a later answer without the key's access (an older
 * server's, or one taken before the key was covered) keeps the row and any
 * panel open on what was last read, as stale. Until a read names it, the row
 * is neutral.
 */
export function SecretEnvironmentRow(
  props: SecretEnvironmentRowProps,
): ReactNode {
  const { access } = props;
  const [known, setKnown] = useState(access);
  if (access !== null && access !== known) setKnown(access);
  const shown = access ?? known;
  return shown === null ? (
    <UnknownModeRow row={props} />
  ) : (
    <KeyRow
      key={props.secret.kind}
      row={props}
      access={shown}
      accessStale={props.accessStale || access === null}
    />
  );
}
