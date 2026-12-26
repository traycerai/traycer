import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SettingsSegmentedOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  /** How many items this option holds, drawn after its label. */
  readonly count?: number;
  readonly disabled?: boolean;
}

interface SettingsSegmentedControlProps<Value extends string> {
  /** `null` presses no segment: the current value could not be read. */
  readonly value: Value | null;
  readonly options: ReadonlyArray<SettingsSegmentedOption<Value>>;
  readonly onChange: (next: Value) => void;
  /** Names the CHOICE, not the option - the pressed state names the option. */
  readonly ariaLabel: string;
  /**
   * The choice exists but does not apply right now; the row says why. The
   * pressed segment keeps showing the stored value.
   */
  readonly disabled: boolean;
  /**
   * Span the row with equal segments, for a filter that heads a list, so the
   * segments line up with the list's width instead of bunching at its start.
   */
  readonly fill?: boolean;
}

/**
 * A two-or-three-way choice rendered as one pressed segment among its
 * alternatives - the shape `ThemeModeToggle` already uses for light/dark/system,
 * generalised over the value union so a panel does not need a bespoke control
 * per setting.
 *
 * A segmented control rather than a `Select` wherever every alternative is one
 * short word: the options are then readable without opening anything, and the
 * current one is visible in the row rather than behind a trigger.
 */
export function SettingsSegmentedControl<Value extends string>(
  props: SettingsSegmentedControlProps<Value>,
): ReactNode {
  const { value, options, onChange, ariaLabel, disabled, fill } = props;
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className={cn(
        "items-center gap-1 rounded-md border border-border bg-foreground/3 p-0.5",
        fill === true ? "flex w-full" : "inline-flex",
        disabled && "opacity-50",
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            disabled={disabled || option.disabled}
            onClick={() => {
              if (active) return;
              onChange(option.value);
            }}
            className={cn(
              "inline-flex items-center rounded-sm py-1 text-ui-sm transition-colors",
              fill === true ? "flex-1 justify-center px-2" : "px-3",
              option.count === undefined ? null : "gap-1.5",
              "focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              active
                ? "bg-foreground/8 text-foreground dark:bg-foreground/15"
                : "text-muted-foreground enabled:hover:text-foreground",
            )}
          >
            {option.label}
            {option.count === undefined ? null : (
              // In the segment's own ink: muted ink is too faint on the picked
              // one's fill.
              <span className="tabular-nums">{option.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
