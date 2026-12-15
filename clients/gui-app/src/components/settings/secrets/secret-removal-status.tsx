import type { ReactNode } from "react";
import type { EnvironmentSecretRemovalV12 } from "@traycer/protocol/host/environment-schemas";
import { failedHostsText } from "@/components/settings/secrets/secret-removal-lines";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";

/**
 * A removal still under way, collapsed to one line on the secret's row. The
 * three stages it passes through (access revoked, cleanup requested,
 * destroyed) are Details' to show; the row says only that the value is no
 * longer usable and which hosts still hold a copy, naming first a host that
 * couldn't delete its copy.
 */
export function SecretRemovalStatus(props: {
  readonly removal: EnvironmentSecretRemovalV12;
  /** A host's name by its id, for a target the removal names by id only. */
  readonly hostName: (hostId: string) => string;
  readonly pending: boolean;
  readonly onRetry: () => void;
  /**
   * The environment page's removed list, where cleanup runs on its own: the
   * line says no action is needed, and Retry appears only once a host reports
   * it couldn't delete its copy.
   */
  readonly automaticCleanup: boolean;
}): ReactNode {
  const nameOf = (target: RemovalTarget) =>
    target.hostName ??
    (target.hostId === null ? null : props.hostName(target.hostId)) ??
    "your host";
  const failed = failedHostsText(props.removal, nameOf);
  const destroyed = props.removal.outcome === "destroyed";
  const cleaning = props.automaticCleanup && !destroyed && failed === null;
  const retry = !destroyed && (!props.automaticCleanup || failed !== null);
  return (
    <p
      role="status"
      className={cn(
        "text-ui-xs text-muted-foreground",
        props.automaticCleanup && "flex flex-wrap items-center gap-x-1",
      )}
      data-testid="secret-removal-status"
    >
      {removalRowLine(props.removal, nameOf, failed, cleaning)}
      {cleaning ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ) : null}
      {retry ? (
        <>
          {" · "}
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

type RemovalTarget = EnvironmentSecretRemovalV12["targets"][number];

function removalRowLine(
  removal: EnvironmentSecretRemovalV12,
  nameOf: (target: RemovalTarget) => string,
  failed: string | null,
  cleaning: boolean,
): string {
  if (failed !== null) return `Removing · no longer usable · ${failed}`;
  const noAction = cleaning ? " · no action needed" : "";
  const waiting = removal.targets.filter(
    (target) => target.target === "host" && target.state === "requested",
  );
  if (waiting.length === 1) {
    return `Removing · no longer usable · waiting for ${nameOf(waiting[0])} to delete its copy${noAction}`;
  }
  if (waiting.length > 1) {
    return `Removing · no longer usable · waiting for ${waiting.length} hosts to delete their copies${noAction}`;
  }
  if (cleaning) {
    return "Removing · no longer usable · cleanup in progress · no action needed";
  }
  return "Removing · no longer usable";
}
