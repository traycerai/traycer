import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * A view menu's row for one setting: its value now, and its detail beside the
 * menu or, with `drillIn`, in place of the menu's rows (`ViewDetailPage`).
 */
export function ViewEntry(props: {
  readonly label: "Ordering" | "Type";
  readonly drillIn: boolean;
  readonly summary: string;
  readonly rowClassName: string | undefined;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}) {
  const [subOpen, setSubOpen] = useState(false);
  const placement = useColumnOverlayPlacement("row");
  if (props.drillIn) {
    return (
      <DropdownMenuItem
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-1.5",
          props.rowClassName,
        )}
        onSelect={(event) => {
          event.preventDefault();
          props.onOpen();
        }}
      >
        <span className="min-w-0 truncate">{props.label}</span>
        <span className="min-w-0 truncate text-right text-ui-xs text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground">
          {props.summary}
        </span>
        <ChevronRight className="size-3.5 justify-self-end" />
      </DropdownMenuItem>
    );
  }

  return (
    <DropdownMenuSub open={subOpen} onOpenChange={setSubOpen}>
      <DropdownMenuSubTrigger
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center [&>svg:last-child]:ml-0 [&>svg:last-child]:justify-self-end",
          props.rowClassName,
        )}
        onClick={() => setSubOpen(true)}
      >
        <span className="min-w-0 truncate">{props.label}</span>
        <span className="min-w-0 truncate text-right text-ui-xs text-muted-foreground group-data-open:text-accent-foreground">
          {props.summary}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        sideOffset={8}
        alignOffset={-4}
        avoidCollisions={placement?.side === "left"}
        className="min-w-52"
      >
        {props.children}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** A setting's detail in place of the menu's rows, under the way back to them. */
export function ViewDetailPage(props: {
  readonly title: "Ordering" | "Type";
  readonly rowClassName: string | undefined;
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  return (
    <>
      <DropdownMenuItem
        className={props.rowClassName}
        onSelect={(event) => {
          event.preventDefault();
          props.onBack();
        }}
      >
        <ChevronLeft className="size-4" />
        Back
        <DropdownMenuShortcut>{props.title}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {props.children}
    </>
  );
}

/** The Ordering row of a list whose order is fixed for now, and by what. */
export function FixedOrderingEntry(props: {
  readonly order: "Relevance" | "Results order";
  readonly rowClassName: string | undefined;
}) {
  return (
    <DropdownMenuItem disabled className={props.rowClassName}>
      Ordering
      <DropdownMenuShortcut>{props.order}</DropdownMenuShortcut>
    </DropdownMenuItem>
  );
}
