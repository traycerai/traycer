import type { ReactNode } from "react";
import type { EnvironmentSecretRemovalV12 } from "@traycer/protocol/host/environment-schemas";
import { failedHostsText } from "@/components/settings/secrets/secret-removal-lines";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";

/**
 * A removal still under way, collapsed to one line on the secret's row. While
 * cleanup is automatic the row names the removed key's progress and needs no
 * action. Retry is offered only after a host reports it could not delete its
 * copy; it re-attempts cleanup and cannot restore the value.
 */
export function SecretRemovalStatus(props: {
  readonly removal: EnvironmentSecretRemovalV12;
  /** A host's name by its id, for a target the removal names by id only. */
  readonly hostName: (hostId: string) => string;
  readonly pending: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const line = removalRowLine(props.removal, props.hostName);
  const retryableFailure = removalHasRetryableFailure(props.removal);
  const cleanupInProgress =
    props.removal.outcome !== "destroyed" && !retryableFailure;
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-1 text-ui-xs text-muted-foreground"
      data-testid="secret-removal-status"
    >
      <span>{line}</span>
      {cleanupInProgress ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ) : null}
      {retryableFailure ? (
        <>
          <span aria-hidden>·</span>
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            disabled={props.pending}
            onClick={props.onRetry}
          >
            Retry
            {props.pending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
            ) : null}
          </Button>
        </>
      ) : null}
    </p>
  );
}

function removalHasRetryableFailure(
  removal: EnvironmentSecretRemovalV12,
): boolean {
  if (removal.outcome === "destroyed") return false;
  return removal.targets.some(
    (target) =>
      target.target === "host" &&
      target.state === "requested" &&
      target.failedAt !== null,
  );
}

function removalRowLine(
  removal: EnvironmentSecretRemovalV12,
  hostName: (hostId: string) => string,
): string {
  const nameOf = (target: EnvironmentSecretRemovalV12["targets"][number]) =>
    target.hostName ??
    (target.hostId === null ? null : hostName(target.hostId)) ??
    "your host";
  const failed = failedHostsText(removal, nameOf);
  if (failed !== null) {
    return `Removing · no longer usable · ${failed}`;
  }
  const waiting = removal.targets.filter(
    (target) => target.target === "host" && target.state === "requested",
  );
  if (waiting.length === 1) {
    return `Removing · no longer usable · waiting for ${nameOf(waiting[0])} to delete its copy · no action needed`;
  }
  if (waiting.length > 1) {
    return `Removing · no longer usable · waiting for ${waiting.length} hosts to delete their copies · no action needed`;
  }
  if (removal.outcome !== "destroyed") {
    return "Removing · no longer usable · cleanup in progress · no action needed";
  }
  return "Removing · no longer usable";
}
