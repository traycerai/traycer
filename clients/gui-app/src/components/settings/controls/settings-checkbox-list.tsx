import type { ReactNode } from "react";
import { useSettingsRowDescriptionId } from "@/components/settings/settings-row-description";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

export interface SettingsCheckboxListItem<Value> {
  /** Stable React key kept separate so value can be a discriminated union. */
  readonly key: string;
  readonly value: Value;
  readonly label: string;
  readonly checked: boolean;
  /** Keep required choices visible and explain the rule in the description. */
  readonly disabled: boolean;
  /** Optional decorative reading. Use announcement to voice it once. */
  readonly trailing: ReactNode;
  /** Include a separator like ", " since the label adds no space. */
  readonly announcement: string | null;
}

interface SettingsCheckboxListProps<Value> {
  readonly items: ReadonlyArray<SettingsCheckboxListItem<Value>>;
  readonly onToggle: (value: Value) => void;
  /** Names the LIST, not an item - each item's own label names itself. */
  readonly ariaLabel: string;
}

// Use a column for mixed-length choices that would read unevenly as chips.
// Labels name the boxes and enlarge their click targets. Disabled controls
// leave the tab order, so explain them through the group's row description.
// Chips with individual hints need to stay reachable instead.
// Full-width rows align the optional figures at the right edge.
export function SettingsCheckboxList<Value>(
  props: SettingsCheckboxListProps<Value>,
): ReactNode {
  const describedById = useSettingsRowDescriptionId();
  return (
    <div
      role="group"
      aria-label={props.ariaLabel}
      aria-describedby={describedById}
      className="flex max-w-full flex-col gap-1.5"
    >
      {props.items.map((item) => (
        <label
          key={item.key}
          className={cn(
            "flex items-center gap-2 text-ui-sm",
            item.disabled
              ? "cursor-default text-muted-foreground"
              : "cursor-pointer text-foreground",
          )}
        >
          <Checkbox
            checked={item.checked}
            disabled={item.disabled}
            onCheckedChange={(next) => {
              if (next === "indeterminate") return;
              props.onToggle(item.value);
            }}
          />
          {/* The row text and accessible name may include readings.
              Keep the label separately identifiable for ordered checks. */}
          <span data-testid="settings-checkbox-list-label">{item.label}</span>
          {item.announcement === null ? null : (
            <span className="sr-only">{item.announcement}</span>
          )}
          {item.trailing === null ? null : (
            <span
              aria-hidden
              className="ml-auto flex min-w-0 items-center gap-1.5 pl-3"
            >
              {item.trailing}
            </span>
          )}
        </label>
      ))}
    </div>
  );
}
