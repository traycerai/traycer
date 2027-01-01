import { useRef } from "react";
import { RotateCcw } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { cn } from "@/lib/utils";

interface NullableFontSizeInputProps {
  readonly value: number | null;
  /** Value shown (and live-tracked) while `value` is null. */
  readonly followValue: number;
  readonly onChange: (next: number | null) => void;
  readonly min: number;
  readonly max: number;
  readonly ariaLabel: string;
  readonly resetTooltip: string;
}

// Unlike SettingsNumberInput, null follows followValue in muted text.
// Typing or stepping pins an explicit size from the displayed value.
// Reset returns to following.
export function NullableFontSizeInput(props: NullableFontSizeInputProps) {
  const { value, followValue, onChange, min, max, ariaLabel, resetTooltip } =
    props;
  const inputRef = useRef<HTMLInputElement>(null);
  const isFollowing = value === null;
  const displayed = value ?? followValue;

  return (
    <div className="flex items-center gap-1.5">
      <div className="flex size-7 shrink-0 items-center justify-center">
        {!isFollowing ? (
          <TooltipWrapper
            label={resetTooltip}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={resetTooltip}
              onClick={() => {
                // The reset leaves with the size it puts back, so focus goes
                // to the field first. Not on touch, where a focused field
                // raises the keyboard.
                if (!isCoarsePointer()) inputRef.current?.focus();
                onChange(null);
              }}
            >
              <RotateCcw className="size-3.5" />
            </Button>
          </TooltipWrapper>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          type="number"
          value={displayed}
          min={min}
          max={max}
          step={1}
          aria-label={ariaLabel}
          onChange={(event) => {
            const parsed = Number(event.target.value);
            if (!Number.isFinite(parsed)) return;
            onChange(parsed);
          }}
          // The step arrows take no width, so the number is centered with or
          // without them.
          className={cn(
            "relative h-8 w-20 text-center [&::-webkit-inner-spin-button]:absolute [&::-webkit-inner-spin-button]:inset-y-0 [&::-webkit-inner-spin-button]:right-1",
            isFollowing && "text-muted-foreground",
          )}
        />
        <span className="text-ui-sm text-muted-foreground">px</span>
      </div>
    </div>
  );
}
