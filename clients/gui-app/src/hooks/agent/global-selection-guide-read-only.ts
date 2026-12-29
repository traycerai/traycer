import type { QueryClient } from "@tanstack/react-query";
import type { AgentSelectionGuideGlobalGetResponse } from "@traycer/protocol/host/agent/shared";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";

const READ_GUIDE = "agent.selectionGuide.getGlobal";

/**
 * Whether the last read of `hostId`'s global guide said it can't be changed. A
 * write that settles after that read was dropped with the editor: its answer is
 * not stored and its failure is not shown.
 */
export function isGlobalGuideReadOnly(
  queryClient: QueryClient,
  hostId: string | null,
): boolean {
  const guide = queryClient.getQueryData<AgentSelectionGuideGlobalGetResponse>(
    hostQueryKeys.method<HostRpcRegistry, typeof READ_GUIDE>(
      hostId,
      READ_GUIDE,
      {},
    ),
  );
  return guide?.readOnly === true;
}

/**
 * The lifetime of a write to `hostId`'s global guide: it ends when a read says
 * the guide is read-only. A write can still be waiting its turn then, after
 * the editor it was made in has gone.
 */
export function globalGuideWriteLifetime(
  queryClient: QueryClient,
  hostId: string | null,
): AbortSignal {
  return guardHostDispatch(
    AbortSignal.any([]),
    () => !isGlobalGuideReadOnly(queryClient, hostId),
  );
}
