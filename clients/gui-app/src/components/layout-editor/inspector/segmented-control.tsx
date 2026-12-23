import type { ReactNode } from "react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { SEGMENT_TRACK_CLASS, segmentClass } from "@/components/ui/segment";
import { cn } from "@/lib/utils";

export interface SegmentedControlOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly describedBy?: string;
}

interface SegmentedControlProps {
  readonly options: ReadonlyArray<SegmentedControlOption>;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly ariaLabel: string;
  /** Every option inert, e.g. while the setting does not apply. */
  readonly disabled?: boolean;
}

/**
 * The pick-one-of-a-few control the grammar's Position/Style/Fine-tune rows
 * share (L-08): `.seg` in the prototype. Radix's radio group supplies the
 * radio semantics and the keyboard (one Tab stop, arrows move and select,
 * Home/End move), with each item drawn as a segment rather than the
 * `RadioGroupItem` dot: a native-looking radio has no home in a row this
 * narrow.
 */
export function SegmentedControl(props: SegmentedControlProps): ReactNode {
  const { options, value, onChange, ariaLabel, disabled } = props;
  return (
    <RadioGroupPrimitive.Root
      aria-label={ariaLabel}
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      className={cn("inline-flex", SEGMENT_TRACK_CLASS)}
    >
      {options.map((option) => (
        <RadioGroupPrimitive.Item
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          aria-describedby={option.describedBy}
          asChild
        >
          <button
            type="button"
            className={segmentClass(option.value === value)}
          >
            {option.label}
          </button>
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}
