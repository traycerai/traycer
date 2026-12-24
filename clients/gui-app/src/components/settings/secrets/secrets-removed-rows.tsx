import { useState, type ReactNode } from "react";
import type { ListedSecretRemoval } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { DETAILS_LOAD_FAILED } from "@/components/settings/details/details-copy";
import type { DetailsItemRetry } from "@/components/settings/details/details-drawer";
import { useDetailsEnvironmentId } from "@/components/settings/details/use-details-environment-id";
import { useSecretRemovalRetry } from "@/components/settings/details/use-secret-removal-retry";
import {
  failedHostsText,
  namedWaitingHosts,
  removalHostCounts,
  removalWithFailures,
  type RemovalTarget,
} from "@/components/settings/secrets/secret-removal-lines";
import {
  SecretsListRow,
  SecretsListRowDate,
  SecretsListRowDetail,
  SecretsListRowOpener,
  SecretsListRowUnder,
} from "@/components/settings/secrets/secrets-list-layout";
import { useSecretVersions } from "@/components/settings/secrets/use-secret-row-actions";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ignoreHeldEnter } from "@/components/settings/secrets/use-secret-value-draft";
import { Button } from "@/components/ui/button";
import type { HostRpcRegistry } from "@/lib/host";
import {
  REMOVED_SECRETS_CLEANUP,
  REMOVED_SECRETS_NEEDS_RETRY,
  REMOVED_SECRET_RETRY_LABEL,
  formatSecretUpdatedDate,
  removedSecretCopiesLine,
  removedSecretsLabel,
} from "@/lib/sandboxes/secrets-page-copy";
import { cn } from "@/lib/utils";

interface RemovedEntry {
  readonly id: string;
  readonly name: string;
  readonly removal: ListedSecretRemoval;
}

/**
 * The sandboxes still holding a copy, by name. The list may count more than it
 * names, so the names then wait for the opened row's versions read.
 */
function CopyHolders(props: {
  readonly names: readonly string[];
  readonly count: number;
  /** The versions read has failed since the row was opened. */
  readonly failed: boolean;
}): ReactNode {
  if (props.names.length === props.count) return props.names.join(" · ");
  if (props.failed) return DETAILS_LOAD_FAILED;
  return (
    <AgentSpinningDots
      className={undefined}
      testId="removed-secret-names-loading"
      variant={undefined}
      tone="muted"
    />
  );
}

/** Under an opened removed key: who still holds a copy, and Retry cleanup. */
function OpenedRemovedKey(props: {
  readonly name: string;
  readonly names: ReactNode;
  readonly retry: DetailsItemRetry;
  /** Null for a viewer who cannot change the list. */
  readonly onRetry: (() => void) | null;
  readonly retryDisabled: boolean;
}): ReactNode {
  const { retry } = props;
  return (
    <SecretsListRowUnder testId="removed-secret-row-opened" panel={false}>
      <div className="-mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="min-w-0 font-mono text-ui-xs wrap-anywhere text-foreground">
          {props.names}
        </p>
        {props.onRetry === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto"
            disabled={props.retryDisabled || retry.pending}
            onKeyDown={ignoreHeldEnter}
            aria-label={`${REMOVED_SECRET_RETRY_LABEL} of ${props.name}`}
            onClick={props.onRetry}
            data-testid="removed-secret-retry"
          >
            {REMOVED_SECRET_RETRY_LABEL}
            {retry.pending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
            ) : null}
          </Button>
        )}
        {retry.error === null ? null : (
          <p
            role="alert"
            className="basis-full text-ui-xs text-warning-foreground"
          >
            {retry.error}
          </p>
        )}
      </div>
    </SecretsListRowUnder>
  );
}

/** The versions read as a press opened the row, to tell what came after it. */
interface Opening {
  readonly answeredAt: number;
  readonly failures: number;
}

/**
 * One removed key on its way to Destroyed: how many sandboxes still hold a
 * copy beside its name, their names and Retry cleanup when opened, and gone at
 * Destroyed. It is drawn from the list until a versions read answers while it
 * is open, which may report Destroyed before the list does.
 * Retry uses the same removal action as Details.
 */
function RemovedKeyRow(props: {
  readonly removed: RemovedEntry;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostName: (hostId: string) => string;
  readonly readOnly: boolean;
}): ReactNode {
  const { removed } = props;
  const [opening, setOpening] = useState<Opening | null>(null);
  const open = opening !== null;
  const { versions } = useSecretVersions({
    client: props.client,
    secret: { secretId: removed.id, currentVersionId: null },
    removing: true,
    reads: open,
  });
  const environmentId = useDetailsEnvironmentId();
  const retry = useSecretRemovalRetry();
  // An answer since the row opened is the newer fact: it follows a Retry the
  // list has not. One kept from before may be older than the list. Only the
  // list carries a host's failure.
  const answered = open && versions.dataUpdatedAt !== opening.answeredAt;
  const read = answered ? (versions.data?.removal ?? null) : null;
  const removal = removalWithFailures(read ?? removed.removal, removed.removal);
  // The list never draws its own Destroyed entries: this is the versions answer.
  if (removal.outcome === "destroyed") return null;
  const nameOf = (target: RemovalTarget): string =>
    target.hostName ??
    (target.hostId === null ? null : props.hostName(target.hostId)) ??
    "your host";
  const { waiting } = removalHostCounts(removal);
  const failed = failedHostsText(removal, nameOf);
  const retryCleanup = (): void => {
    if (environmentId === null) return;
    retry.onRetry({ environmentId, kind: "secret", key: removed.id });
  };
  return (
    <SecretsListRow
      tinted
      className="border-b-0"
      attributes={{
        "data-testid": "removed-secret-row",
        "data-secret-name": removed.name,
      }}
    >
      <SecretsListRowOpener
        name={removed.name}
        code
        muted
        expanded={open}
        disabled={false}
        ariaLabel={`Details for ${removed.name}`}
        pendingFocus={retry.pending}
        testId="removed-secret-row-name"
        onToggle={() => {
          if (open) {
            setOpening(null);
            return;
          }
          setOpening({
            answeredAt: versions.dataUpdatedAt,
            failures: versions.errorUpdateCount,
          });
          void versions.refetch();
        }}
      />
      <SecretsListRowDetail>
        <span
          className={cn(failed !== null && "text-warning-foreground")}
          data-testid="secret-removal-status"
        >
          {failed ??
            (waiting === 0
              ? REMOVED_SECRETS_CLEANUP
              : removedSecretCopiesLine(waiting))}
        </span>
      </SecretsListRowDetail>
      <SecretsListRowDate>
        {formatSecretUpdatedDate(removal.revokedAt)}
      </SecretsListRowDate>
      {open ? (
        <OpenedRemovedKey
          name={removed.name}
          names={
            <CopyHolders
              names={namedWaitingHosts(removal).map(nameOf)}
              count={waiting}
              failed={versions.errorUpdateCount > opening.failures}
            />
          }
          retry={retry}
          onRetry={props.readOnly ? null : retryCleanup}
          retryDisabled={environmentId === null}
        />
      ) : null}
    </SecretsListRow>
  );
}

/** A host the list names as unable to delete its copy. */
function hasFailedHost(entry: RemovedEntry): boolean {
  return entry.removal.targets.some(
    (target) =>
      target.target === "host" &&
      target.state === "requested" &&
      target.failedAt !== null,
  );
}

/**
 * The list's last row: the removed keys still being cleaned up, opening into
 * rows of the same grid. At rest it is drawn from the list read alone: every
 * entry is a removal not yet destroyed, and one a host could not finish says
 * so instead of "in progress". That line is the group's one live status,
 * naming the key when one alone needs a retry.
 */
export function SecretsRemovedRows(props: {
  readonly removing: readonly RemovedEntry[];
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostName: (hostId: string) => string;
  readonly readOnly: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  if (props.removing.length === 0) return null;
  const failed = props.removing.filter(hasFailedHost);
  return (
    <>
      <SecretsListRow
        tinted={open}
        className={open ? "border-b-0" : undefined}
        attributes={{ "data-testid": "secrets-removed-disclosure" }}
      >
        <SecretsListRowOpener
          name={removedSecretsLabel(props.removing.length)}
          code={false}
          muted
          expanded={open}
          disabled={false}
          ariaLabel={undefined}
          pendingFocus={false}
          testId="secrets-removed-toggle"
          onToggle={() => setOpen((prior) => !prior)}
        />
        <SecretsListRowDetail>
          <span
            role="status"
            className={cn(failed.length > 0 && "text-warning-foreground")}
            data-testid="secrets-removed-status"
          >
            {failed.length === 1 ? (
              <span className="sr-only">{`${failed[0]?.name}: `}</span>
            ) : null}
            {failed.length > 0
              ? REMOVED_SECRETS_NEEDS_RETRY
              : REMOVED_SECRETS_CLEANUP}
          </span>
        </SecretsListRowDetail>
      </SecretsListRow>
      {open
        ? props.removing.map((entry) => (
            <RemovedKeyRow
              key={entry.id}
              removed={entry}
              client={props.client}
              hostName={props.hostName}
              readOnly={props.readOnly}
            />
          ))
        : null}
    </>
  );
}
