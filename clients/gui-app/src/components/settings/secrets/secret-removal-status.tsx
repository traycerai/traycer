import type { ReactNode } from "react";
import type { ListedSecretRemoval } from "@traycer-clients/shared/environment/configuration-secrets";
import {
  failedHostsText,
  namedWaitingHosts,
  removalHostCounts,
  type RemovalTarget,
} from "@/components/settings/secrets/secret-removal-lines";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";

const UNNAMED_HOST = "your host";

/**
 * A removal still under way, collapsed to one line on the secret's row. The
 * three stages it passes through (access revoked, cleanup requested,
 * destroyed) are Details' to show; the row says only that the value is no
 * longer usable and which hosts still hold a copy, naming first a host that
 * couldn't delete its copy.
 */
export function SecretRemovalStatus(props: {
  readonly removal: ListedSecretRemoval;
  /** A host's name by its id, for a target the removal names by id only. */
  readonly hostName: (hostId: string) => string;
  readonly pending: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const nameOf = (target: RemovalTarget) =>
    target.hostName ??
    (target.hostId === null ? null : props.hostName(target.hostId)) ??
    UNNAMED_HOST;
  const failed = failedHostsText(props.removal, nameOf);
  const retry = props.removal.outcome !== "destroyed";
  return (
    <p
      role="status"
      className="text-ui-xs text-muted-foreground"
      data-testid="secret-removal-status"
    >
      {removalRowLine(props.removal, nameOf, failed)}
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

function removalRowLine(
  removal: ListedSecretRemoval,
  nameOf: (target: RemovalTarget) => string,
  failed: string | null,
): string {
  if (failed !== null) return `Removing · no longer usable · ${failed}`;
  const { waiting } = removalHostCounts(removal);
  if (waiting === 1) {
    const host = namedWaitingHosts(removal).at(0);
    return `Removing · no longer usable · waiting for ${host === undefined ? UNNAMED_HOST : nameOf(host)} to delete its copy`;
  }
  if (waiting > 1) {
    return `Removing · no longer usable · waiting for ${waiting} hosts to delete their copies`;
  }
  return "Removing · no longer usable";
}
