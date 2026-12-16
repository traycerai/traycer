import { useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentSecretRemovalV12 } from "@traycer/protocol/host/environment-schemas";
import { useDetailsEnvironmentId } from "@/components/settings/details/use-details-environment-id";
import { useSecretRemovalRetry } from "@/components/settings/details/use-secret-removal-retry";
import {
  failedHostsText,
  removalWithFailures,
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
  readonly removal: EnvironmentSecretRemovalV12;
}

type RemovalTarget = EnvironmentSecretRemovalV12["targets"][number];

/**
 * One removed key on its way to Destroyed: which sandboxes still hold a copy
 * beside its name, their names and Retry cleanup when opened, and gone at
 * Destroyed, which its versions read may report before the list does.
 * Retry uses the same removal action as Details.
 */
function RemovedKeyRow(props: {
  readonly removed: RemovedEntry;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostName: (hostId: string) => string;
  readonly readOnly: boolean;
}): ReactNode {
  const { removed } = props;
  const [open, setOpen] = useState(false);
  const actions = useSecretVersions({
    client: props.client,
    secret: { secretId: removed.id, currentVersionId: null },
    removing: true,
  });
  const environmentId = useDetailsEnvironmentId();
  const retry = useSecretRemovalRetry();
  // The versions read is the newer fact: it follows a Retry the list has not.
  // Only the list carries a host's failure.
  const removal = removalWithFailures(
    actions.versions.data?.removal ?? removed.removal,
    removed.removal,
  );
  // The list never draws its own Destroyed entries: this is the versions answer.
  if (removal.outcome === "destroyed") return null;
  const nameOf = (target: RemovalTarget): string =>
    target.hostName ??
    (target.hostId === null ? null : props.hostName(target.hostId)) ??
    "your host";
  const holders = removal.targets.filter(
    (target) => target.target === "host" && target.state === "requested",
  );
  const failed = failedHostsText(removal, nameOf);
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
        onToggle={() => setOpen((prior) => !prior)}
      />
      <SecretsListRowDetail>
        <span
          className={cn(failed !== null && "text-warning-foreground")}
          data-testid="secret-removal-status"
        >
          {failed ??
            (holders.length === 0
              ? REMOVED_SECRETS_CLEANUP
              : removedSecretCopiesLine(holders.length))}
        </span>
      </SecretsListRowDetail>
      <SecretsListRowDate>
        {formatSecretUpdatedDate(removal.revokedAt)}
      </SecretsListRowDate>
      {open ? (
        <SecretsListRowUnder testId="removed-secret-row-opened" panel={false}>
          <div className="-mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="min-w-0 font-mono text-ui-xs wrap-anywhere text-foreground">
              {holders.map(nameOf).join(" · ")}
            </p>
            {props.readOnly ? null : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="ml-auto"
                disabled={environmentId === null || retry.pending}
                onKeyDown={ignoreHeldEnter}
                aria-label={`${REMOVED_SECRET_RETRY_LABEL} of ${removed.name}`}
                onClick={() => {
                  if (environmentId === null) return;
                  retry.onRetry({
                    environmentId,
                    kind: "secret",
                    key: removed.id,
                  });
                }}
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
