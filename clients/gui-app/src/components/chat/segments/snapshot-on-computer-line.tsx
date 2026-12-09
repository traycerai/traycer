import type { ReactNode } from "react";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useOutOfReachComputerLabel } from "@/hooks/chats/use-chat-computer-out-of-reach";
import { quotedHostReference } from "@/lib/host/host-name";

/**
 * A transcript diff whose chat's computer cannot be asked
 * (`useChatComputerOutOfReach`): its snapshot blobs live only on that
 * computer, so the row asks nothing and says where the change is.
 */
export function SnapshotOnComputerLine(): ReactNode {
  const hostLabel = useOutOfReachComputerLabel(useTabHostId());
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
