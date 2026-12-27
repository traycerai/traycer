import { useState, type ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSettingsRowDescriptionId } from "@/components/settings/settings-row-description";

const TRIGGER_CLASS = "w-[min(60vw,12rem)]";

/**
 * One `Select` over a string-union setting: the labels record supplies both
 * the options and their order, and the union's own store guard narrows what
 * Radix hands back. Shared by General, Browser and Opening behavior.
 */
export function EnumSelect<T extends string>(props: {
  /**
   * Options and their order. Each caller declares its own constant as
   * `Record<Union, string>`, so member coverage is checked there.
   */
  readonly labels: Readonly<Record<string, string>>;
  readonly value: T;
  readonly isValue: (value: string) => value is T;
  readonly onValueChange: (value: T) => void;
  /** Verbatim the row's visible label - a spoken name that matches what is read. */
  readonly ariaLabel: string;
  /** For long lists outside forms. Native form options must exist before focus. */
  readonly deferOptions?: boolean;
}): ReactNode {
  // The row's description, spoken after the name instead of being lost.
  const describedById = useSettingsRowDescriptionId();
  // Radix mounts even closed options in a detached fragment. Supply the
  // label directly and register the options on first focus for typeahead.
  const [prepared, setPrepared] = useState(false);
  const prepare =
    props.deferOptions && !prepared ? () => setPrepared(true) : undefined;
  return (
    <Select
      value={props.value}
      onOpenChange={prepare}
      onValueChange={(value) => {
        if (props.isValue(value)) props.onValueChange(value);
      }}
    >
      <SelectTrigger
        onFocus={prepare}
        onPointerEnter={prepare}
        onPointerDown={prepare}
        aria-label={props.ariaLabel}
        aria-describedby={describedById}
        className={TRIGGER_CLASS}
        size="sm"
      >
        <SelectValue>
          {props.deferOptions ? props.labels[props.value] : undefined}
        </SelectValue>
      </SelectTrigger>
      {prepare === undefined && (
        <SelectContent>
          {Object.entries(props.labels).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      )}
    </Select>
  );
}
