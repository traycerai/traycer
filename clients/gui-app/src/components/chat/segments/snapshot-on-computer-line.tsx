import type { ReactNode } from "react";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { quotedHostReference } from "@/lib/host/host-name";

/**
 * A transcript diff in a chat Traycer cloud serves (`useChatReadAtRest`): its
 * snapshot blobs live only on the chat's computer, so the row asks nothing and
 * says where the change is.
 */
export function SnapshotOnComputerLine(): ReactNode {
  const { hostLabel } = useHostReachability(useTabHostId());
  return (
    <div
      className="text-ui-sm text-muted-foreground"
      data-testid="snapshot-diff-on-computer"
    >
      This change is on {quotedHostReference(hostLabel, false)}, which is
      currently unreachable. The diff will load once that host is back.
    </div>
  );
}
