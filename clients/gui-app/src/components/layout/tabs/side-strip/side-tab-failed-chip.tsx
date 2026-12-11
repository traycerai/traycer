import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

/** A tab's unread failure: the chip a task with one shows, on a tab and in the task list. */
export function SideTabFailedChip(): ReactNode {
  return (
    <Badge variant="destructive" data-testid="side-tab-failed-chip">
      Failed
    </Badge>
  );
}
