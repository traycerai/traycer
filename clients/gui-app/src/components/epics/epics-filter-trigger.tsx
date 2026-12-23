import type { ComponentPropsWithoutRef, Ref } from "react";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface EpicsFilterTriggerProps extends ComponentPropsWithoutRef<
  typeof Button
> {
  readonly selectedCount: number;
  readonly ref?: Ref<HTMLButtonElement>;
}

export function EpicsFilterTrigger({
  selectedCount,
  className,
  ...buttonProps
}: EpicsFilterTriggerProps) {
  return (
    <Button
      type="button"
      variant="muted"
      size="sm"
      {...buttonProps}
      className={cn("overflow-visible", className)}
    >
      <SlidersHorizontal className="size-4" />
      Filter
      {selectedCount > 0 ? (
        <span className="ml-0.5 inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-badge leading-4 text-primary-foreground">
          {selectedCount}
        </span>
      ) : null}
      <ChevronDown className="size-3" />
    </Button>
  );
}
