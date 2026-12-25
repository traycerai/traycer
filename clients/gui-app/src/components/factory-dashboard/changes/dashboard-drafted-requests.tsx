import type { ReactNode } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useCancelRemovedRequests } from "@/hooks/factory-dashboard/use-drafted-requests";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/**
 * Mounted once for an open task, the dashboard open or not: a request is
 * taken out of its draft in the chat.
 */
export function DashboardDraftedRequests(props: {
  readonly epicId: string;
}): ReactNode {
  const client = useHostClientForHostId(useEpicSessionHostId());
  useCancelRemovedRequests({ client, epicId: props.epicId });
  return null;
}
