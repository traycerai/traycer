import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  WINDOWS_HOST_REOPEN_REQUIRED,
  type IHostManagement,
} from "@traycer-clients/shared/platform/runner-host";
import {
  hostVersionNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { hostControllerStatusQueryOptions } from "@/hooks/runner/use-runner-host-controller-status-query";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { runnerMutationKeys } from "@/lib/query-keys";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

/** A cloud reader can be waiting for a chat whose original computer is here. */
export function LocalHostUpdateRecovery(props: {
  readonly hostId: string;
  readonly children: ReactNode;
}): ReactNode {
  const localHostId = useReactiveLocalHostId();
  const management = useRunnerHostOrNull()?.hostManagement;
  const reopen = management?.reopenForHostUpdate;
  if (props.hostId !== localHostId || !management || !reopen)
    return props.children;
  return (
    <RecoveryStatus reopen={reopen} management={management}>
      {props.children}
    </RecoveryStatus>
  );
}

function RecoveryStatus(props: {
  readonly reopen: () => Promise<void>;
  readonly management: IHostManagement;
  readonly children: ReactNode;
}): ReactNode {
  const { data } = useQuery(hostControllerStatusQueryOptions(props.management));
  if (
    data?.lastEnsureFailure?.code !== WINDOWS_HOST_REOPEN_REQUIRED.code ||
    data.removedByUser ||
    // An optional update belongs on the banner. A compatible local host
    // leaves chat retry and reporting actions available.
    (data.runningRuntimeVersion !== null &&
      !hostVersionNeedsUpdate(data.runningRuntimeVersion, MINIMUM_HOST_VERSION))
  )
    return props.children;
  return (
    <div className="flex w-full flex-1 flex-col items-center justify-center gap-3 text-center">
      <p role="status" className="max-w-md text-ui-sm text-muted-foreground">
        {WINDOWS_HOST_REOPEN_REQUIRED.message}
      </p>
      <HostUpdateReopenButton reopen={props.reopen} />
    </div>
  );
}

export function HostUpdateReopenButton(props: {
  readonly reopen: () => Promise<void>;
}): ReactNode {
  const request = useMutation({
    mutationKey: runnerMutationKeys.reopenForHostUpdate(),
    mutationFn: () => props.reopen(),
    retry: false,
  });
  return (
    <>
      <Button
        type="button"
        size="sm"
        disabled={request.isPending}
        onClick={() => request.mutate()}
      >
        {request.isPending ? (
          <AgentSpinningDots
            className="mr-2 size-3"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Reopen Traycer
      </Button>
      {request.isError ? (
        <p role="alert" className="text-ui-sm text-destructive">
          Couldn’t reopen Traycer. Choose File → Exit, then open Traycer from
          the Start menu.
        </p>
      ) : null}
    </>
  );
}
