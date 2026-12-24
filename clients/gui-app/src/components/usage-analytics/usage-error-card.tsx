import type { ReactNode } from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { Button } from "@/components/ui/button";
import { credentialRefusalHeadline } from "@/lib/host-error-toast";

export interface UsageErrorCardProps {
  readonly error: Error;
  readonly onRetry: () => void;
}

/**
 * Cloud-unavailable (and every other `host.usage.summary` failure) renders
 * as a retryable error card - NEVER a silent swap to local/stale-looking
 * data (the replication-and-read-path artifact's explicit rule: a
 * single-host history posing as the account's totals is the comm-graph
 * fallback bug this capability must not repeat). The host resolver's
 * cloud-unavailable path answers a plain `RPC_ERROR` with no `retryable`
 * flag on this transport (unary responses never carry `fatalDetails`), so
 * this card offers Retry unconditionally rather than trying to classify
 * the error first.
 */
export function UsageErrorCard(props: UsageErrorCardProps): ReactNode {
  const cause = errorCause(props.error);
  return (
    <div
      className="flex flex-col items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-ui-sm"
      data-testid="usage-error-card"
      role="alert"
    >
      <div>
        <p className="font-medium text-destructive">
          {errorHeadline(props.error)}
        </p>
        <p className="text-muted-foreground">{cause}</p>
        {cause === props.error.message ? null : (
          <details className="mt-1 text-muted-foreground">
            <summary className="cursor-pointer">Show details</summary>
            <p className="mt-1 wrap-anywhere">{props.error.message}</p>
          </details>
        )}
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-testid="usage-error-retry"
        onClick={props.onRetry}
      >
        Retry
      </Button>
    </div>
  );
}

/**
 * The fallback is deliberately plane-NEUTRAL. Which reader answers is the
 * host's decision and is only ever revealed by a successful response's
 * `servedBy`, so at the moment a request fails the plane is genuinely
 * unknown - naming Traycer Cloud there sends a local-plane account chasing
 * connectivity for what was a host-transport or local-database failure. The
 * specific cause is not lost: the card renders `error.message` underneath,
 * and the host's cloud-unavailable path says so in that message.
 */
const USAGE_ERROR_HEADLINE = "Couldn't load usage data.";

function errorHeadline(error: Error): string {
  if (error instanceof HostRpcError) {
    const credential = credentialRefusalHeadline(error, USAGE_ERROR_HEADLINE);
    if (credential !== null) return credential;
    if (error.code === "FORBIDDEN") {
      return "You don't have permission to view usage for this host.";
    }
  }
  return USAGE_ERROR_HEADLINE;
}

/**
 * What the person can use of the cause. A message that opens with the name of
 * its request is written for the host's log, so it gives the way on instead,
 * and the message itself is under Show details.
 */
function errorCause(error: Error): string {
  return /^host(\.\w+)+: /.test(error.message)
    ? "Try again in a moment."
    : error.message;
}
