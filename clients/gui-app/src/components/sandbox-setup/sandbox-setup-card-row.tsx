import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { SegmentRow } from "@/components/chat/segments/segment-row";

/** One of the card's rows: a label, what it holds in a line, and its body. */
export function SandboxSetupCardRow(props: {
  readonly label: string;
  readonly stacked?: boolean;
  readonly value: ReactNode;
  /** A control beside the row's own button, never inside it. */
  readonly action: ReactNode;
  /** `null` for a row with nothing to open. */
  readonly body: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly stickyHeader: boolean;
}) {
  return (
    <SegmentRow
      open={props.open}
      onOpenChange={props.onOpenChange}
      expandable={props.body !== null}
      header={
        // A finger needs 44px whatever the root font size, padding included.
        <span
          className={cn(
            "flex min-h-5 min-w-0 flex-1 items-center gap-2 @max-md:min-h-[calc(44px-0.5rem)]",
            props.stacked &&
              "@max-md:flex-col @max-md:items-start @max-md:gap-0.5",
          )}
        >
          <span className="w-16 shrink-0 text-muted-foreground">
            {props.label}
          </span>
          <span className="min-w-0 flex-1 text-foreground wrap-anywhere">
            {props.value}
          </span>
        </span>
      }
      headerAction={props.action}
      body={props.body}
      tone="default"
      stickyHeader={props.stickyHeader}
      // The card paints live setup state, which find leaves out.
      headerFindUnitId={null}
      bodyFindUnitId={null}
      footer={null}
      className={undefined}
    />
  );
}
