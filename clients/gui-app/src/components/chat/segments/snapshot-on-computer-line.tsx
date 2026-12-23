import type { ReactNode } from "react";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useOutOfReachComputerLabel } from "@/hooks/chats/use-chat-computer-out-of-reach";
import { snapshotOnComputerCopy } from "@/lib/chat/snapshot-on-computer-copy";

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
      {snapshotOnComputerCopy(hostLabel)}
    </div>
  );
}
