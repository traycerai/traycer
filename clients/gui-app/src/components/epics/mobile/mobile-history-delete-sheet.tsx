import type { ReactNode } from "react";
import type { DeleteTasksSummary } from "@/components/epics/delete-tasks-summary";
import { MobileHistorySheet } from "@/components/epics/mobile/mobile-history-sheet";
import { Button } from "@/components/ui/button";

/** Asks before deleting one task or several, saying what goes with them. */
export function MobileHistoryDeleteSheet(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly summary: DeleteTasksSummary;
  /** What the delete loses, and the worktrees it can take along. */
  readonly children: ReactNode;
  readonly onConfirm: () => void;
}): ReactNode {
  const { summary, onOpenChange } = props;
  return (
    <MobileHistorySheet
      open={props.open}
      onOpenChange={onOpenChange}
      role="alertdialog"
      title={summary.title}
      description={summary.description}
      titleAction={null}
      fixedHeight={false}
      cover={null}
      footer={
        <>
          <Button
            variant="destructive"
            size="default-touch"
            className="w-full"
            onClick={props.onConfirm}
          >
            {summary.confirmLabel}
          </Button>
          <Button
            variant="outline"
            size="default-touch"
            className="w-full"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
        </>
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto">{props.children}</div>
    </MobileHistorySheet>
  );
}
