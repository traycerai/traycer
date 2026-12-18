import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useSandboxCancelWake } from "@/hooks/sandboxes/use-sandbox-cancel-wake-mutation";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { WAITING_FOR_CAPACITY } from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";

export function SandboxCapacityWait(props: {
  readonly summary: SandboxSummary;
  readonly actionOnly?: boolean;
}): ReactNode {
  const capacityWait = sandboxCapacityWait(props.summary);
  const binding = useHostBinding();
  const userId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  if (capacityWait === null) return null;
  const { operationId } = capacityWait;
  const canCancel =
    userId !== null && binding?.auth.supportsCapacityWait?.() === true;
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-ui-xs">
      {props.actionOnly ? null : (
        <span role="status">{WAITING_FOR_CAPACITY}</span>
      )}
      {canCancel ? (
        <CancelWake
          key={JSON.stringify([userId, operationId])}
          sandboxId={props.summary.id}
          operationId={operationId}
          userId={userId}
        />
      ) : null}
    </span>
  );
}

function CancelWake(props: {
  readonly sandboxId: string;
  readonly operationId: string;
  readonly userId: string | null;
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
          if (client.isMutating({ mutationKey }) === 0) cancel.mutate();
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
