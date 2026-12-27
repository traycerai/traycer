import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { HostReadFailure } from "@/components/settings/host-scope/host-scope-gate";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { focusOpenTab } from "./focus-open-tab";

interface FailedRead {
  readonly message: string;
  readonly isReading: boolean;
  readonly onRetry: () => void;
}

/** What Installed could not read, on a line of its own under the bar. */
export function InstalledReadFailed(props: FailedRead): ReactNode {
  return (
    <WhileReadAgain isReading={props.isReading}>
      <FailedLine {...props} />
    </WhileReadAgain>
  );
}

/** In place of the table when the computer answered nothing: that it is away, or that the read failed. */
export function NothingRead(props: {
  readonly scope: HostScope;
  readonly error: HostRpcError | null;
  readonly isReading: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const { scope, error, isReading, onRetry } = props;
  // A read that starts again has forgotten why the last one failed.
  const [lastError, setLastError] = useState(error);
  if (error !== null && error !== lastError) setLastError(error);
  return (
    <WhileReadAgain isReading={isReading}>
      <HostReadFailure
        scope={scope}
        error={lastError}
        form="notice"
        retry={
          <span className="flex items-center gap-1.5">
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              Retry
            </Button>
            <ReadingAgain isReading={isReading} />
          </span>
        }
      >
        <FailedLine
          message={`Couldn't read the skills on ${scope.hostLabel}.`}
          isReading={isReading}
          onRetry={onRetry}
        />
      </HostReadFailure>
    </WhileReadAgain>
  );
}

function FailedLine(props: FailedRead): ReactNode {
  return (
    <div className="flex items-start gap-1.5">
      <TeamReadFailed message={props.message} onRetry={props.onRetry} />
      <ReadingAgain isReading={props.isReading} />
    </div>
  );
}

/**
 * Holds what failed, as wide as the page, for as long as it is read again: the
 * keyboard stays on its Retry. Once it goes with the answer, the keyboard goes
 * on from the open tab.
 */
function WhileReadAgain(props: {
  readonly isReading: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const shown = box.current;
    return () => {
      if (shown?.contains(document.activeElement) === true) focusOpenTab(shown);
    };
  }, []);
  return (
    <div ref={box} aria-busy={props.isReading} className="w-full">
      {props.children}
    </div>
  );
}

/** The dots beside a Retry. Their room is always there, so that nothing moves as they come. */
function ReadingAgain(props: { readonly isReading: boolean }): ReactNode {
  return (
    <span className="flex h-5 w-4 shrink-0 items-center">
      {props.isReading ? <MutedAgentSpinner /> : null}
    </span>
  );
}
