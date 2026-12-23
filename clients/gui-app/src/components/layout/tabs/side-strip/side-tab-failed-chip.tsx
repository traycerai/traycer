import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

/** An unread failure as a chip: a bot row's Failed, in the task panel. */
export function SideTabFailedChip(): ReactNode {
  return (
    <Badge variant="destructive" data-testid="side-tab-failed-chip">
      Failed
    </Badge>
  );
}
