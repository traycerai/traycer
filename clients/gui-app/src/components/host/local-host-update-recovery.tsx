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
import { HostUpdateStatusText } from "@/components/host/host-update-status-text";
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

// A compatible host only offers its optional update on the strip.
function cardCanOfferReopen(version: string | null): boolean {
  return (
    version === null || hostVersionNeedsUpdate(version, MINIMUM_HOST_VERSION)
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
    !cardCanOfferReopen(data.runningRuntimeVersion)
  )
    return props.children;
  return (
    <div
      data-host-update-group=""
      className="flex w-full flex-1 flex-col items-center justify-center gap-3 text-center"
    >
      <HostUpdateStatusText>
        <p role="status" className="max-w-md text-ui-sm text-muted-foreground">
          {WINDOWS_HOST_REOPEN_REQUIRED.message}
        </p>
      </HostUpdateStatusText>
      <HostUpdateReopenButton reopen={props.reopen} />
    </div>
  );
}

export function HostUpdateReopenButton(props: {
  readonly banner?: {
    readonly className: string;
    readonly localCardDrawn: boolean;
    readonly runningRuntimeVersion: string | null;
  };
  readonly reopen: () => Promise<void>;
}): ReactNode {
  const request = useMutation({
    mutationKey: runnerMutationKeys.reopenForHostUpdate(),
    mutationFn: () => props.reopen(),
    retry: false,
  });
  // Keep the strip mounted so its own progress and failure survive the
  // card appearing while the desktop is answering this request.
  if (
    props.banner?.localCardDrawn &&
    cardCanOfferReopen(props.banner.runningRuntimeVersion) &&
    !request.isPending &&
    !request.isError
  )
    return null;
  const action = (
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
        <HostUpdateStatusText>
          <p role="alert" className="text-ui-sm text-destructive">
            Couldn’t reopen Traycer. Choose File → Exit, then open Traycer from
            the Start menu.
          </p>
        </HostUpdateStatusText>
      ) : null}
    </>
  );
  if (!props.banner) return action;
  return (
    <div className={props.banner.className}>
      <span role="status" className="min-w-0 flex-1">
        {WINDOWS_HOST_REOPEN_REQUIRED.message}
      </span>
      {action}
    </div>
  );
}
