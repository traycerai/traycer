import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The tick box in front of a list row. It is always there, quiet until it is
 * ticked, focused, or its row (`group/selectable-row`) is hovered.
 */
export function SelectionCheckbox(props: {
  readonly label: string;
  /** Why it cannot be ticked, where nothing else on the row says so. */
  readonly description: string | null;
  readonly testId: string;
  readonly checked: boolean;
  readonly canSelect: boolean;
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
        canSelect
          ? "cursor-pointer group-hover/selectable-row:opacity-100"
          : "cursor-not-allowed group-hover/selectable-row:opacity-70 focus-visible:opacity-70",
        checked
          ? "border-foreground/70 bg-foreground text-background opacity-100"
          : "border-border bg-background text-transparent opacity-40 hover:border-foreground",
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
