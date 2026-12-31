import type { ReactNode } from "react";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { HistoryRowStatusIcon } from "@/components/epics/epics-list-shared";
import { HistoryImportedStatus } from "@/components/organization/organization-metadata";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * What is true of the task now, after its title and in the desktop row's
 * order. Who shares it is on the phone's second line.
 */
export function MobileHistoryRowMarks(props: {
  readonly id: string;
  readonly item: HistoryItem;
  readonly isOpen: boolean;
  /** The title goes first where both don't fit, as beside an open tray. */
  readonly yields: boolean;
}): ReactNode {
  const { item } = props;
  return (
    <span
      id={props.id}
      data-testid="epics-list-row-marks"
      className={cn(
        "flex items-center gap-1.5 text-ui-xs whitespace-nowrap text-muted-foreground empty:hidden",
        // One line high and wrapping, so a mark goes whole, never cut.
        props.yields
          ? "h-4 min-w-0 shrink-9999 flex-wrap overflow-hidden"
          : "shrink-0",
      )}
    >
      <HistoryImportedStatus item={item} />
      <HistoryRowStatusIcon
        item={item}
        testIdPrefix="epics-list-row"
        className={undefined}
        defaultIcon={null}
        withPills={false}
        presentation="words"
      />
      {props.isOpen ? (
        <Badge
          variant="secondary"
          size="xs"
          data-testid={`task-history-open-${item.epicId}`}
        >
          Open
        </Badge>
      ) : null}
    </span>
  );
}
