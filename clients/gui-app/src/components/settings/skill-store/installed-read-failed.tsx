import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { unreachableNoticeTitle } from "@/components/settings/host-scope/host-scope-status";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { focusOpenTab } from "./focus-open-tab";
import { namesOf } from "./installed-skills";

/**
 * What Installed could not read, on one line with its Retry. The line stays
 * while it is read again, and only its words change when something else fails
 * then, so the keyboard stays on Retry for as long as there is one. Once the
 * line goes, the keyboard goes on from the open tab.
 */
export function InstalledReadFailed(props: {
  readonly scope: HostScope;
  /** Null while it is read again. */
  readonly error: HostRpcError | null;
  /** The providers that could not be read; null when nothing could. */
  readonly providers: readonly ProviderId[] | null;
  readonly isRetrying: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const { scope, error, providers, isRetrying } = props;
  const [lastError, setLastError] = useState(error);
  if (error !== null && error !== lastError) setLastError(error);
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const shown = line.current;
    return () => {
      if (shown?.contains(document.activeElement) === true) focusOpenTab(shown);
    };
  }, []);
  return (
    <div
      ref={line}
      aria-busy={isRetrying}
      className="flex w-full items-start gap-1.5"
    >
      <TeamReadFailed
        message={
          providers === null
            ? nothingRead(scope, lastError)
            : `Couldn't read the skills of ${namesOf(providers)}.`
        }
        onRetry={props.onRetry}
      />
      {/* Its room is always there, so that nothing moves as it comes. */}
      <span className="flex h-5 w-4 shrink-0 items-center">
        {isRetrying ? <MutedAgentSpinner /> : null}
      </span>
    </div>
  );
}

function nothingRead(scope: HostScope, error: HostRpcError | null): string {
  return error !== null && isHostTransportFailure(error) && scope.host !== null
    ? `${unreachableNoticeTitle(scope.host)}.`
    : `Couldn't read the skills on ${scope.hostLabel}.`;
}
