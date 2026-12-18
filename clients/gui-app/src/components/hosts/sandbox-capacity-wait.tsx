import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useSandboxCancelWake } from "@/hooks/sandboxes/use-sandbox-cancel-wake-mutation";
import { useSandboxWaitCanceller } from "@/hooks/sandboxes/use-sandbox-wait-canceller";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { sandboxMutationKeys } from "@/lib/query-keys";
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
    <span className="inline-flex flex-wrap items-center gap-2 text-ui-xs">
      {props.actionOnly ? null : (
        <span role="status">{WAITING_FOR_CAPACITY}</span>
      )}
      {userId === null ? null : (
        <CancelWake
          key={JSON.stringify([userId, operationId])}
          sandboxId={props.summary.id}
          operationId={operationId}
          userId={userId}
          onCancelled={props.onCancelled}
        />
      )}
    </span>
  );
}

function CancelWake(props: {
  readonly sandboxId: string;
  readonly operationId: string;
  readonly userId: string | null;
  readonly onCancelled: (() => void) | null;
}): ReactNode {
  const { userId, sandboxId, operationId } = props;
  const client = useQueryClient();
  const cancel = useSandboxCancelWake(sandboxId, operationId, userId);
  const mutationKey = sandboxMutationKeys.cancelWake(
    userId,
    sandboxId,
    operationId,
  );
  const pending = useIsMutatingOf({ mutationKey }) > 0;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => {
          if (client.isMutating({ mutationKey }) !== 0) return;
          // The press acts on the start it found, even if this line unmounts.
          const { onCancelled } = props;
          void cancel
            .mutateAsync()
            .then((outcome) => {
              if (outcome === "cancelled" && onCancelled !== null)
                onCancelled();
            })
            .catch(() => undefined);
        }}
      >
        {pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Cancel
      </Button>
      {cancel.isError ? (
        <span role="alert" className="text-destructive">
          Couldn&apos;t cancel the wait. Try again.
        </span>
      ) : null}
    </>
  );
}
