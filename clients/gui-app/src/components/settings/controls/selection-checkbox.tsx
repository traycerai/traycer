import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * How a row's box looks before it is ticked or focused, or its row is hovered:
 * `faint` always hints at it, `hidden` keeps only its place, and `shown` is a
 * list that is being selected from.
 */
type SelectionBoxAtRest = "faint" | "hidden" | "shown";

/** The box's opacity. One that can't be ticked stays fainter. */
function visibilityClass(
  atRest: SelectionBoxAtRest,
  checked: boolean,
  canSelect: boolean,
): string {
  if (checked) return "opacity-100";
  switch (atRest) {
    case "shown":
      return canSelect ? "opacity-100" : "opacity-50";
    case "hidden":
      return canSelect
        ? "opacity-0 group-hover/selectable-row:opacity-100"
        : "opacity-0 group-hover/selectable-row:opacity-50 focus-visible:opacity-50";
    case "faint":
      return canSelect
        ? "opacity-40 group-hover/selectable-row:opacity-100"
        : "opacity-40 group-hover/selectable-row:opacity-70 focus-visible:opacity-70";
  }
}

/**
 * The tick box in front of a list row (`group/selectable-row`). Its place is
 * always there, and it is quiet until it is ticked, focused, or its row is
 * hovered.
 */
export function SelectionCheckbox(props: {
  readonly label: string;
  /** Why it cannot be ticked, where nothing else on the row says so. */
  readonly description: string | null;
  readonly testId: string;
  readonly checked: boolean;
  readonly canSelect: boolean;
  readonly atRest: SelectionBoxAtRest;
  readonly onToggle: () => void;
}): ReactNode {
  const { canSelect } = props;
  const checked = props.checked && canSelect;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-disabled={!canSelect}
      aria-label={props.label}
      aria-description={
        canSelect || props.description === null ? undefined : props.description
      }
      data-testid={props.testId}
      className={cn(
        "flex size-4 items-center justify-center rounded-sm border transition-[border-color,background-color,color,opacity] outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50",
        visibilityClass(props.atRest, checked, canSelect),
        // Hard to aim at until it shows: a press just beside it counts.
        props.atRest === "hidden" &&
          "relative after:absolute after:-inset-x-3 after:-inset-y-3.5",
        canSelect ? "cursor-pointer" : "cursor-not-allowed",
        checked
          ? "border-foreground/70 bg-foreground text-background"
          : "border-border bg-background text-transparent hover:border-foreground",
      )}
      onClick={(event) => {
        event.stopPropagation();
        if (canSelect) props.onToggle();
      }}
    >
      <Check className="size-3" />
    </button>
  );
}
