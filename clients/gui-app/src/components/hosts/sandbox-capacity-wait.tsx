import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import type { ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useCapacityWaitCancel,
  type CapacityWaitCancel,
} from "@/hooks/sandboxes/use-capacity-wait-cancel";
import { useSandboxWaitCanceller } from "@/hooks/sandboxes/use-sandbox-wait-canceller";
import { WAITING_FOR_CAPACITY } from "@/lib/sandboxes/sandbox-strings";

export function SandboxCapacityWait(props: {
  readonly summary: SandboxSummary;
  readonly actionOnly?: boolean;
}): ReactNode {
  return (
    <CapacityWait
      summary={props.summary}
      actionOnly={props.actionOnly === true}
      onCancelled={null}
    />
  );
}

/**
 * A start's wait for room on its setup line, where the wait's Cancel is the
 * start's only one: once the control plane has cancelled the wait it also
 * takes the start off its surface (`onCancelled`, as the press found it). A
 * cancel that failed or cancelled nothing leaves the start where it is.
 */
export function SandboxStartCapacityWait(props: {
  readonly summary: SandboxSummary;
  readonly onCancelled: (() => void) | null;
}): ReactNode {
  return (
    <CapacityWait
      summary={props.summary}
      actionOnly={false}
      onCancelled={props.onCancelled}
    />
  );
}

function CapacityWait(props: {
  readonly summary: SandboxSummary;
  readonly actionOnly: boolean;
  readonly onCancelled: (() => void) | null;
}): ReactNode {
  const capacityWait = sandboxCapacityWait(props.summary);
  const userId = useSandboxWaitCanceller();
  if (capacityWait === null) return null;
  const { operationId } = capacityWait;
  return (
    <CapacityWaitLine actionOnly={props.actionOnly}>
      {userId === null ? null : (
        <CancelWake
          key={JSON.stringify([userId, operationId])}
          sandboxId={props.summary.id}
          operationId={operationId}
          userId={userId}
          onCancelled={props.onCancelled}
        />
      )}
    </CapacityWaitLine>
  );
}

/** A wait whose Cancel its surface holds, so it outlives this line. */
export function SandboxHeldCapacityWait(props: {
  /** `null` where the viewer has none to press. */
  readonly cancel: CapacityWaitCancel | null;
}): ReactNode {
  return (
    <CapacityWaitLine actionOnly={false}>
      {props.cancel === null ? null : <CancelWakeButton {...props.cancel} />}
    </CapacityWaitLine>
  );
}

function CapacityWaitLine(props: {
  readonly actionOnly: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-ui-xs">
      {props.actionOnly ? null : (
        <span role="status">{WAITING_FOR_CAPACITY}</span>
      )}
      {props.children}
    </span>
  );
}

function CancelWake(props: {
  readonly sandboxId: string;
  readonly operationId: string;
  readonly userId: string | null;
  readonly onCancelled: (() => void) | null;
}): ReactNode {
  return <CancelWakeButton {...useCapacityWaitCancel(props)} />;
}

function CancelWakeButton(props: CapacityWaitCancel): ReactNode {
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={props.pending}
        onClick={props.run}
      >
        {props.pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Cancel
      </Button>
      {props.failed ? (
        <span role="alert" className="text-destructive">
          Couldn&apos;t cancel the wait. Try again.
        </span>
      ) : null}
    </>
  );
}
