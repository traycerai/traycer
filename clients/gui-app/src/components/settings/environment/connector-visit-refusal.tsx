import type { ReactNode, RefObject } from "react";
import {
  CONNECTOR_LIST_COPY as COPY,
  type ConnectorFailureLine,
} from "@traycer/protocol/environment/connector-list";
import {
  actsElsewhere,
  failsAsInList,
  failureInList,
} from "@/components/chat/segments/connector-proposal-words";
import { Button } from "@/components/ui/button";
import { FailureActions, FailureNote } from "./connector-attempt";
import { ConnectorLine } from "./connector-list-row";
import { returnActions, type ReturnView } from "./connector-return-broker";
import { ConnectorReturnControls } from "./connector-return-controls";
import {
  useKnownConfigurationName,
  useTeamConnectorsUrl,
} from "./mcp-servers-model";

interface VisitAttemptProps {
  /** Null while nothing was tried. */
  readonly view: ReturnView | null;
  readonly catalogueId: string;
}

/** What the service's row says of a failure, for a service with its own words. */
function useOwnFailure(
  view: ReturnView | null,
  catalogueId: string,
): ConnectorFailureLine | null {
  const environment = useKnownConfigurationName();
  const connectorsUrl = useTeamConnectorsUrl();
  return view !== null && failsAsInList(view, catalogueId)
    ? failureInList(view, catalogueId, { environment, connectorsUrl })
    : null;
}

/** How the attempt stands, in the window a press on a service opens. */
export function VisitAttempt(props: VisitAttemptProps): ReactNode {
  const { view, catalogueId } = props;
  const failure = useOwnFailure(view, catalogueId);
  if (view === null) return null;
  if (failure === null) return <ConnectorReturnControls view={view} />;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-find-skip="">
      <span role="alert">
        <ConnectorLine tone={failure.waitsForSomeone ? "waiting" : "failed"}>
          {failure.line}
        </ConnectorLine>
      </span>
      <FailureNote failure={failure} />
    </div>
  );
}

/** The window's own button, or what a refusal leaves to do in its place. */
export function VisitWaysOn(
  props: VisitAttemptProps & {
    readonly disabled: boolean;
    readonly buttonRef: RefObject<HTMLButtonElement | null>;
    readonly children: ReactNode;
  },
): ReactNode {
  const { view, catalogueId, disabled, buttonRef, children } = props;
  const failure = useOwnFailure(view, catalogueId);
  if (view === null || failure === null || !actsElsewhere(failure))
    return children;
  return (
    <>
      <FailureActions look="card" failure={failure} />
      <Button
        type="button"
        size="sm"
        ref={buttonRef}
        disabled={disabled}
        onClick={returnActions(view).again}
      >
        {COPY.tryAgain}
      </Button>
    </>
  );
}
