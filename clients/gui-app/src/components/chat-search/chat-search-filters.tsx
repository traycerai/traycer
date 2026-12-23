import type { ReactNode } from "react";
import type { ChatSearchRoleFilter } from "@traycer/protocol/host/chat-search/schemas";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ChatSearchDatePreset } from "@/stores/chat-search/chat-search-store";

interface FilterOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
}

const ROLE_OPTIONS: ReadonlyArray<FilterOption<ChatSearchRoleFilter>> = [
  { value: "any", label: "All messages" },
  // Whose words: only the prompts this user typed, or only what a bot or an
  // agent wrote. Notices, cards and prompts sent by other agents match under
  // "All messages" alone.
  { value: "human", label: "Your messages" },
  { value: "assistant", label: "Replies" },
];

const DATE_OPTIONS: ReadonlyArray<FilterOption<ChatSearchDatePreset>> = [
  { value: "any", label: "Any time" },
  { value: "day", label: "Past day" },
  { value: "week", label: "Past week" },
  { value: "month", label: "Past month" },
  { value: "year", label: "Past year" },
];

/** Whose words and from when, for every surface that searches messages. */
export function ChatSearchFilters(props: {
  readonly roleFilter: ChatSearchRoleFilter;
  readonly datePreset: ChatSearchDatePreset;
  readonly disabled: boolean;
  readonly onRoleFilterChange: (roleFilter: ChatSearchRoleFilter) => void;
  readonly onDatePresetChange: (datePreset: ChatSearchDatePreset) => void;
}): ReactNode {
  return (
    <>
      <FilterSelect
        label="Message filter"
        options={ROLE_OPTIONS}
        value={props.roleFilter}
        disabled={props.disabled}
        onChange={props.onRoleFilterChange}
      />
      <FilterSelect
        label="Date"
        options={DATE_OPTIONS}
        value={props.datePreset}
        disabled={props.disabled}
        onChange={props.onDatePresetChange}
      />
    </>
  );
}

function FilterSelect<Value extends string>(props: {
  readonly label: string;
  readonly options: ReadonlyArray<FilterOption<Value>>;
  readonly value: Value;
  readonly disabled: boolean;
  readonly onChange: (value: Value) => void;
}): ReactNode {
  const { options, onChange } = props;
  return (
    <Select
      value={props.value}
      disabled={props.disabled}
      onValueChange={(value) => {
        const option = options.find((entry) => entry.value === value);
        if (option !== undefined) onChange(option.value);
      }}
    >
      <SelectTrigger size="sm" aria-label={props.label} className="w-auto">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
