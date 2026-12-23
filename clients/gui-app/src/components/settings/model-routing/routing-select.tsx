import type { ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface RoutingSelectOption {
  readonly value: string;
  readonly label: string;
}

/** A labelled select of string values, the page's one kind of dropdown. */
export function RoutingSelect(props: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly RoutingSelectOption[];
  readonly disabled: boolean;
  /** Which edge of the trigger a wider list keeps to. */
  readonly align: "start" | "end";
  readonly onChange: (value: string) => void;
}): ReactNode {
  return (
    <Select
      value={props.value}
      disabled={props.disabled}
      onValueChange={props.onChange}
    >
      <SelectTrigger size="sm" aria-label={props.label} className="max-w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align={props.align}>
        {props.options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
